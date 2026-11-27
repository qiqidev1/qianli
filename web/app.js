/* 阡理 Qianli · 前端工作台
   零依赖，全部同源调用 /api/*。 */

const $raw = (s, r = document) => r.querySelector(s);
/* 已删掉的界面区块（本地比对库 / 重复率 / 平台选择 / 平台桥）在脚本里仍有引用，
   这里给一个哑元素兜底，避免 null.value / null.textContent 把整页脚本打断。 */
const makeStub = () => {
  const el = {
    value: '', checked: true, textContent: '', innerHTML: '', disabled: false,
    style: {}, dataset: {}, children: [],
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    addEventListener() {}, appendChild() {}, removeChild() {}, remove() {},
    setAttribute() {}, getAttribute: () => null, focus() {}, click() {},
    querySelector: () => null, querySelectorAll: () => [],
  };
  return el;
};
const $ = (s, r = document) => {
  const el = $raw(s, r);
  return el || makeStub();
};
const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));

const S = {
  platform: 'cnki',
  mode: 'both',
  level: 2,
  platforms: [],
  levels: [],
  sents: [],
  doc: null,        // 原始分析结果
  items: [],        // 逐句工作项
  corpus: [],
  busy: false,
  lastAfter: null,
};

/* ───────── 基础工具 ───────── */

async function api(path, body, opts = {}) {
  const r = await fetch(path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    ...opts,
  });
  if (!r.ok) {
    let msg = `${r.status}`;
    try { const j = await r.json(); msg = j.error || msg; } catch { /* 忽略非 JSON 错误体 */ }
    throw new Error(msg);
  }
  return r.json();
}

let toastTimer = 0;
function toast(msg, ms = 2200) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), ms);
}

function debounce(fn, ms) {
  let t = 0;
  return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
}

const num = (v, d = 0) => (v === null || v === undefined || Number.isNaN(v) ? '—' : Number(v).toFixed(d));

/* ───────── 初始化 ───────── */

async function boot() {
  bindUI();
  await loadPlatforms();
  await loadConfig();
  updateInputStats();
}

async function loadPlatforms() {
  try {
    const j = await api('/api/platforms');
    S.platforms = j.platforms || [];
    S.levels = j.levels || [];
    const sel = document.querySelector('#platform');
    if (!sel) {
      // 检测平台选择已移除：内部固定用默认口径做本地估算
      S.platform = S.platform || 'cnki';
      return;
    }
    sel.innerHTML = S.platforms
      .map((p) => `<option value="${p.id}">${p.name}${p.full && p.full !== p.name ? `（${p.full}）` : ''}</option>`)
      .join('');
    sel.value = S.platform;
    sel.onchange = () => {
      S.platform = sel.value;
      if (S.items.length) runRewrite(true);
    };
  } catch (e) {
    toast('平台列表加载失败：' + e.message, 3200);
  }
}

async function loadConfig() {
  try {
    const c = await api('/api/config');
    $('#baseUrl').value = c.baseUrl || '';
    $('#model').value = c.model || '';
    if (c.preset) $('#preset').value = c.preset;
    $('#probeMsg').textContent = c.hasKey ? '已配置 Key' : '未配置 Key（离线引擎仍可用）';
  } catch { /* 配置读不到不影响主流程 */ }
}



function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

/* ───────── 输入区 ───────── */

function updateInputStats() {
  const t = $('#input').value;
  $('#charCount').textContent = `${t.replace(/\s/g, '').length} 字`;
  const sents = (t.match(/[^。！？；\n]+[。！？；]?/g) || []).filter((s) => s.trim().length > 1);
  $('#sentCount').textContent = `${sents.length} 句`;
}

/* ───────── 主流程 ───────── */

async function runAnalyze() {
  const text = $('#input').value.trim();
  if (!text) return toast('先粘一段文字进来');
  setBusy(true);
  try {
    const j = await api('/api/analyze', { text, platform: S.platform, mode: S.mode });
    S.doc = j.doc; S.sents = j.sents || (j.doc && j.doc.sents) || [];
    if (j.estimate) S.doc.estimate = j.estimate;
    S.items = [];
    renderDoc(j);
    renderEmptyHint();
  } catch (e) {
    toast('检测失败：' + e.message, 3200);
  } finally {
    setBusy(false);
  }
}

async function runRewrite(silent = false) {
  const text = $('#input').value.trim();
  if (!text) return toast('先粘一段文字进来');
  setBusy(true);
  if (!silent) $('#workStat').textContent = '改写中…';
  try {
    const j = await api('/api/rewrite', {
      text,
      platform: S.platform,
      mode: S.mode === 'rewrite' ? 'rw' : S.mode,
      level: S.level,
      options: { keepTerms: $('#keepTerms').checked, keepMeaning: $('#keepMeaning') ? $('#keepMeaning').checked : true },
    });
    S.doc = j.doc; S.sents = j.sents || (j.doc && j.doc.sents) || [];
    S.items = (j.items || []).map((it) => ({
      ...it,
      chosen: it.best,
      accepted: it.best && it.best.text !== it.orig && it.best.safe !== false,
      edited: null,
    }));
    S.lastAfter = j.after;
    renderItems();
    renderDoc(j);
    renderSide(j);
    $('#empty').style.display = S.items.length ? 'none' : 'flex';
  } catch (e) {
    toast('改写失败：' + e.message, 3600);
    $('#workStat').textContent = '失败';
  } finally {
    setBusy(false);
  }
}

function setBusy(v) {
  S.busy = v;
  ['btnRun', 'btnAnalyze', 'btnLLM', 'btnDocx', 'btnTxt'].forEach((id) => {
    const b = $('#' + id);
    if (b) b.disabled = v;
  });
  if (v) $('#workStat').textContent = '处理中…';
}

/* ───────── 渲染：诊断 ───────── */

function renderDoc(j) {
  const d = j.doc || {};
  S.doc = d; if (!S.sents || !S.sents.length) S.sents = (d && d.sents) || [];
  // 展示"平台口径分"（aiWeighted = 原始特征强度 × 该平台 aiWeight）
  const ai = scoreOf(d);
  const dup = d.dupRate ?? 0;
  $('#aiNow').textContent = num(ai, 1);
  const _dn=document.querySelector('#dupNow'); if (_dn) _dn.textContent = num(dup, 1);
  $('#aiBar').style.width = Math.min(100, ai) + '%';
  $('.card.ai').classList.toggle('good', ai < (d.thresh?.low ?? 25));
  $('#aiSub').textContent = `${bandText(d.band)} · 线 ${d.thresh?.mid ?? '—'} · 高危 ${d.riskCount ?? 0}/${d.sents ?? 0} 句${estimateSuffix(j.estimate || d.estimate)}`;

  $('#cBeforeAI').textContent = num(ai, 1);
  $('#cBeforeCh').textContent = d.chars ?? '—';
  $('#cBeforeRisk').textContent = d.riskCount ?? '—';
  $('#cAfterAI').textContent = d.avgAI === undefined ? '—' : num(ai, 1);
}

/** 平台口径分：新接口给 aiWeighted，旧数据回退到 avgAI */
function scoreOf(d) {
  if (!d) return 0;
  return d.aiWeighted ?? d.avgAI ?? 0;
}

/** 有标定样本时的估算后缀 */
function estimateSuffix(est) {
  if (!est || !est.calibrated || !Number.isFinite(est.aiEstimate)) return '';
  const p = (S.platforms.find((x) => x.id === S.platform) || {}).name || S.platform;
  return ` · ${p} 口径估算 ${est.aiEstimate.toFixed(1)}`;
}

function bandText(b) {
  const m = {
    高: '高 AI 特征',
    中高: '中高 AI 特征',
    中: '中 AI 特征',
    低: '偏低',
    high: '高 AI 特征',
    mid: '中高 AI 特征',
    low: '偏低',
    ok: '正常',
  };
  return m[b] || '已检测';
}

function renderEmptyHint() {
  $('#items').innerHTML = '';
  $('#empty').style.display = 'flex';
  $('#empty').querySelector('p').textContent = `检测完成：AI 特征 ${num(scoreOf(S.doc), 1)}，高危 ${S.doc.riskCount}/${S.doc.sents} 句。点「一键降重 + 降 AI」生成改写。`;
  $('#workStat').textContent = '已检测';
}

/* ───────── 渲染：逐句卡片 ───────── */

function renderItems() {
  const box = $('#items');
  box.innerHTML = '';
  if (!S.items.length) { $('#empty').style.display = 'flex'; return; }
  $('#empty').style.display = 'none';

  S.items.forEach((it, k) => {
    const el = document.createElement('div');
    el.className = `item risk-${it.level || 'ok'}${it.accepted ? ' accepted' : ''}`;
    el.dataset.i = k;

    const aiCls = it.ai >= 50 ? 'ai' : 'ai low';
    const cur = curText(it);
    const changed = cur !== it.orig;

    el.innerHTML = `
      <div class="item-top">
        <span class="idx">#${k + 1}</span>
        <span class="badge ${aiCls}">AI ${it.ai}</span>
        
        <span class="badge lv">${levelName(it.level)}</span>
        ${it.chosen && it.chosen.fid ? `<span class="badge fid">保真 ${Math.round(it.chosen.fid * 100)}%</span>` : ''}
        <span class="spacer"></span>
        <button class="ghost tiny" data-act="tips">为什么</button>
      </div>
      <div class="orig${it.level === 'ok' ? ' ok' : ''}">${escapeHtml(it.orig)}</div>
      <div class="rew${changed ? '' : ' placeholder'}" contenteditable="true" spellcheck="false">${escapeHtml(changed ? cur : '（本句未改动）')}</div>
      <div class="steps">${
        it.chosen && it.chosen.steps && it.chosen.steps.length
          ? it.chosen.steps.map((s) => `<span class="step">${escapeHtml(s)}</span>`).join('')
          : '<span class="step none">规则引擎判定无需改动</span>'
      }</div>
      <div class="item-act">
        <button data-act="accept" class="${it.accepted ? 'on' : ''}">${it.accepted ? '已采纳' : '采纳'}</button>
        <button data-act="swap">换一版</button>
        <button data-act="revert">还原</button>
        <span class="spacer"></span>
        <span class="delta">${it.orig.length} → ${cur.length} 字</span>
      </div>
      <div class="tips">
        <b>诊断依据</b>
        ${(it.tips && it.tips.length) ? `<ul>${it.tips.map((t) => `<li>${escapeHtml(typeof t === 'string' ? t : t.text + (t.why ? '：' + t.why : ''))}</li>`).join('')}</ul>` : '<div>未命中显著特征。</div>'}
        ${it.best && it.best.note ? `<div style="margin-top:6px;color:#a8741a">${escapeHtml(it.best.note)}</div>` : ''}
      </div>
    `;
    box.appendChild(el);
  });

  $$('.item').forEach((el) => bindItem(el));
  updateWorkStat();
}

function curText(it) {
  if (it.edited) return it.edited;
  if (it.accepted && it.chosen) return it.chosen.text;
  return it.orig;
}

function levelName(l) {
  return ({ crit: '高危', high: '可疑', mid: '轻危', ok: '正常' })[l] || '正常';
}

function bindItem(el) {
  const k = Number(el.dataset.i);
  const it = S.items[k];

  el.querySelector('[data-act="tips"]').onclick = () => {
    el.querySelector('.tips').classList.toggle('open');
  };

  el.querySelector('[data-act="accept"]').onclick = () => {
    it.accepted = !it.accepted;
    if (!it.accepted) it.edited = null;
    renderItems();
    refreshAfter();
  };

  el.querySelector('[data-act="revert"]').onclick = () => {
    it.accepted = false;
    it.edited = null;
    renderItems();
    refreshAfter();
  };

  el.querySelector('[data-act="swap"]').onclick = () => {
    const cands = it.candidates || [];
    if (cands.length < 2) return toast('这句只有一种改法可换');
    const i = cands.findIndex((c) => it.chosen && c.text === it.chosen.text);
    const next = cands[(i + 1) % cands.length];
    it.chosen = next;
    it.edited = null;
    it.accepted = next.text !== it.orig;
    renderItems();
    refreshAfter();
  };

  const rew = el.querySelector('.rew');
  rew.addEventListener('focus', () => {
    if (rew.classList.contains('placeholder')) {
      rew.textContent = it.orig;
      rew.classList.remove('placeholder');
    }
  });
  rew.addEventListener('input', debounce(() => {
    const t = rew.textContent.trim();
    it.edited = t && t !== it.orig ? t : null;
    if (it.edited) { it.accepted = true; el.classList.add('accepted'); }
    updateWorkStat();
  }, 300));
  rew.addEventListener('blur', () => {
    const t = rew.textContent.trim();
    if (!t) { it.edited = null; renderItems(); }
  });
}

function updateWorkStat() {
  const n = S.items.length;
  const acc = S.items.filter((it) => it.accepted && curText(it) !== it.orig).length;
  $('#workStat').textContent = n ? `${acc}/${n} 句已采纳` : '等待检测';
}

/* ───────── 采纳/还原全部 ───────── */

function acceptAll() {
  S.items.forEach((it) => {
    if (it.chosen && it.chosen.text !== it.orig) it.accepted = true;
  });
  renderItems();
  refreshAfter();
}
function revertAll() {
  S.items.forEach((it) => { it.accepted = false; it.edited = null; });
  renderItems();
  refreshAfter();
}

/* ───────── 成稿合成 + 分数刷新 ───────── */

function composeText() {
  const paras = [];
  let pid = -1;
  let cur = null;
  for (const it of S.items) {
    if (it.para !== pid) { pid = it.para; cur = []; paras.push(cur); }
    cur.push(curText(it));
  }
  return paras.map((a) => a.join('')).join('\n\n');
}

const refreshAfter = debounce(async () => {
  const text = composeText();
  if (!text) return;
  try {
    const j = await api('/api/analyze', { text, platform: S.platform, mode: S.mode });
    S.lastAfter = j;
    renderSide({ after: j, summary: null });
  } catch { /* 静默 */ }
}, 420);

function renderSide(j) {
  const before = S.doc || {};
  const after = (j && (j.after && j.after.doc ? j.after.doc : j.after)) || null;
  if (!after) return;
  const be = after;
  const ai0 = scoreOf(before);
  const ai1 = scoreOf(be);
  const dup0 = before.dupRate ?? 0;
  const dup1 = be.dupRate ?? 0;

  setCmp('#cAfterAI', ai1.toFixed(1), ai1 - ai0, 1);
  setCmp('#cAfterCh', be.chars ?? '—', (be.chars ?? 0) - (before.chars ?? 0), 0);
  setCmp('#cAfterRisk', be.riskCount ?? '—', (be.riskCount ?? 0) - (before.riskCount ?? 0), 0);

  $('#cDeltaAI').className = ai1 < ai0 ? 'down' : (ai1 > ai0 ? 'up' : '');
  $('#cDeltaCh').className = '';
  $('#cDeltaRisk').className = (be.riskCount ?? 0) < (before.riskCount ?? 0) ? 'down' : 'up';

  // 当前成稿分数也反馈到卡片
  $('#aiNow').textContent = ai1.toFixed(1);
  const _dn2=document.querySelector('#dupNow'); if (_dn2) _dn2.textContent = dup1.toFixed(1);
  $('#aiBar').style.width = Math.min(100, ai1) + '%';
  $('.card.ai').classList.toggle('good', ai1 < (be.thresh?.low ?? 25));
  $('#aiSub').textContent = `成稿 ${bandText(be.band)} · 线 ${be.thresh?.mid ?? '—'} · 高危 ${be.riskCount ?? 0}/${be.sents ?? 0} 句${estimateSuffix((j && j.estimate) || (S.doc && S.doc.estimate))}`;

  renderRiskList(be, j.after && j.after.sents ? j.after.sents : null);
  updateWorkStat();
}

function setCmp(sel, val, delta, digits) {
  $(sel).textContent = val;
  const dEl = { '#cAfterAI': '#cDeltaAI', '#cAfterCh': '#cDeltaCh', '#cAfterRisk': '#cDeltaRisk' }[sel];
  if (!dEl) return;
  if (!Number.isFinite(delta)) { $(dEl).textContent = '—'; return; }
  const sign = delta > 0 ? '+' : '';
  $(dEl).textContent = delta === 0 ? '持平' : `${sign}${digits ? delta.toFixed(digits) : delta}`;
}

function renderRiskList(doc, sents) {
  const ul = $('#riskList');
  const risky = (sents || []).filter((s) => s.level === 'crit' || s.level === 'high');
  if (!risky.length) {
    ul.innerHTML = '<li class="ok">成稿没有高危句了 🎉</li>';
    return;
  }
  ul.innerHTML = risky.slice(0, 12).map((s, i) =>
    `<li><em>${s.level === 'crit' ? '高危' : '可疑'}</em>第 ${(s.i ?? i) + 1} 句 · AI ${s.ai ?? '—'}${s.repeat ? ` · 重复 ${s.repeat}%` : ''}</li>`).join('');
}

/* ───────── 导出 ───────── */

async function exportDocx() {
  if (!S.items.length) return toast('先跑一次改写');
  const items = S.items.map((it) => {
    const out = curText(it);
    return {
      orig: it.orig,
      out: it.accepted && out !== it.orig ? out : '',
      level: it.level,
      ai: it.ai,
      repeat: it.repeat,
    };
  });
  const after = S.lastAfter && S.lastAfter.doc ? S.lastAfter.doc : (S.lastAfter || {});
  try {
    const r = await fetch('/api/export/docx', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: '阡理改写稿',
        items,
        stats: {
          avgAI: scoreOf(after), dupRate: after.dupRate, sents: after.sents,
          platform: (S.platforms.find((p) => p.id === S.platform) || {}).name,
        },
      }),
    });
    if (!r.ok) throw new Error(await r.text());
    const blob = await r.blob();
    download(blob, '阡理改写稿.docx');
    toast('Word 已导出');
  } catch (e) {
    toast('导出失败：' + e.message, 3200);
  }
}

async function exportTxt() {
  if (!S.items.length) return toast('先跑一次改写');
  try {
    const r = await fetch('/api/export/txt', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: composeText() }),
    });
    if (!r.ok) throw new Error(await r.text());
    download(await r.blob(), '阡理成稿.txt');
    toast('纯文本已导出');
  } catch (e) {
    toast('导出失败：' + e.message, 3200);
  }
}

function download(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}

/* ───────── 提示词路线 / LLM ───────── */

let modalMode = 'prompt';

async function openPrompt() {
  if (!S.items.length) return toast('先跑一次检测或改写');
  try {
    const j = await api('/api/prompt', {
      text: composeText(),
      platform: S.platform,
      level: S.level,
      mode: S.mode === 'rewrite' ? 'rw' : S.mode,
    });
    modalMode = 'prompt';
    $('#modalTitle').textContent = '提示词（复制到网页版大模型里跑）';
    $('#modalText').value = `${j.system}\n\n---\n\n${j.user}`;
    $('#modalApply').style.display = 'none';
    $('#modal').classList.remove('hide');
  } catch (e) {
    toast('生成提示词失败：' + e.message, 3200);
  }
}

function openPaste() {
  modalMode = 'paste';
  $('#modalTitle').textContent = '把大模型返回的 JSON 贴回来';
  $('#modalText').value = '{"items":[{"i":0,"text":"……"}]}';
  $('#modalApply').style.display = '';
  $('#modal').classList.remove('hide');
}

function applyPasted() {
  const raw = $('#modalText').value.trim();
  let data = null;
  try {
    data = JSON.parse(raw);
  } catch {
    const m = raw.match(/\{[\s\S]*\}|\[[\s\S]*\]/);
    if (m) { try { data = JSON.parse(m[0]); } catch { /* 仍失败 */ } }
  }
  if (!data) return toast('没解析出 JSON');
  const list = Array.isArray(data) ? data : (data.items || []);
  if (!list.length) return toast('JSON 里没有 items');
  let n = 0;
  for (const it of list) {
    const idx = Number(it.i ?? it.index ?? it.id);
    const target = S.items[idx];
    if (!target || !it.text) continue;
    target.edited = String(it.text).trim();
    target.accepted = true;
    n++;
  }
  renderItems();
  refreshAfter();
  $('#modal').classList.add('hide');
  toast(`已回填 ${n} 句`);
}

async function runLLM() {
  if (!S.items.length) return toast('先跑一次离线改写');
  const sents = S.items.map((it) => ({ i: it.i, text: curText(it) }));
  setBusy(true);
  $('#workStat').textContent = '大模型改写中…';
  try {
    const r = await fetch('/api/rewrite/llm', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sents, platform: S.platform, level: S.level, mode: S.mode }),
    });
    if (!r.ok || !r.body) throw new Error(await r.text());
    const reader = r.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    let done = 0;
    for (;;) {
      const { value, done: fin } = await reader.read();
      if (fin) break;
      buf += dec.decode(value, { stream: true });
      const parts = buf.split('\n\n');
      buf = parts.pop() || '';
      for (const p of parts) {
        const line = p.split('\n').find((l) => l.startsWith('data:'));
        if (!line) continue;
        let ev;
        try { ev = JSON.parse(line.slice(5).trim()); } catch { continue; }
        if (ev.type === 'batch' && ev.items) {
          for (const it of ev.items) {
            const target = S.items.find((x) => x.i === it.i);
            if (target && it.text) { target.edited = it.text; target.accepted = true; done++; }
          }
          renderItems();
        } else if (ev.type === 'batch_error') {
          toast('有一批失败：' + (ev.message || ''), 3000);
        } else if (ev.type === 'done') {
          toast(`大模型改写完成（${done} 句）`);
        }
      }
    }
    refreshAfter();
  } catch (e) {
    toast('大模型改写失败：' + e.message, 4000);
  } finally {
    setBusy(false);
    updateWorkStat();
  }
}

/* ───────── 平台桥（CDP 接管已登录浏览器） ───────── */

const Bridge = { sites: [], site: 'generic', probe: null, lastRead: null, lastReport: null };

function bridgeMsg(html) { $('#bridgeResult').innerHTML = html; }
function reportMsg(html) { $('#reportResult').innerHTML = html; }

async function loadBridgeSites() {
  try {
    const j = await api('/api/bridge/sites');
    Bridge.sites = Array.isArray(j) ? j : (j.sites || []);
    const sel = $('#bridgeSite');
    sel.innerHTML = Bridge.sites.map((s) => `<option value="${s.id}">${escapeHtml(s.name)}</option>`).join('');
    if (Bridge.sites.some((s) => s.id === 'generic')) sel.value = 'generic';
    Bridge.site = sel.value;
    sel.onchange = () => { Bridge.site = sel.value; };
  } catch (e) {
    bridgeMsg(`桥接模块没加载：${escapeHtml(e.message)}`);
  }
}

async function bridgeProbe() {
  bridgeMsg('探测中…');
  try {
    const j = await api('/api/bridge/probe', {});
    if (j.ok) {
      Bridge.probe = j;
      $('#bridgeState').textContent = `已连接 · ${j.targets.length} 页`;
      const list = j.targets.map((t) => `· ${escapeHtml(t.title || '(无标题)')}\n  ${escapeHtml(t.url)}`).join('\n');
      bridgeMsg(`<span class="num">浏览器已连上</span>（${escapeHtml(j.base)}）\n${list}\n\n下一步：在浏览器里打开平台检测页并登录，再点「看当前页」。`);
    } else {
      Bridge.probe = null;
      $('#bridgeState').textContent = '未连接';
      bridgeMsg(`<span class="bad">没连上浏览器</span>\n${escapeHtml(j.error || '')}\n\n${escapeHtml(j.hint || '')}`);
    }
  } catch (e) { bridgeMsg(`<span class="bad">探测失败</span>：${escapeHtml(e.message)}`); }
}

async function bridgeInspect() {
  try {
    const j = await api('/api/bridge/inspect', { site: Bridge.site });
    $('#bridgeState').textContent = `已连接 · ${escapeHtml(j.title || '')}`.slice(0, 60);
    bridgeMsg(`当前页\n  ${escapeHtml(j.title || '(无标题)')}\n  ${escapeHtml(j.url || '')}`);
  } catch (e) { bridgeMsg(`<span class="bad">看页面失败</span>：${escapeHtml(e.message)}`); }
}

async function bridgeFill() {
  const text = S.items.length ? composeText() : $('#input').value;
  if (!text || text.trim().length < 20) return toast('先粘入正文或跑一次改写');
  bridgeMsg('正在把文本写进页面…');
  try {
    const j = await api('/api/bridge/fill', { site: Bridge.site, text });
    Bridge.lastRead = null;
    bridgeMsg(`<span class="num">已填入 ${j.chars} 字</span>（识别到 ${escapeHtml(j.tag || '')} 输入框）\n\n页面上的内容<b>没有提交</b>。请自己核对正文、标题、费用，确认无误再勾选下面的确认框。`);
    toast('已填入平台页面，未提交');
  } catch (e) { bridgeMsg(`<span class="bad">填充失败</span>：${escapeHtml(e.message)}`); }
}

async function bridgeRead() {
  bridgeMsg('读取页面上的百分比…');
  try {
    const j = await api('/api/bridge/read', { site: Bridge.site });
    Bridge.lastRead = j;
    const sum = j.summary || {};
    const lines = [];
    if (sum.aigc != null) lines.push(`AIGC 率：<span class="num">${sum.aigc}%</span>`);
    if (sum.dup != null) lines.push(`复制比：<span class="num">${sum.dup}%</span>`);
    const rest = (j.list || []).map((x) => `· ${escapeHtml(x.label || '(未命名)')}：${x.value}%`).join('\n');
    bridgeMsg(`${lines.length ? lines.join('\n') + '\n\n' : ''}抓到 ${(j.list || []).length} 个百分比\n${rest || '（页面上还没有数字，可能报告还没出）'}\n\n拿到了？往下拉「报告解析」存成标定样本。`);
  } catch (e) { bridgeMsg(`<span class="bad">读取失败</span>：${escapeHtml(e.message)}`); }
}

async function bridgeSubmit() {
  if (!$('#bridgeConfirm').checked) return toast('先勾选上面的确认框');
  bridgeMsg('已提交，等平台出结果（最长 5 分钟）…');
  try {
    const j = await api('/api/bridge/submit', { site: Bridge.site, confirm: true, waitSec: 240 });
    Bridge.lastRead = j;
    const sum = j.summary || {};
    bridgeMsg(`提交完成\nAIGC：<span class="num">${sum.aigc != null ? sum.aigc + '%' : '—'}</span>\n复制比：<span class="num">${sum.dup != null ? sum.dup + '%' : '—'}</span>`);
  } catch (e) {
    bridgeMsg(`<span class="bad">提交未完成</span>：${escapeHtml(e.message)}\n（若平台要人工过验证码/付款，请自己在浏览器里完成，再点「读报告数字」。）`);
  }
}

/* ───────── 报告解析 / 标定 ───────── */

function localPair() {
  const d = S.doc || {};
  const has = Number.isFinite(d.aiWeighted) || Number.isFinite(d.avgAI);
  return has ? { ai: scoreOf(d), dup: d.dupRate ?? 0 } : null;
}

async function reportParse() {
  const text = $('#reportText').value.trim();
  if (!text) return toast('先把报告文字粘进来');
  reportMsg('解析中…');
  try {
    const j = await api('/api/calibrate/report', { text });
    Bridge.lastReport = j;
    const r = j.report || {};
    const bits = [
      `平台：<span class="num">${escapeHtml(r.platformName || r.platform || '未识别')}</span>`,
      `AIGC 率：<span class="num">${r.aigc != null ? r.aigc + '%' : '无此字段'}</span>`,
      `复制比：<span class="num">${r.dup != null ? r.dup + '%' : '未抓到'}</span>`,
    ];
    if (r.dupExcludeQuoted != null) bits.push(`去除引用：${r.dupExcludeQuoted}%`);
    if (r.suspects && r.suspects.length) bits.push(`疑似段落：${r.suspects.length} 段`);
    const lp = localPair();
    reportMsg(bits.join('\n') + '\n\n' + (lp ? `本地分：AI ${lp.ai} / 重复 ${lp.dup}%` : '本地分：还没检测（先点左侧「只检测」）') + '\n点「存为标定样本」把两者配成一对，以后按这个平台的口径换算。');
  } catch (e) { reportMsg(`<span class="bad">解析失败</span>：${escapeHtml(e.message)}`); }
}

async function reportSample() {
  const text = $('#reportText').value.trim();
  if (!text) return toast('先把报告文字粘进来');
  const lp = localPair();
  if (!lp) return toast('先对成稿做一次检测，才知道本地分是多少');
  try {
    const j = await api('/api/calibrate/report', { text, local: lp, save: true });
    const fit = j.fitted || {};
    reportMsg(`已存为标定样本（本地 AI ${lp.ai} ↔ 官方 AI ${j.report?.aigc ?? '—'}%）\n样本数：${fit.n || 1}${fit.r2 != null ? `，拟合 r² = ${fit.r2}` : ''}\n之后这笔换算会自动出现在右栏「预估」里。`);
    toast('标定样本已保存');
  } catch (e) { reportMsg(`<span class="bad">保存失败</span>：${escapeHtml(e.message)}`); }
}

function bindBridge() {
  loadBridgeSites();
  $('#btnBridgeProbe').onclick = bridgeProbe;
  $('#btnBridgeInspect').onclick = bridgeInspect;
  $('#btnBridgeFill').onclick = bridgeFill;
  $('#btnBridgeRead').onclick = bridgeRead;
  $('#btnBridgeSubmit').onclick = bridgeSubmit;
  $('#bridgeConfirm').onchange = () => { $('#btnBridgeSubmit').disabled = !$('#bridgeConfirm').checked; };
  $('#btnReportParse').onclick = reportParse;
  $('#btnReportSample').onclick = reportSample;
}


/* ───────── 循环降 AI ───────── */
async function runLoop() {
  const text = $('#input').value.trim();
  if (!text) return toast('先把正文粘到左边');
  const btn = $('#btnLoop');
  const old = btn ? btn.textContent : '';
  if (btn) { btn.disabled = true; btn.textContent = '循环中…'; }
  try {
    const j = await api('/api/polish-loop', {
      text,
      level: S.level,
      platform: S.platform,
      mode: S.mode === 'rewrite' ? 'rw' : S.mode,
      options: { keepTerms: $('#keepTerms').checked, keepMeaning: $('#keepMeaning') ? $('#keepMeaning').checked : true },
      maxRounds: 6,
    });
    const lines = (j.rounds || []).map((r) => `第 ${r.round} 轮 ${r.before} → ${r.after}${r.llm ? '（含大模型）' : ''}`).join('\n');
    $('#input').value = j.text;
    updateInputStats();
    await runAnalyze();
    showModal('循环降 AI 结果', `${j.note}\n\n${lines}`, j.text);
  } catch (e) {
    toast('循环失败：' + e.message);
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = old || '循环降 AI'; }
  }
}

/* ───────── 事件绑定 ───────── */

function bindUI() {
  $('#input').addEventListener('input', updateInputStats);
  $('#btnRun').onclick = () => runRewrite();
  $('#btnAnalyze').onclick = runAnalyze;
  const bl = $('#btnLoop'); if (bl) bl.onclick = runLoop;
  $('#btnAcceptAll').onclick = acceptAll;
  $('#btnRevertAll').onclick = revertAll;
  $('#btnDocx').onclick = exportDocx;
  $('#btnTxt').onclick = exportTxt;
  $('#btnCopy').onclick = async () => {
    if (!S.items.length) return toast('先跑一次改写');
    try { await navigator.clipboard.writeText(composeText()); toast('成稿已复制'); }
    catch { toast('浏览器不允许剪贴板，请手动复制'); }
  };
  $('#btnPrompt').onclick = openPrompt;
  $('#btnPaste').onclick = openPaste;
  $('#btnLLM').onclick = runLLM;
  $('#modalClose').onclick = () => $('#modal').classList.add('hide');
  $('#modalCopy').onclick = async () => {
    try { await navigator.clipboard.writeText($('#modalText').value); toast('已复制'); }
    catch { $('#modalText').select(); toast('请按 Ctrl+C'); }
  };
  $('#modalApply').onclick = applyPasted;

  $$('#mode button').forEach((b) => {
    b.onclick = () => {
      $$('#mode button').forEach((x) => x.classList.toggle('on', x === b));
      S.mode = b.dataset.v === 'rw' ? 'rewrite' : b.dataset.v;
      if (S.items.length) runRewrite(true);
    };
  });
  $$('#level button').forEach((b) => {
    b.onclick = () => {
      $$('#level button').forEach((x) => x.classList.toggle('on', x === b));
      S.level = Number(b.dataset.v);
      if (S.items.length) runRewrite(true);
    };
  });

  $$('.panel-head[data-toggle]').forEach((h) => {
    h.onclick = () => h.closest('.panel').classList.toggle('closed');
  });

  $('#btnSample').onclick = () => {
    $('#input').value = SAMPLE;
    updateInputStats();
  };
  $('#btnClear').onclick = () => {
    $('#input').value = '';
    S.items = [];
    S.doc = null;
    renderItems();
    $('#empty').style.display = 'flex';
    $('#workStat').textContent = '等待检测';
    updateInputStats();
  };


  $('#preset').onchange = () => {
    const P = {
      deepseek: ['https://api.deepseek.com/v1', 'deepseek-chat'],
      qwen: ['https://dashscope.aliyuncs.com/compatible-mode/v1', 'qwen-plus'],
      zhipu: ['https://open.bigmodel.cn/api/paas/v4', 'glm-4-plus'],
      kimi: ['https://api.moonshot.cn/v1', 'moonshot-v1-8k'],
      ollama: ['http://127.0.0.1:11434/v1', 'qwen2.5:7b'],
    }[ $('#preset').value];
    if (P) { $('#baseUrl').value = P[0]; $('#model').value = P[1]; }
  };

  $('#btnSaveCfg').onclick = async () => {
    try {
      await api('/api/config', {
        preset: $('#preset').value,
        baseUrl: $('#baseUrl').value.trim(),
        model: $('#model').value.trim(),
        apiKey: $('#apiKey').value.trim(),
      });
      $('#apiKey').value = '';
      toast('配置已保存');
      await loadConfig();
    } catch (e) { toast('保存失败：' + e.message, 3200); }
  };

  $('#btnProbe').onclick = async () => {
    $('#probeMsg').textContent = '测试中…';
    try {
      const j = await api('/api/probe', {});
      $('#probeMsg').textContent = j.ok ? `连通正常 · ${j.model || ''}` : `失败：${j.error || ''}`;
    } catch (e) {
      $('#probeMsg').textContent = '失败：' + e.message;
    }
  };

  bindBridge();
}

const SAMPLE = `随着数字经济的快速发展，短视频平台在文化传播中的作用日益凸显，已成为青年群体获取信息的重要渠道。首先，平台通过算法推荐机制精准匹配用户兴趣，显著提升了内容触达效率；其次，平台降低了内容生产门槛，使普通人获得了表达机会；最后，平台构建了互动社区，增强了用户黏性。值得注意的是，上述机制在带来便利的同时，也引发了信息茧房、内容同质化等问题，这些问题的存在不容忽视。因此，构建多元共治的治理体系，对于促进短视频行业的高质量发展具有重要意义。

在研究方法上，本研究采用问卷调查法收集数据。首先，通过随机抽样确定了研究样本，共涉及三个城市的部分用户；其次，运用描述性统计对样本特征进行了分析；最后，借助回归模型检验了变量之间的关系。研究表明，平台使用时长对用户的认知多样性具有显著的负向影响，而内容审核强度则起到了重要的调节作用。总体而言，本研究为理解算法推荐的社会后果提供了有益参考，但受时间与资源限制，样本的代表性仍有待进一步增强。`;

boot();


// ─────────────────────────────
// 原文版：整篇文章对照
//   标红 = 本地判定"像机器写的"（AI 分高），红句下面挂改写后的版本
// ─────────────────────────────
function renderDocView() {
  const box = $('#docBody');
  if (!box) return;
  if (!S.items.length) {
    const sents = S.sents || (S.doc && S.doc.sents) || [];
    if (!sents.length) {
      box.innerHTML = '<p class="hint small">还没有内容：先把原文粘到左边，点「一键降重 + 降 AI」。</p>';
      return;
    }
    const pg = [];
    sents.forEach((sn) => {
      const pid = sn.para != null ? sn.para : 0;
      if (!pg[pid]) pg[pid] = [];
      pg[pid].push(sn);
    });
    box.innerHTML = pg.filter(Boolean).map((g) => {
      const inner = g.map((sn) => {
        const ai = sn.ai != null ? sn.ai : 0;
        let cls = '';
        if (ai >= 60) cls = 'sr-crit';
        else if (ai >= 45) cls = 'sr-warn';
        const tip = cls ? '<div class="sr-rew"><span class="sr-arrow">→</span>这句还没改：点「一键降重 + 降 AI」生成改写</div>' : '';
        return '<span class="sr-sent ' + cls + '" title="AI ' + ai + '">' + escapeHtml(sn.text) + '</span>' + tip;
      }).join('');
      return '<p class="sr-para">' + inner + '</p>';
    }).join('');
    return;
  }
  const paras = [];
  S.items.forEach((it, k) => {
    const pid = it.para != null ? it.para : 0;
    if (!paras[pid]) paras[pid] = [];
    paras[pid].push({ it, k });
  });
  box.innerHTML = paras.filter(Boolean).map((group) => {
    const inner = group.map(({ it, k }) => {
      const ai = it.ai != null ? it.ai : 0;
      const cur = curText(it);
      const changed = cur !== it.orig;
      let cls = '';
      if (ai >= 60) cls = 'sr-crit';
      else if (ai >= 45) cls = 'sr-warn';
      const sent = `<span class="sr-sent ${cls}" data-i="${k}" title="AI ${ai}">${escapeHtml(it.orig)}</span>`;
      const rew = changed
        ? `<div class="sr-rew"><span class="sr-arrow">→</span>${escapeHtml(cur)}</div>`
        : '';
      return sent + rew;
    }).join('');
    return `<p class="sr-para">${inner}</p>`;
  }).join('');
}

async function importFile(file) {
  if (!file) return;
  const ta = $('#input');
  const buf = await file.arrayBuffer();
  let bin = '';
  const bytes = new Uint8Array(buf);
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  const b64 = btoa(bin);
  ta.value = '读取中…';
  try {
    const j = await api('/api/import', { name: file.name, b64 });
    ta.value = j.text || '';
    updateInputStats();
    toast(`已导入 ${j.name}，${j.chars} 字`);
  } catch (e) {
    ta.value = '';
    updateInputStats();
    toast('导入失败：' + (e.message || e));
  }
}

async function runBest() {
  const text = $('#input').value.trim();
  if (!text) return toast('先把正文粘到左边');
  const btn = $raw('#btnBest');
  const old = btn ? btn.textContent : '';
  if (btn) { btn.disabled = true; btn.textContent = '压到底…'; }
  try {
    const j = await api('/api/polish-best', {
      text,
      level: S.level,
      platform: S.platform,
      mode: S.mode === 'rewrite' ? 'rw' : S.mode,
      options: { keepTerms: $('#keepTerms').checked, keepMeaning: $('#keepMeaning') ? $('#keepMeaning').checked : true, targetDrop: 60 },
      maxRounds: 5,
    });
    const lines = (j.rounds || []).map((r) => {
      const tried = (r.tried || []).map((t) => `${t.name} ${t.ai === null || t.ai === undefined ? '失败' : t.ai}`).join('、');
      return `第 ${r.round} 轮 最好 ${r.best}（${tried}）`;
    }).join('\n');
    $('#input').value = j.text || text;
    updateInputStats();
    await runAnalyze();
    $('#modalTitle').textContent = '全模型压到底';
    $('#modalText').value = `${j.note}\n\n模型池：${(j.engines || []).join('、') || '仅本地规则'}\n\n${lines}`;
    $('#modalApply').style.display = 'none';
    $('#modal').classList.remove('hide');
  } catch (e) {
    toast('压到底失败：' + e.message);
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = old || '全模型压到底'; }
  }
}

function bindBest() {
  const btn = document.querySelector('#btnBest');
  if (!btn) return;
  btn.addEventListener('click', runBest);
}

function bindImport() {
  const btn = document.querySelector('#btnImport');
  const input = document.querySelector('#fileInput');
  if (!btn || !input) return;
  btn.addEventListener('click', () => input.click());
  input.addEventListener('change', () => {
    const f = input.files && input.files[0];
    if (f) importFile(f);
    input.value = '';
  });
}

function bindWorkView() {
  const seg = $('#workView');
  if (!seg) return;
  const apply = (mode) => {
    seg.querySelectorAll('button').forEach((x) => x.classList.toggle('on', x.dataset.v === mode));
    const isDoc = mode === 'doc';
    const dv = $('#docView');
    const items = $('#items');
    if (dv) dv.hidden = !isDoc;
    if (items) items.style.display = isDoc ? 'none' : '';
    if (isDoc) renderDocView();
  };
  seg.querySelectorAll('button').forEach((b) => {
    b.addEventListener('click', () => apply(b.dataset.v));
  });
  window.__applyWorkView = apply;
}

bindWorkView();
  if (typeof bindImport === 'function') bindImport();
  if (typeof bindBest === 'function') bindBest();

// 逐句改动后如果正停在"原文版"，同步刷新
if (typeof window.renderItems === 'function') {
  const _ri = window.renderItems;
  window.renderItems = function () {
    _ri();
    const dv = $('#docView');
    if (dv && !dv.hidden) renderDocView();
  };
}
