/**
 * 阡理 · 平台报告解析与本地尺子标定
 * ------------------------------------------------------------------
 * 为什么需要它：
 *   阡理的 AI 特征值 / 重复率都是本地启发式，和任何平台的官方数字必然有偏差。
 *   偏差通常是「线性」的：本地偏低的平台（比如万方 AIGC 权重低），可以用一次真实的
 *   官方报告把这条映射直线拟合出来，之后本地分就能换算成"在某平台大概是多少分"。
 *
 * 用法：
 *   1. 去平台跑一份报告（截图 / 复制文本 / 另存网页都行）
 *   2. 把报告里的关键数字与段落文字贴进阡理
 *   3. 阡理解析出 平台 / 官方 AI 率 / 官方复制比 / 疑似段落
 *   4. 拿同一篇原文的本地分做配对，拟合 a、b（官方 ≈ a × 本地 + b）
 *
 * 诚实声明：这是"用你的真实报告校正估算"，不是"接入平台算法"。
 *   样本越多越准，但永远不可能等于官方分——平台换模型，这条线就旧了。
 */

import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.join(import.meta.dirname, '..');
const DATA = path.join(ROOT, 'data');
const FILE = path.join(DATA, 'calibration.json');

/** 平台识别：按报告里出现的品牌词判断是谁家报告 */
const PLATFORM_HINTS = [
  ['cnki', /中国知网|CNKI|学术不端文献检测系统|知网/],
  ['vip', /维普|VIP|维普资讯/],
  ['wanfang', /万方|Wanfang/],
  ['gezi', /格子达/],
  ['paperpass', /PaperPass|paperpass/i],
  ['zhuque', /朱雀|腾讯朱雀/],
  ['daya', /大雅/],
  ['bigan', /笔杆/],
  ['huachen', /华辰/],
];

/** 数字抓取：同一个指标可能出现多次（总比 / 去除引用 / 去除本人），全部返回 */
function grabAll(flat, re) {
  const out = [];
  let m;
  const r = new RegExp(re.source, re.flags.includes('g') ? re.flags : re.flags + 'g');
  while ((m = r.exec(flat))) {
    const v = Number(m[1]);
    if (Number.isFinite(v) && v >= 0 && v <= 100) out.push({ v, ctx: flat.slice(Math.max(0, m.index - 24), m.index + 40) });
  }
  return out;
}

/** 去掉 HTML 标签，保留换行与文字（另存网页后直接粘也行） */
export function stripHtml(s) {
  return String(s || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|tr|li|h\d)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/[ \t]+/g, ' ');
}

/**
 * 解析一份平台报告。
 * @param {string} raw 报告文本（纯文本或 HTML 都可以）
 * @returns {{
 *   platform: string|null, platformName: string|null,
 *   aigc: number|null, dup: number|null, dupExcludeQuoted: number|null,
 *   fields: Array<{key:string,value:number,ctx:string}>,
 *   suspects: Array<{kind:'ai'|'dup', text:string, label:string}>,
 *   chars: number
 * }}
 */
export function parseReport(raw) {
  const plain = stripHtml(raw);
  const flat = plain.replace(/\s+/g, ' ');

  let platform = null;
  for (const [id, re] of PLATFORM_HINTS) if (re.test(flat)) { platform = id; break; }

  // AIGC 类
  const aiHits = grabAll(flat, /(?:疑似\s*AI|AIGC|AI\s*疑似|人工智能生成|AI\s*生成|AI\s*特征|AIGC\s*疑似|智能生成)[^0-9%]{0,18}([\d.]+)\s*%/i);
  // 复制比 / 相似度类
  const dupAll = grabAll(flat, /(?:总文字复制比|总相似比|去除引用文献复制比|去除本人已发表文献复制比|文字复制比|相似度|重复率|重合比)[^0-9%]{0,18}([\d.]+)\s*%/i);
  const dupQuoted = grabAll(flat, /去除引用(?:文献)?(?:复制比|相似度|重复率)?[^0-9%]{0,18}([\d.]+)\s*%/i);
  const dupSelf = grabAll(flat, /去除本人[^0-9%]{0,18}([\d.]+)\s*%/i);

  const fields = [
    ...aiHits.map((h) => ({ key: 'aigc', value: h.v, ctx: h.ctx })),
    ...dupAll.map((h) => ({ key: 'dup', value: h.v, ctx: h.ctx })),
    ...dupQuoted.map((h) => ({ key: 'dupExcludeQuoted', value: h.v, ctx: h.ctx })),
    ...dupSelf.map((h) => ({ key: 'dupExcludeSelf', value: h.v, ctx: h.ctx })),
  ];

  // 疑似段落：报告里通常会以"疑似/标记/高亮"引出一段原文
  const suspects = [];
  const sentSplit = plain.split(/(?<=[。！？；])/);
  for (const s of sentSplit) {
    const t = s.trim();
    if (t.length < 12) continue;
    if (/疑似\s*AI|AI\s*疑似|AIGC|疑似段落|高重复|重复片段|相似片段/i.test(t)) {
      suspects.push({ kind: /疑似\s*AI|AIGC|AI\s*疑似/i.test(t) ? 'ai' : 'dup', text: t.slice(0, 300), label: t.slice(0, 24) });
    }
  }

  return {
    platform,
    platformName: platform || null,
    aigc: aiHits.length ? Math.max(...aiHits.map((h) => h.v)) : null,
    dup: dupAll.length ? Math.max(...dupAll.map((h) => h.v)) : null,
    dupExcludeQuoted: dupQuoted.length ? Math.max(...dupQuoted.map((h) => h.v)) : null,
    dupExcludeSelf: dupSelf.length ? Math.max(...dupSelf.map((h) => h.v)) : null,
    fields,
    suspects: suspects.slice(0, 60),
    chars: plain.replace(/\s/g, '').length,
  };
}

/* ------------------------------------------------------------------ */
/* 标定：用真实报告把本地分映射到平台分                                */
/* ------------------------------------------------------------------ */

function clamp(v, lo, hi) { return Math.min(hi, Math.max(lo, v)); }

/**
 * 一元线性回归 y ≈ a·x + b
 * @param {Array<{local:number, official:number}>} pairs
 */
export function fitLine(pairs) {
  const clean = (pairs || []).filter((p) => Number.isFinite(p.local) && Number.isFinite(p.official) && p.local >= 0.5);
  const n = clean.length;
  if (n === 1) {
    const p = clean[0];
    const a = p.local === 0 ? 0 : p.official / p.local;
    return {
      a: Math.round(a * 10000) / 10000,
      b: 0,
      n,
      r2: 1,
      note: '只有一条样本，按过原点比例估算（再补一条样本可拟合出截距）',
    };
  }
  if (n < 1) return null;
  const mx = clean.reduce((s, p) => s + p.local, 0) / n;
  const my = clean.reduce((s, p) => s + p.official, 0) / n;
  let sxy = 0;
  let sxx = 0;
  let syy = 0;
  for (const p of clean) {
    const dx = p.local - mx;
    const dy = p.official - my;
    sxy += dx * dy;
    sxx += dx * dx;
    syy += dy * dy;
  }
  if (sxx === 0) return { a: 0, b: my, n, r2: 0, note: '本地分全部相同，无法拟合斜率，退化为取均值' };
  const a = sxy / sxx;
  const b = my - a * mx;
  const r2 = syy === 0 ? 0 : (sxy * sxy) / (sxx * syy);
  return { a: Math.round(a * 10000) / 10000, b: Math.round(b * 10000) / 10000, n, r2: Math.round(r2 * 1000) / 1000 };
}

/** 读盘：{ platforms: { cnki: {ai:{a,b,n,r2}, dup:{...}} }, updatedAt } */
export function loadCalibration() {
  try {
    return JSON.parse(fs.readFileSync(FILE, 'utf8'));
  } catch {
    return { platforms: {}, updatedAt: null };
  }
}

function saveCalibration(obj) {
  fs.mkdirSync(DATA, { recursive: true });
  fs.writeFileSync(FILE, JSON.stringify(obj, null, 2), 'utf8');
  return obj;
}

/**
 * 记录一次配对样本并重新拟合该平台的映射。
 * @param {{platform:string, localAI?:number, officialAI?:number, localDup?:number, officialDup?:number, note?:string}} sample
 */
export function addSample(sample) {
  const cal = loadCalibration();
  const pid = String(sample.platform || 'unknown');
  cal.platforms[pid] = cal.platforms[pid] || { ai: [], dup: [], line: {} };
  const bag = cal.platforms[pid];

  if (Number.isFinite(sample.localAI) && Number.isFinite(sample.officialAI)) {
    bag.ai.push({ local: sample.localAI, official: sample.officialAI, at: Date.now(), note: sample.note || '' });
  }
  if (Number.isFinite(sample.localDup) && Number.isFinite(sample.officialDup)) {
    bag.dup.push({ local: sample.localDup, official: sample.officialDup, at: Date.now(), note: sample.note || '' });
  }
  // 只留最近 40 组，避免文件越滚越大
  bag.ai = bag.ai.slice(-40);
  bag.dup = bag.dup.slice(-40);
  bag.line = { ai: fitLine(bag.ai), dup: fitLine(bag.dup) };
  cal.updatedAt = Date.now();
  return saveCalibration(cal);
}

/** 清掉某平台（或不传则全部）的标定样本 */
export function clearCalibration(platform) {
  const cal = loadCalibration();
  if (platform && cal.platforms[platform]) delete cal.platforms[platform];
  else cal.platforms = {};
  cal.updatedAt = Date.now();
  return saveCalibration(cal);
}

/**
 * 把本地分析结果换算成"按你的真实报告校正后的估算值"。
 * 没有样本时原样返回，并标注 calibrated:false。
 */
export function applyCalibration(doc, platform) {
  const cal = loadCalibration();
  const bag = cal.platforms?.[platform];
  const out = {
    aiEstimate: doc?.aiWeighted ?? doc?.avgAI ?? null,
    dupEstimate: doc?.dupRate ?? null,
    calibrated: false,
    basis: null,
  };
  if (!bag) return out;

  const aiLine = bag.line?.ai;
  if (aiLine && Number.isFinite(out.aiEstimate)) {
    out.aiEstimate = Math.round(clamp(aiLine.a * out.aiEstimate + aiLine.b, 0, 100) * 10) / 10;
    out.calibrated = true;
    out.basis = { ai: { ...aiLine, samples: bag.ai.length } };
  }
  const dupLine = bag.line?.dup;
  if (dupLine && Number.isFinite(out.dupEstimate)) {
    out.dupEstimate = Math.round(clamp(dupLine.a * out.dupEstimate + dupLine.b, 0, 100) * 10) / 10;
    out.calibrated = true;
    out.basis = { ...(out.basis || {}), dup: { ...dupLine, samples: bag.dup.length } };
  }
  return out;
}

/** 给界面看的总览 */
export function calibrationSummary() {
  const cal = loadCalibration();
  const rows = Object.entries(cal.platforms || {}).map(([id, bag]) => ({
    platform: id,
    aiSamples: bag.ai?.length || 0,
    dupSamples: bag.dup?.length || 0,
    aiLine: bag.line?.ai || null,
    dupLine: bag.line?.dup || null,
  }));
  return { updatedAt: cal.updatedAt, rows };
}
