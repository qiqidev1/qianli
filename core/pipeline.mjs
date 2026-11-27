/**
 * 管线层：分析 → 逐句改写 → 整篇贪心。
 * server.mjs 与 test/*.mjs 共用这一层，保证"界面上的分"和"自测的分"是同一把尺
 * （此前 full.mjs 自己拼句子、没走整篇贪心，于是深度 3 的分数比服务端高出一大截）。
 */
import { analyzeStructure, textStats } from './text.mjs';
import { analyzeDoc, scoreAI, scoreRepeat, advise, levelOf } from './risk.mjs';
import { rewriteSentence, appendLimit } from './rewrite.mjs';
import { humanize } from './humanize.mjs';
import { getPlatform } from './platforms.mjs';
import { loadIndex } from './corpus.mjs';

/** 整篇分析：文档级指标 + 逐句分数/命中/建议 */
export function analyzeText(text, { platform = 'cnki', mode = 'both' } = {}) {
  const struct = analyzeStructure(text);
  const idx = loadIndex();
  const p = getPlatform(platform);
  const res = analyzeDoc(struct, { corpusGrams: idx.set, gramSrc: idx.src, platform: p, mode });
  const stats = textStats(text);
  // 平台口径：同一篇文本的"AI 特征强度"是不变的，但各家的敏感度不同——
  // 于是用 aiWeight 做口径加权、用 strictness 推判定线（越严格线越低），
  // 再按这套线给出 band。原始值保留在 aiRaw / bandRaw，方便界面对照。
  const aiW = p.aiWeight ?? 1;
  const k = 1.35 - 0.5 * (p.strictness ?? 0.85);
  const thresh = {
    high: Math.round(60 * k),
    mid: Math.round(40 * k),
    low: Math.round(25 * k),
  };
  const aiRaw = res.doc.avgAI;
  const aiWeighted = Math.round(aiRaw * aiW * 10) / 10;
  const band =
    aiWeighted >= thresh.high ? '高' : aiWeighted >= thresh.mid ? '中高' : aiWeighted >= thresh.low ? '中' : '低';
  return {
    doc: { ...res.doc, ...stats, aiRaw, aiWeighted, aiWeight: aiW, thresh, band, bandRaw: res.doc.band },
    sents: res.sents.map((s) => ({
      i: s.idx,
      para: s.para,
      text: s.text,
      len: s.len,
      ai: s.ai,
      repeat: s.repeat,
      risk: s.risk,
      level: s.level,
      hits: s.hits.map((h) => ({ k: h.k, label: h.label, w: h.w, kind: h.kind, src: h.src })),
      tips: advise(s),
    })),
    platform: { id: p.id, name: p.name, notes: p.notes, preferLevel: p.preferLevel, strictness: p.strictness },
    corpus: { docs: idx.docs.length, chars: idx.total },
  };
}

/** 单句改写 + 候选池评分（AI / 重复 / 综合风险 / 等级） */

/* ── 拆句候选：把一句在逗号处拆成两句（保义，只改标点与语序） ──
   句子长度起伏（CV）是本地评分器里权重很高的一项，拆句能稳定降分。 */
function splitCandidates(text) {
  const out = [];
  const t = String(text || '').replace(/[；;]/g, '，');
  const parts = t.split('，').map((x) => x.trim()).filter(Boolean);
  if (parts.length < 3) return out;
  for (let i = 1; i < parts.length; i++) {
    // 拆出来的前后半句都得够长，否则会出现「这样一来。搭建……」这种碎片
    if (parts[i - 1].length < 8 || parts.slice(i).join('，').length < 8) continue;
    const a = parts.slice(0, i).join('，');
    const b = parts.slice(i).join('，');
    const mk = (x) => (/[。！？]$/.test(x) ? x : x + '。');
    out.push({ text: mk(a) + mk(b), steps: ['拆句×1'], safe: true, note: '', delta: 0, fid: 2 });
  }
  return out;
}

export function rewriteOne(sent, level, { platform, options = {}, corpusSet } = {}) {
  const cands = rewriteSentence(sent.text, {
    level,
    terms: options.terms || [],
    variants: options.variants ?? 3,
    expand: options.expand !== false,
  });
  if (level >= 1 && cands.length) {
    const extra = [];
    for (const c of cands) {
      extra.push(...splitCandidates(c.text));
      const h3 = humanize(c.text, 3);
      const h33 = h3 ? humanize(h3, 3) : '';
      if (h33 && h33 !== h3 && h33 !== c.text) {
        extra.push({ text: h33, steps: ['人味化×3'], safe: true, note: '', delta: 0, fid: 3 });
      }
      if (h3 && h3 !== c.text) { extra.push({ text: h3, steps: ['人味化×2'], safe: true, note: '', delta: 0, fid: 3 }); extra.push(...splitCandidates(h3)); }
    }
    for (const e of extra) if (!cands.some((c) => c.text === e.text)) cands.push(e);
  }
  getPlatform(platform); // 平台画像目前只影响分析与提示词，这里保留调用以便后续按平台微调
  // 人味化补充候选：专门打句首机械连接词、分号并列链、超长句
  if (cands.length) {
    const base = cands
      .slice()
      .sort((a, b) => scoreAI(a.text, {}).ai - scoreAI(b.text, {}).ai)[0];
    const hText = humanize(base.text, level);
    if (hText && hText !== base.text && !cands.some((c) => c.text === hText)) {
      cands.push({ text: hText, steps: [...(base.steps || []), '人味化×1'], safe: true, note: '', delta: hText.length - base.text.length, fid: base.fid });
    }
  }
  const out = cands.map((c) => {
    const ai2 = scoreAI(c.text, {}).ai;
    const rp2 = scoreRepeat(c.text, corpusSet).repeat;
    const risk = Math.round(Math.max(ai2, rp2) * 0.6 + (ai2 + rp2) * 0.2);
    return { ...c, ai: ai2, repeat: rp2, risk, level: levelOf(risk) };
  });
  return {
    i: sent.i,
    para: sent.para,
    orig: sent.text,
    ai: sent.ai,
    repeat: sent.repeat,
    level: sent.level,
    tips: advise(sent),
    candidates: out,
    best: out.reduce((a, b) => (a.risk <= b.risk ? a : b), out[0]),
  };
}

/**
 * 整篇贪心：单句最优秀 ≠ 整篇最优（拆句会改变段内节奏与同构密度）。
 * 逐句从各自候选池里挑"整篇 AI 分 + 重复率"最低的那个，保证深度越深只会更好。
 */
export function polishWhole(items, { platform, mode, level = 2, options = {} } = {}) {
  const n = items.length;
  if (!n) return items;
  if (n > 260) return items; // 超长文放弃整篇贪心，避免 O(n²) 打分
  const origChars = items.reduce((a, it) => a + (it.orig || '').length, 0);
  // 原文基线：整篇贪心/啰嗦化之后必须不劣于它，否则整段回退（"深度越深反而越高"的兜底）
  const buildOrig = () => {
    const paras = [];
    let pid = -1;
    let arr = null;
    for (let k = 0; k < n; k++) {
      if (items[k].para !== pid) {
        pid = items[k].para;
        arr = [];
        paras.push(arr);
      }
      arr.push(items[k].orig || '');
    }
    return paras.map((a) => a.join('')).join('\n\n');
  };
  const baseDoc = analyzeText(buildOrig(), { platform, mode }).doc;
  const snapshot = () => items.map((it) => ({ best: it.best }));
  const pick = items.map((it) => it.best || { text: it.orig });
  const build = () => {
    const paras = [];
    let pid = -1;
    let arr = null;
    for (let k = 0; k < n; k++) {
      if (items[k].para !== pid) {
        pid = items[k].para;
        arr = [];
        paras.push(arr);
      }
      arr.push(pick[k].text);
    }
    return paras.map((a) => a.join('')).join('\n\n');
  };
  // 深度 3 的取舍：分数优先、字数为辅（编码成一个 key，避免两段式比较）。
  // 分数乘 1000 后再减去"多出来的字数"（封顶 900）——即：多 1 个字只值 0.001 分，
  // 所以"为凑字数升分"的候选一律淘汰，"分不变而更长"的候选才会胜出。
  const keyOf = (doc) => {
    const base = doc.avgAI + doc.dupRate * 0.5;
    if (level < 3) return base;
    return base * 1000 - Math.min(900, Math.max(0, doc.chars - origChars));
  };
  let best = keyOf(analyzeText(build(), { platform, mode }).doc);
  for (let k = 0; k < n; k++) {
    const cands = items[k].candidates || [];
    const cur = pick[k];
    let win = null;
    let winKey = best;
    for (const c of cands) {
      if (!c || c.text === cur.text) continue;
      pick[k] = c;
      const k2 = keyOf(analyzeText(build(), { platform, mode }).doc);
      if (k2 < winKey - 1e-9) {
        winKey = k2;
        win = c;
      }
    }
    pick[k] = win || cur;
    best = winKey;
    if (win) items[k].best = win;
  }
  // ── 深度 3 的"啰嗦化"：在分数不劣的预算内，给最干净的句子补一句边界说明 ──
  //    补的句子自带"本文/括注/破折号"这类人写痕迹，所以能加字而不升分；
  //    但每补一句都重算全篇，一旦越过预算立刻撤回——保证 L3 的 AI 分不劣于 L2。
  if (level >= 3) {
    const target = Math.round(origChars * 1.04);
    const nowAI = () => analyzeText(build(), { platform, mode }).doc.avgAI;
    const guard = nowAI() + 0.2; // 只允许分数基本不动（≤0.2）的前提下加字
    const chars = () => build().replace(/\s/g, '').length;
    const order = items.map((_, k) => k).sort((a, b) => (items[a].ai ?? 99) - (items[b].ai ?? 99));
    let seq = 0;
    for (const k of order) {
      if (chars() >= target) break;
      const prev = pick[k];
      const txt = appendLimit(prev.text, seq);
      if (txt === prev.text) continue;
      pick[k] = { ...prev, text: txt };
      if (nowAI() > guard) {
        pick[k] = prev; // 超预算：撤回这一句的补边界
        continue;
      }
      seq++;
      const b = items[k].best || prev;
      items[k].best = {
        ...b,
        text: txt,
        steps: [...(b.steps || []), '补边界×1'],
        delta: txt.length - (items[k].orig || '').length,
      };
    }
  }

  // ── 降分冲刺：按档位目标（L1≥10%、L2≥20%、L3≥30%）主动挑候选下沉 ──
  //  守两条线：① 保护专业术语——原文里的术语一个不少；② 保护原文意思——
  //  句数不减、字数在 0.72~1.42 倍之间、数字/百分比原样保留、实词覆盖率≥0.55。
  {
    const dropWant = Number(options.targetDrop ?? ({ 1: 10, 2: 20, 3: 30 })[level] ?? 20);
    const goal = baseDoc.avgAI * (1 - Math.min(60, Math.max(0, dropWant)) / 100);
    const TERMS = Array.isArray(options.terms) ? options.terms.filter((t) => t && t.length > 1) : [];
    const nums = (t) => (String(t).match(/\d+(?:\.\d+)?%?/g) || []).sort().join(',');
    const density = (a, b) => {
      if (!a.length) return 1;
      const set = new Set(a);
      const hit = b.filter((ch) => set.has(ch)).length;
      return hit / a.length;
    };
    const wordish = (t) => String(t).replace(/[^\u4e00-\u9fa5A-Za-z0-9]/g, '').split('');
    const meaningOk = (orig, cand) => {
      if (!orig || !cand) return false;
      const len = cand.length / orig.length;
      if (len < 0.72 || len > 1.42) return false;
      if (nums(orig) !== nums(cand)) return false;
      for (const t of TERMS) if (orig.indexOf(t) >= 0 && cand.indexOf(t) < 0) return false;
      if (options.keepMeaning !== false && density(wordish(orig), wordish(cand)) < 0.55) return false;
      return true;
    };
    let guard = 0;
    while (guard++ < 400) {
      const doc = analyzeText(build(), { platform, mode }).doc;
      if (doc.avgAI <= goal + 1e-9) break;
      let pickK = -1;
      let bestAI = -1;
      for (let k = 0; k < n; k++) {
        const a = scoreAI(pick[k].text, {}).ai;
        if (a > bestAI) { bestAI = a; pickK = k; }
      }
      if (pickK < 0) break;
      const it = items[pickK];
      const used = new Set((it.candidates || []).map((c) => c.text));
      const cur = pick[pickK];
      const pool = (it.candidates || [])
        .filter((c) => c && c.text !== cur.text && meaningOk(it.orig, c.text))
        .sort((a, b) => (a.ai ?? scoreAI(a.text, {}).ai) - (b.ai ?? scoreAI(b.text, {}).ai));
      if (!pool.length) {
        // 这一句在按比例分配里没拿到候选：现场补两条（人味化 + 拆句），
        // 让"降到目标"不被比例卡死；仍然过 meaningOk 的保真校验。
        const seed = it.orig || '';
        const extra = [];
        const h = humanize(seed, 3);
        if (h && h !== seed) extra.push({ text: h, steps: ['人味化×现场'], safe: true, note: '', delta: h.length - seed.length });
        for (const sp of splitCandidates(seed)) extra.push({ ...sp, steps: ['拆句×现场'] });
        for (const e of extra) {
          if (meaningOk(seed, e.text) && !(it.candidates || []).some((c) => c && c.text === e.text)) {
            it.candidates = [...(it.candidates || []), e];
          }
        }
      }
      let usable = pool;
      if (!usable.length) {
        usable = (it.candidates || [])
          .filter((c) => c && c.text !== cur.text && meaningOk(it.orig, c.text))
          .sort((a, b) => (a.ai ?? scoreAI(a.text, {}).ai) - (b.ai ?? scoreAI(b.text, {}).ai));
      }
      if (!usable.length) {
        // 这一句没有可用候选，标记跳过，避免死循环
        it.__dropDone = true;
        if (items.every((x) => x.__dropDone)) break;
        continue;
      }
      let took = null;
      for (const c of usable) {
        if (c.text === cur.text) continue;
        pick[pickK] = c;
        const nd = analyzeText(build(), { platform, mode }).doc;
        if (nd.avgAI < doc.avgAI - 1e-9) { took = c; break; }
        pick[pickK] = cur;
      }
      if (!took) { it.__dropDone = true; if (items.every((x) => x.__dropDone)) break; continue; }
      const b = it.best || cur;
      it.best = { ...took, steps: [...(b.steps || took.steps || []), '降分冲刺'], delta: took.text.length - (it.orig || '').length };
      if (used.size && false) break;
    }
  }
  // ── 兜底：绝不比原文更机器 ─────────────────────────────────
  //  加字、换长说法会让评分器把"解释性废话/术语堆叠"算成机器腔（实测 40.5 → 41.9）。
  //  这里做"逐句修复"：先撤所有补边界句，再按句把改动退回原文，
  //  每次退一句就重算全篇，只保留让全篇分数真的下降的那些改动。
  const nowDoc = () => analyzeText(build(), { platform, mode }).doc;
  const worse = () => nowDoc().avgAI > baseDoc.avgAI + 0.05;
  if (worse()) {
    // 1) 撤掉"补边界"这类纯加字
    for (let k = 0; k < n; k++) {
      const b = items[k].best;
      if (b && b.steps && b.steps.indexOf('补边界×1') >= 0) {
        pick[k] = { text: items[k].orig || '', steps: [] };
        items[k].best = { text: items[k].orig || '', steps: [], delta: 0 };
      }
    }
    // 2) 逐句退改：从"最像机器"的句子开始，退一句看全篇分；
    //    退了不变差就留着（说明这句是加字元凶），变差就恢复。
    if (worse() && n <= 120) {
      const order = items
        .map((it, k) => ({ k, ai: it.ai ?? 0 }))
        .filter(({ k }) => ((items[k].best && items[k].best.text) || '') !== (items[k].orig || ''))
        .sort((a, b) => b.ai - a.ai);
      for (const { k } of order) {
        if (!worse()) break;
        const keepBest = items[k].best;
        const keepPick = pick[k];
        const before = nowDoc().avgAI;
        items[k].best = { text: items[k].orig || '', steps: [], delta: 0 };
        pick[k] = { text: items[k].orig || '' };
        if (nowDoc().avgAI > before + 1e-9) {
          items[k].best = keepBest;
          pick[k] = keepPick;
        }
      }
    } else if (worse()) {
      for (let k = 0; k < n; k++) {
        items[k].best = { text: items[k].orig || '', steps: ['回退·原文'], delta: 0 };
        pick[k] = { text: items[k].orig || '' };
      }
    }
  }
  // ── 改写比例：轻度 30% / 中度 60% / 重度 90% ──────────────
  //  只保留"最像机器"的那部分句子被改写，其余回原文，保证整篇改动幅度可控。
  const RATIO = { 1: 0.3, 2: 0.6, 3: 0.9 };
  const ratio = RATIO[level];
  if (ratio && ratio < 1) {
    const changed = items
      .map((it, k) => ({ k, it }))
      .filter(({ it }) => ((it.best && it.best.text) || '') !== (it.orig || ''));
    const allow = Math.max(1, Math.round(n * ratio));
    if (changed.length > allow) {
      const keep = changed
        .slice()
        .sort((a, b) => (b.it.ai ?? 0) - (a.it.ai ?? 0))
        .slice(0, allow)
        .map((x) => x.k);
      const keepSet = new Set(keep);
      for (const { k, it } of changed) {
        if (!keepSet.has(k)) {
          it.best = { text: it.orig || '', steps: ['保留原文·按比例'], delta: 0 };
        }
      }
    }
  }
  return items;
}
