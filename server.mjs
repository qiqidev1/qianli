/**
 * 阡理 Qianli · 本地服务
 * 零依赖：node:http + node:fs，不需要 npm install。
 * 启动：node server.mjs  → http://127.0.0.1:7788
 */

import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { analyzeStructure, textStats, splitSentences, countWords, normalize } from './core/text.mjs';
import { analyzeDoc, scoreAI, scoreRepeat, advise, levelOf } from './core/risk.mjs';
import { rewriteSentence } from './core/rewrite.mjs';
import { PLATFORM_LIST, getPlatform, LEVELS } from './core/platforms.mjs';
import { buildSystemPrompt, buildUserPrompt, parseItems } from './core/prompts.mjs';
import { chat, getConfig, saveConfig, publicConfig, probe } from './core/llm.mjs';
import { addDoc, removeDoc, corpusStats, loadIndex } from './core/corpus.mjs';
import { buildDocx } from './core/docx.mjs';
import { analyzeText, rewriteOne, polishWhole } from './core/pipeline.mjs';
import { extractText } from './core/import.mjs';
import { parseReport, addSample, clearCalibration, calibrationSummary, applyCalibration } from './core/calibrate.mjs';
import { siteList } from './bridge/sites.mjs';
import { probeBrowser } from './bridge/cdp.mjs';
import { connectFor, inspectPage, fillPaper, clickSubmit, waitReport, readPercents, summarizePercents } from './bridge/ops.mjs';

const ROOT = import.meta.dirname;
const WEB = path.join(ROOT, 'web');
const PORT = Number(process.env.QIANLI_PORT || 7788);
const HOST = process.env.QIANLI_HOST || '127.0.0.1';
const MAX_BODY = 12 * 1024 * 1024;

// 桌面外壳（阡理.exe）会把自己的 pid 传进来：外壳被强杀/崩溃后，
// 服务不该继续挂在后台占着端口——那样下次双击会因为健康检查通过而连到一个没有界面的旧进程。
const PARENT_PID = Number(process.env.QIANLI_PARENT_PID || 0);
if (PARENT_PID > 0) {
  const guard = setInterval(() => {
    try {
      process.kill(PARENT_PID, 0);
    } catch {
      clearInterval(guard);
      setTimeout(() => process.exit(0), 120);
    }
  }, 4000);
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

function send(res, code, body, headers = {}) {
  const isBuf = Buffer.isBuffer(body);
  res.writeHead(code, {
    'cache-control': 'no-store',
    ...(isBuf ? {} : { 'content-type': 'application/json; charset=utf-8' }),
    ...headers,
  });
  res.end(isBuf ? body : JSON.stringify(body));
}

function sendFile(res, file) {
  try {
    const abs = path.resolve(file);
    if (!abs.startsWith(WEB)) return send(res, 403, { error: 'forbidden' });
    const buf = fs.readFileSync(abs);
    const ext = path.extname(abs).toLowerCase();
    res.writeHead(200, { 'content-type': MIME[ext] || 'application/octet-stream', 'cache-control': 'no-store' });
    res.end(buf);
  } catch {
    send(res, 404, { error: 'not found' });
  }
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) { reject(new Error('请求体过大（>12MB）')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw) return resolve({});
      try { resolve(JSON.parse(raw)); } catch (e) { reject(new Error('JSON 解析失败：' + e.message)); }
    });
    req.on('error', reject);
  });
}

/** 带平台权重的整篇分析 */
// 分析 / 单句改写 / 整篇贪心已抽到 core/pipeline.mjs ——
// 服务端与 test/*.mjs 共用同一实现，避免"界面上的分"和"自测的分"两把尺。
const runAnalyze = analyzeText;


/* ── 循环降 AI：本地改写 + 大模型润色，一轮一轮往下压，直到降不动 ── */
function localPass(text, { level, platform, mode, options }) {
  const base = runAnalyze(text, { platform, mode });
  const idx = loadIndex();
  const items = base.sents.map((s) => rewriteOne(s, level, { platform, options, corpusSet: idx.set }));
  polishWhole(items, { platform, mode, level, options });
  const paras = [];
  let pid = -1;
  let arr = null;
  for (const it of items) {
    if (it.para !== pid) { pid = it.para; arr = []; paras.push(arr); }
    arr.push(it.best ? it.best.text : it.orig);
  }
  return paras.map((a) => a.join('')).join('\n\n');
}

async function llmPass(text, { level, model }) {
  const cfg = getConfig();
  if (!cfg || !cfg.apiKey) return { ok: false, text };
  try {
    const sys = '你是中文论文润色助手。任务：在不改变原意、不改动专业术语与数字的前提下，把文字改得更像人写的口语化学术表达，降低 AI 生成痕迹。只输出改写后的正文，不要解释、不要加标题。';
    const user = `改写深度：${level === 1 ? '轻度' : level === 2 ? '中度' : '深度'}。\n原文：\n${text}`;
    const r = await chat([{ role: 'system', content: sys }, { role: 'user', content: user }], { maxTokens: 4096, temperature: 1.0, model: model || undefined });
    if (r && r.ok && r.text && r.text.trim().length > text.length * 0.4) return { ok: true, text: r.text.trim() };
    return { ok: false, text, error: (r && r.error) || '空返回' };
  } catch (e) {
    return { ok: false, text, error: e.message };
  }
}

async function polishLoop(text, { level = 2, platform = 'cnki', mode = 'both', options = {}, maxRounds = 6, useLLM = true }) {
  const rounds = [];
  let cur = text;
  let curAI = runAnalyze(cur, { platform, mode }).doc.avgAI;
  const startAI = curAI;
  let stall = 0;
  for (let r = 1; r <= maxRounds; r++) {
    const next = localPass(cur, { level, platform, mode, options });
    let cand = next;
    let usedLLM = false;
    if (useLLM) {
      const ll = await llmPass(next, { level });
      if (ll.ok) { cand = ll.text; usedLLM = true; }
    }
    const ai = runAnalyze(cand, { platform, mode }).doc.avgAI;
    const better = ai < curAI - 0.5;
    rounds.push({ round: r, before: Number(curAI.toFixed(1)), after: Number(ai.toFixed(1)), llm: usedLLM });
    if (better) { cur = cand; curAI = ai; stall = 0; } else { stall++; }
    if (stall >= 2) break;
  }
  const drop = startAI > 0 ? ((startAI - curAI) / startAI) * 100 : 0;
  return {
    text: cur,
    start: Number(startAI.toFixed(1)),
    end: Number(curAI.toFixed(1)),
    drop: Number(drop.toFixed(1)),
    rounds,
    stalled: true,
    note: `降不动了：本地规则 + 大模型一共走了 ${rounds.length} 轮，AI 特征值从 ${startAI.toFixed(1)} 降到 ${curAI.toFixed(1)}（-${drop.toFixed(1)}%）。再往下要改实质内容，会伤原意，所以停在这里。`,
  };
}

/**
 * 全模型压到底：本地引擎 + 所有已配置 key 的大模型轮流上，
 * 每一轮把各家结果都打一遍分，只留最低的那份，连降不动两轮就收。
 */
async function polishBest(text, { level = 2, platform = 'cnki', mode = 'both', options = {}, maxRounds = 5, engines = [] } = {}) {
  const cfg = getConfig();
  const fromCfg = Array.isArray(cfg && cfg.llmPool) && cfg.llmPool.length
    ? cfg.llmPool.filter(Boolean)
    : [cfg && cfg.model ? cfg.model : 'deepseek-chat', 'deepseek-chat'];
  const pool = [...new Set((Array.isArray(engines) && engines.length ? engines : fromCfg).filter(Boolean))].slice(0, 6);
  if (!cfg || !cfg.apiKey) pool.length = 0;
  const startedAt = Date.now();
  const budgetMs = Number(process.env.QIANLI_BEST_BUDGET_MS || 90000);
  let overBudget = false;
  const score = (t) => runAnalyze(t, { platform, mode }).doc.avgAI;
  let bestText = text;
  let bestAI = score(text);
  const startAI = bestAI;
  const rounds = [];
  let stall = 0;
  for (let r = 1; r <= maxRounds; r++) {
    const tried = [];
    const push = (name, t) => {
      if (!t || typeof t !== 'string') return;
      const ai = score(t);
      tried.push({ name, ai: Number(ai.toFixed(2)) });
      if (ai < bestAI - 0.3) {
        bestAI = ai;
        bestText = t;
      }
    };
    push('本地规则', localPass(bestText, { level, platform, mode, options }));
    for (const model of pool) {
      if (Date.now() - startedAt > budgetMs) { overBudget = true; break; }
      const out = await llmPass(bestText, { level, model });
      if (out && out.ok) push(model, out.text);
      else tried.push({ name: model, ai: null, error: (out && out.error) || '失败' });
    }
    const improved = bestAI < (rounds.length ? rounds[rounds.length - 1].best : startAI) - 0.3;
    rounds.push({ round: r, best: Number(bestAI.toFixed(2)), tried });
    if (improved) stall = 0; else stall += 1;
    if (stall >= 2) break;
    if (Date.now() - startedAt > budgetMs) { overBudget = true; break; }
  }
  const drop = startAI > 0 ? ((startAI - bestAI) / startAI) * 100 : 0;
  return {
    text: bestText,
    start: Number(startAI.toFixed(1)),
    end: Number(bestAI.toFixed(1)),
    drop: Number(drop.toFixed(1)),
    rounds,
    engines: pool,
    note: `跑完 ${rounds.length} 轮（本地 + ${pool.length} 个模型），AI 特征值 ${startAI.toFixed(1)} → ${bestAI.toFixed(1)}（-${drop.toFixed(1)}%）。${overBudget ? '已到时间上限（90 秒），剩下的轮次只用本地规则。' : '再往下要改实质内容，会伤原意，所以停在这里。'}`,
  };
}



const routes = {
  'GET /api/health': () => ({ ok: true, name: '阡理 Qianli', version: '1.0.0', at: Date.now() }),

  'GET /api/platforms': () => ({
    platforms: PLATFORM_LIST.map((p) => ({
      id: p.id, name: p.name, full: p.full, strictness: p.strictness,
      preferLevel: p.preferLevel, notes: p.notes, dupN: p.dupN,
    })),
    levels: Object.values(LEVELS),
  }),

  'GET /api/config': () => publicConfig(),
  'POST /api/config': (body) => {
    saveConfig(body || {});
    return publicConfig();
  },
  'POST /api/probe': async () => probe(),

  'POST /api/polish-best': async (body) => {
    const text = normalize(body.text || '');
    if (!text) throw new Error('没有文本');
    return polishBest(text, {
      level: Number(body.level) || 2,
      platform: body.platform || 'cnki',
      mode: body.mode || 'both',
      options: body.options || {},
      maxRounds: Math.min(8, Number(body.maxRounds) || 5),
      engines: Array.isArray(body.engines) ? body.engines : [],
    });
  },

  'POST /api/import': (body) => {
    const name = String(body.name || 'imported.txt');
    const b64 = String(body.b64 || '').replace(/^data:[^,]*,/, '');
    if (!b64) throw new Error('文件是空的');
    const buf = Buffer.from(b64, 'base64');
    if (buf.length > 24 * 1024 * 1024) throw new Error('文件超过 24MB');
    const text = extractText(name, buf);
    if (!text || !text.trim()) throw new Error('这个文件里没读到文字（可能是纯图片或扫描件）');
    return { name, chars: text.length, text };
  },

  'POST /api/analyze': (body) => {
    const text = normalize(body.text || '');
    if (!text) throw new Error('没有文本');
    const r = runAnalyze(text, { platform: body.platform, mode: body.mode });
    return { ...r, estimate: applyCalibration(r.doc, body.platform || 'cnki') };
  },

  'POST /api/polish-loop': async (body) => {
    const text = normalize(body.text || '');
    if (!text) throw new Error('没有文本');
    const level = Number(body.level) || 2;
    return await polishLoop(text, {
      level,
      platform: body.platform || 'cnki',
      mode: body.mode || 'both',
      options: body.options || {},
      maxRounds: Math.min(10, Number(body.maxRounds) || 6),
      useLLM: body.useLLM !== false,
    });
  },

  'POST /api/rewrite': (body) => {
    const text = normalize(body.text || '');
    if (!text) throw new Error('没有文本');
    const level = Number(body.level) || 2;
    const platform = body.platform || 'cnki';
    const options = body.options || {};
    const base = runAnalyze(text, { platform, mode: body.mode || 'both' });
    const idx = loadIndex();
    const items = base.sents.map((s) => rewriteOne(s, level, { platform, options, corpusSet: idx.set }));
    polishWhole(items, { platform, mode: body.mode || 'both', level, options });
    const minRisk = Number(body.minRisk ?? 0);
    const picked = items.filter((it) => it.risk >= minRisk);

    // 前后对照必须"同一把尺"：把改写稿重新组段，再跑一遍整篇分析
    // （只对单句打分会让 after 天然偏低，等于自己给自己发奖状）
    const paras = [];
    let curPid = -1;
    let curArr = null;
    for (const it of items) {
      if (it.para !== curPid) { curPid = it.para; curArr = []; paras.push(curArr); }
      curArr.push(it.best ? it.best.text : it.orig);
    }
    const afterText = paras.map((arr) => arr.join('')).join('\n\n');
    const after = runAnalyze(afterText, { platform, mode: body.mode || 'both' });

    return {
      ...base,
      level,
      items,
      estimate: applyCalibration(after.doc, platform),
      after: { doc: after.doc, sents: after.sents.map((s) => ({ i: s.i, ai: s.ai, repeat: s.repeat, risk: s.risk, level: s.level })) },
      summary: {
        beforeAI: base.doc.avgAI,
        afterAI: after.doc.avgAI,
        beforeDup: base.doc.dupRate,
        afterDup: after.doc.dupRate,
        changed: picked.length,
        total: items.length,
        charsBefore: base.doc.chars,
        charsAfter: after.doc.chars,
      },
    };
  },

  // 免费路线：把提示词拿出来，粘到任意网页版大模型里跑，再把 JSON 贴回来
  'POST /api/prompt': (body) => {
    const text = normalize(body.text || '');
    if (!text) throw new Error('没有文本');
    const level = Number(body.level) || 2;
    const platform = body.platform || 'cnki';
    const base = runAnalyze(text, { platform, mode: body.mode || 'both' });
    const sents = base.sents.filter((s) => !s.skip).map((s) => s.text);
    return {
      system: buildSystemPrompt({ level, platform, options: body.options || {} }),
      user: buildUserPrompt(sents.map((t, i) => ({ i, text: t }))),
      sents,
      expect: `{"items":[{"i":0,"text":""}]}`,
    };
  },

  // LLM 深度改写（SSE 推送）
  'POST /api/rewrite/llm': null, // 走流式专用处理

  'POST /api/export/docx': (body) => {
    const items = (body.items || []).map((it) => ({
      orig: it.orig, out: it.out, level: it.level || 'ok', ai: it.ai ?? 0, repeat: it.repeat ?? 0,
    }));
    const buf = buildDocx({
      title: body.title || '阡理导出稿',
      stats: body.stats || {},
      items,
      note: body.note || '本稿由阡理生成：红色为原稿高危句，绿色为改写句。',
    });
    return { __buffer: buf, __filename: `${(body.title || '阡理导出稿').replace(/[\\/:*?"<>|]/g, '')}.docx`, __mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' };
  },

  'POST /api/export/txt': (body) => {
    if (body.text && !body.items) {
      return { __buffer: Buffer.from(String(body.text), 'utf8'), __filename: '阡理成稿.txt', __mime: 'text/plain; charset=utf-8' };
    }
    const items = body.items || [];
    const lines = [];
    lines.push(body.title || '阡理导出稿');
    lines.push('='.repeat(40));
    if (body.stats) lines.push(`AI 风险均值 ${body.stats.avgAI ?? '-'} · 重复率 ${body.stats.dupRate ?? '-'}% · ${items.length} 句`);
    lines.push('');
    lines.push('【改写稿】');
    lines.push('');
    items.forEach((it) => lines.push((it.out || it.orig) + '\n'));
    lines.push('');
    lines.push('【逐句对照】');
    items.forEach((it, i) => {
      if (!it.out || it.out === it.orig) return;
      lines.push(`${i + 1}. 原：${it.orig}`);
      lines.push(`   改：${it.out}`);
      if (it.steps) lines.push(`   手法：${it.steps}`);
    });
    const text = lines.join('\n');
    return { __buffer: Buffer.from(text, 'utf8'), __filename: `${(body.title || '阡理导出稿').replace(/[\\/:*?"<>|]/g, '')}.txt`, __mime: 'text/plain; charset=utf-8' };
  },

  'GET /api/corpus': () => corpusStats(),
  'POST /api/corpus/add': (body) => {
    const text = String(body.text || '');
    if (countWords(text) < 30) throw new Error('文本太短（至少 30 字）');
    return addDoc(body.name || '未命名文档', text);
  },
  'POST /api/corpus/remove': (body) => removeDoc(String(body.id || '')),

  /* ---------------- 浏览器桥：把论文送进你自己的平台窗口 ---------------- */
  'GET /api/bridge/sites': () => siteList(),
  'POST /api/bridge/probe': () => probeBrowser(),
  'POST /api/bridge/inspect': async (body) => {
    const { page, site, targets, reused } = await connectFor(String(body.site || 'generic'));
    const info = await inspectPage(page);
    return { site: site.id, siteName: site.name, reused: !!reused, targets: (targets || []).slice(0, 12), ...info };
  },
  'POST /api/bridge/fill': async (body) => {
    const { page, site } = await connectFor(String(body.site || 'generic'));
    const r = await fillPaper(page, String(body.text || ''));
    return { site: site.id, siteName: site.name, ...r, submitted: false };
  },
  'POST /api/bridge/read': async (body) => {
    const { page, site } = await connectFor(String(body.site || 'generic'));
    const r = await readPercents(page);
    return { site: site.id, siteName: site.name, ...r, summary: summarizePercents(r.list || []) };
  },
  'POST /api/bridge/submit': async (body) => {
    if (body.confirm !== true) {
      throw new Error('提交会真的消耗你账号里的检测额度，必须在界面上二次确认（confirm:true）。阡理不会替你按下去。');
    }
    const { page, site } = await connectFor(String(body.site || 'generic'));
    const clicked = await clickSubmit(page, site);
    const waitSec = Math.min(600, Math.max(30, Number(body.waitSec) || 240));
    const rep = await waitReport(page, site, { timeoutMs: waitSec * 1000 });
    const summary = summarizePercents(rep.matched);
    return { site: site.id, siteName: site.name, clicked, waitedMs: rep.waitedMs, timeout: !!rep.timeout, summary, raw: (rep.list || []).slice(0, 40) };
  },

  /* ---------------- 平台报告解析 + 本地尺子标定 ---------------- */
  'POST /api/calibrate/report': (body) => {
    const text = String(body.text || '');
    if (text.replace(/\s/g, '').length < 10) throw new Error('报告文本太短');
    const parsed = parseReport(text);
    const local = body.local ? { ai: Number(body.local.ai), dup: Number(body.local.dup) } : null;
    let fitted = null;
    if (local && parsed.platform && (Number.isFinite(local.ai) || Number.isFinite(local.dup))) {
      const cal = addSample({
        platform: parsed.platform,
        localAI: local.ai,
        officialAI: parsed.aigc ?? undefined,
        localDup: local.dup,
        officialDup: parsed.dup ?? undefined,
        note: body.note ? String(body.note) : '',
      });
      fitted = cal.platforms[parsed.platform]?.line || null;
    }
    return { parsed, report: parsed, fitted, local };
  },
  'GET /api/calibrate': () => calibrationSummary(),
  'POST /api/calibrate/add': (body) => addSample({
    platform: String(body.platform || 'cnki'),
    localAI: Number(body.localAI),
    officialAI: Number(body.officialAI),
    localDup: Number(body.localDup),
    officialDup: Number(body.officialDup),
    note: body.note ? String(body.note) : '',
  }),
  'POST /api/calibrate/clear': (body) => clearCalibration(body.platform ? String(body.platform) : null),
  'POST /api/calibrate/preview': (body) => {
    const text = normalize(body.text || '');
    if (!text) throw new Error('没有文本');
    const platform = body.platform || 'cnki';
    const a = runAnalyze(text, { platform, mode: 'both' });
    const cal = applyCalibration(a.doc, platform);
    return { local: { ai: a.doc.aiWeighted ?? a.doc.avgAI, dup: a.doc.dupRate, band: a.doc.band }, estimate: cal };
  },

  'POST /api/selfcheck': (body) => {
    const text = normalize(body.text || '');
    if (!text) throw new Error('没有文本');
    const a = runAnalyze(text, { platform: body.platform || 'cnki', mode: 'both' });
    const longSents = a.sents.filter((s) => s.len > 55).length;
    return {
      doc: a.doc,
      verdict: a.doc.avgAI < 30 && a.doc.dupRate < 12 ? '可提交' : a.doc.avgAI < 50 ? '建议再改一轮' : '风险偏高，需深度改写',
      worst: a.sents.slice().sort((x, y) => y.risk - x.risk).slice(0, 5),
      longSents,
    };
  },
};

/** LLM 流式改写 */
async function handleLLMStream(req, res, body) {
  const sents = Array.isArray(body.sents) ? body.sents.map((s) => String(s.text ?? s)) : [];
  if (!sents.length) { send(res, 400, { error: '没有句子' }); return; }
  const level = Number(body.level) || 2;
  const platform = body.platform || 'cnki';
  const options = body.options || {};

  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache',
    connection: 'keep-alive',
    'x-accel-buffering': 'no',
  });
  const push = (obj) => res.write(`data: ${JSON.stringify(obj)}\n\n`);

  const system = buildSystemPrompt({ level, platform, options });
  const BATCH = 6;
  const total = Math.ceil(sents.length / BATCH);
  let done = 0;
  let failed = 0;
  push({ type: 'start', total, batches: total });

  for (let b = 0; b < total; b++) {
    const slice = sents.slice(b * BATCH, (b + 1) * BATCH);
    const startIdx = b * BATCH;
    const r = await chat(
      [{ role: 'system', content: system }, { role: 'user', content: buildUserPrompt(slice) }],
      { json: true, temperature: 0.9, maxTokens: 2048, timeoutMs: 180000 }
    );
    if (!r.ok) {
      failed++;
      push({ type: 'batch_error', batch: b, error: r.error, code: r.code });
      continue;
    }
    const items = parseItems(r.text, slice.length);
    const mapped = items.map((x) => ({
      i: startIdx + (x.i >= 0 && x.i < slice.length ? x.i : 0),
      text: x.text,
    })).filter((x) => x.text);
    done += mapped.length;
    push({ type: 'batch', batch: b, total, items: mapped, ms: r.ms });
    await new Promise((r2) => setTimeout(r2, 120));
  }
  push({ type: 'done', done, failed, total });
  res.end();
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const pathname = decodeURIComponent(url.pathname);

  if (req.method === 'OPTIONS') {
    res.writeHead(204, { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET,POST,OPTIONS' });
    res.end();
    return;
  }

  // 静态
  if (req.method === 'GET') {
    if (pathname === '/' || pathname === '/index.html') return sendFile(res, path.join(WEB, 'index.html'));
    if (pathname.startsWith('/web/')) return sendFile(res, path.join(WEB, pathname.slice(5)));
    // index.html 里用 ./app.js 相对引用，这里兜一层根级静态资源
    if (/^\/(?:app\.js|style\.css|favicon\.svg)$/.test(pathname)) return sendFile(res, path.join(WEB, pathname.slice(1)));
    if (pathname === '/manifest.webmanifest') return sendFile(res, path.join(WEB, 'manifest.webmanifest'));
    if (pathname === '/sw.js') return sendFile(res, path.join(WEB, 'sw.js'));
    if (pathname === '/apple-touch-icon.png') return sendFile(res, path.join(WEB, 'apple-touch-icon.png'));
    if (pathname === '/favicon.ico') { const cands = [path.join(WEB, 'favicon.ico'), path.join(ROOT, 'favicon.ico'), path.join(ROOT, 'desktop', 'qianli.ico')]; for (const c of cands) { if (fs.existsSync(c)) return sendFile(res, c); } return send(res, 204, ''); }
  }

  const key = `${req.method} ${pathname}`;
  if (pathname === '/api/rewrite/llm' && req.method === 'POST') {
    try {
      const body = await readBody(req);
      await handleLLMStream(req, res, body);
    } catch (e) {
      if (!res.headersSent) send(res, 400, { error: String(e.message || e) });
      else res.end();
    }
    return;
  }

  const handler = routes[key];
  if (!handler) return send(res, 404, { error: `未知接口 ${key}` });

  try {
    const body = req.method === 'POST' ? await readBody(req) : {};
    const out = await handler(body);
    if (out && out.__buffer) {
      res.writeHead(200, {
        'content-type': out.__mime || 'application/octet-stream',
        'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(out.__filename)}`,
        'cache-control': 'no-store',
      });
      res.end(out.__buffer);
      return;
    }
    send(res, 200, out);
  } catch (e) {
    send(res, 400, { error: String(e.message || e) });
  }
});

server.listen(PORT, HOST, () => {
  const line = `\n  阡理 Qianli 已就绪  →  http://${HOST}:${PORT}\n  提示：按 Ctrl+C 停止\n`;
  process.stdout.write(line);
});

// ── 手机端：同一进程再听一个口，绑 0.0.0.0，给 iPhone 在同一 Wi-Fi 下用 ──
const MOBILE_PORT = Number(process.env.QIANLI_MOBILE_PORT || 7790);
const MOBILE_HOST = process.env.QIANLI_MOBILE_HOST || '0.0.0.0';
let mobileServer = null;
if (process.env.QIANLI_MOBILE !== 'off') {
  try {
    mobileServer = http.createServer(server.listeners('request')[0]);
    mobileServer.listen(MOBILE_PORT, MOBILE_HOST, () => {
      const nets = os.networkInterfaces();
      const ips = [];
      for (const k of Object.keys(nets)) {
        for (const n of nets[k] || []) {
          if (n.family === 'IPv4' && !n.internal) ips.push(n.address);
        }
      }
      const shown = ips.length ? ips.map((ip) => `http://${ip}:${MOBILE_PORT}`).join('  ') : `http://<本机IP>:${MOBILE_PORT}`;
      process.stdout.write(`  手机端已开  →  ${shown}\n  手机和电脑连同一个 Wi-Fi，用 Safari 打开上面地址，点分享 → 添加到主屏幕\n`);
    });
    mobileServer.on('error', (e) => {
      process.stdout.write(`  手机端口 ${MOBILE_PORT} 没起来：${e.code || e.message}（桌面端不受影响）\n`);
    });
  } catch (e) {
    process.stdout.write(`  手机端启动失败：${e.message}\n`);
  }
}

process.on('SIGINT', () => {
  try { mobileServer && mobileServer.close(); } catch {}
  server.close(() => process.exit(0));
});
