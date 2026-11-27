/**
 * 阡理 · 风险评分引擎 v2（本地启发式，可解释）
 * ------------------------------------------------------------------
 * 相比 v1 的关键改动：**引入段级/篇级特征**。
 *   AIGC 检测最有效的信号不是单个词，而是"同构"：
 *   段内三句同构（首先…其次…最后…）、句长整齐、每句都以连接词开头、
 *   通篇没有一个具体数字。v1 只看单句，所以把典型的 AI 腔段落判成 24 分。
 *
 * 三类分：
 *   ai      —— AIGC 疑似度（0-100）
 *   repeat  —— 查重重合度（0-100）：连续 13 字命中本地语料/模板
 *   risk    —— 综合风险（按模式与平台系数加权）
 * 每分都带 hits（命中项 + 权重 + 类目），前端据此标红、给出改法。
 * 声明：本评分为启发式估计，供自查与迭代使用，不等同任何平台官方结果。
 */

import {
  CLICHE_DELETE, TEMPLATE_FIX, PARALLEL_PATTERNS, ENUM_RE, AI_WORDS, VAGUE,
  VERBIFY_FRAME, REPEAT_TEMPLATES, ENUM_CHAIN, CONNECT_HEADS, HUMAN_MARKS,
} from './lexicon.mjs';
import { splitTail, sentLen, ngrams, fnv1a } from './text.mjs';

const CLICHE_RE = CLICHE_DELETE.map((src) => new RegExp(src, 'g'));
const AI_WORD_RE = AI_WORDS.map(([w, wt]) => ({ re: new RegExp(w, 'g'), w, wt }));
const ENUM_CHAIN_RE = new RegExp(`^(?:${ENUM_CHAIN.join('|')})`);

const JINJU_RE = /(?:是|成为|构成|具有).{0,18}的(?:重要|关键|核心|根本|必然|坚实|有力|深远|重大)(?:保障|前提|基础|支撑|要求|环节|路径|动力|意义|价值|作用)/;
const NOMINAL_RE = /[\u4e00-\u9fff]{2}(?:性|化|度|感|力)(?=[，。、；：]|的|和|与|及|在|上|中)/g;
const PRONOUN_ABSTRACT = /(?:该|其|此|本|上述|有关|相关)[\u4e00-\u9fff]{2,6}/g;
/** 句子形态：逗号/分号切出的分句数 */
function shapeOf(s) {
  const cuts = (s.match(/[，,；;]/g) || []).length;
  const L = sentLen(s);
  return `${cuts}-${L > 45 ? 'L' : L > 28 ? 'M' : 'S'}`;
}

const clamp = (n, lo = 0, hi = 100) => Math.max(lo, Math.min(hi, n));

/**
 * 句子级 AI 打分（含段级上下文）
 * @param {string} sent
 * @param {{cv?:number, enumChain?:number, shapeRepeat?:number, isLast?:boolean, isDocLast?:boolean,
 *          paraHasConcrete?:boolean, abstractRate?:number}} ctx
 */
export function scoreAI(sent, ctx = {}) {
  const hits = [];
  const s = sent;
  const L = sentLen(s);
  let score = 12; // 基线

  // 1) 套话（LLM 最爱的那批）
  let cliche = 0;
  for (const re of CLICHE_RE) {
    const m = s.match(re);
    if (m) {
      cliche += m.length;
      hits.push({ k: '套话', label: m[0].slice(0, 10), w: 9, kind: 'cliche' });
    }
  }
  if (cliche) score += Math.min(28, cliche * 9);

  // 2) AI 高区词
  let aiw = 0;
  for (const { re, w, wt } of AI_WORD_RE) {
    const m = s.match(re);
    if (m) {
      aiw += m.length * wt;
      const w2 = +(m.length * wt * 2.2).toFixed(1);
      hits.push({ k: 'AI词', label: w, w: w2, kind: 'aiword' });
    }
  }
  if (aiw) score += Math.min(26, aiw * 2.2);

  // 3) 单句内工整对举
  let par = 0;
  for (const re of PARALLEL_PATTERNS) {
    if (re.test(s)) {
      par++;
      hits.push({ k: '对举', label: '工整并列', w: 9, kind: 'parallel' });
    }
  }
  const em = s.match(ENUM_RE);
  if (em) {
    par++;
    hits.push({ k: '顿号三连', label: String(em[0] || '').slice(0, 12), w: 7, kind: 'parallel' });
  }
  if (par) score += Math.min(20, par * 9);

  // 4) 段内枚举链（首先/其次/最后、其一/其二、①②③）——AIGC 最强信号之一
  if (ENUM_CHAIN_RE.test(s)) {
    const n = ctx.enumChain || 1;
    const w = n >= 3 ? 16 : 11;
    score += w;
    hits.push({ k: '枚举链', label: `段内${n}连枚举`, w, kind: 'enumchain' });
  }

  // 5) 名词化框架（进行了/开展了/加以）
  let nom = 0;
  const vf = new RegExp(VERBIFY_FRAME.source, 'g');
  let m;
  while ((m = vf.exec(s))) {
    nom++;
    hits.push({ k: '名词化', label: m[0].slice(0, 10), w: 5, kind: 'nominal' });
  }
  if (nom) score += Math.min(12, nom * 5);

  // 6) -性/-化/-度 抽象名词密度
  const abs = (s.match(NOMINAL_RE) || []).length;
  if (abs >= 2) {
    const w = Math.min(9, abs * 1.8);
    score += w;
    hits.push({ k: '抽象名词', label: `${abs}处`, w: +w.toFixed(1), kind: 'abstract' });
  }

  // 7) 空泛修饰
  let vg = 0;
  for (const v of VAGUE) {
    if (s.includes(v)) {
      vg++;
      hits.push({ k: '空泛修饰', label: v, w: 2.2, kind: 'vague' });
    }
  }
  if (vg) score += Math.min(10, vg * 2.2);

  // 8) 句首机械过渡
  if (CONNECT_HEADS.some((h) => s.startsWith(h))) {
    score += 6;
    hits.push({ k: '机械过渡', label: s.slice(0, 4), w: 6, kind: 'connect' });
  }

  // 9) 节奏：段内句长过于整齐 = 机器痕迹
  const cv = ctx.cv;
  if (typeof cv === 'number' && L >= 16 && L <= 52) {
    if (cv < 0.2) {
      score += 12;
      hits.push({ k: '节奏整齐', label: `段内CV ${cv}`, w: 12, kind: 'rhythm' });
    } else if (cv < 0.26) {
      score += 6;
      hits.push({ k: '节奏偏匀', label: `段内CV ${cv}`, w: 6, kind: 'rhythm' });
    }
  }
  if (L > 58) {
    score += 5;
    hits.push({ k: '超长句', label: `${L}字`, w: 5, kind: 'rhythm' });
  }

  // 10) 同构句型（段内多句形态一致）
  const sr = ctx.shapeRepeat || 0;
  if (sr >= 1) {
    const w = Math.min(12, sr * 9);
    score += w;
    hits.push({ k: '同构句', label: `段内${sr + 1}句同形态`, w, kind: 'shape' });
  }

  // 11) 具体信息（有实据明显更像人写）
  const hasNum = /\d/.test(s);
  const hasProper = /[A-Z]{2,}|《[^》]+》/.test(s);
  const hasCite = /\[\d|（\s*\d{4}\s*）|\(\s*[A-Za-z]+,\s*\d{4}\)/.test(s);
  if (hasNum || hasProper || hasCite) {
    score -= 9;
    hits.push({ k: '有实据', label: hasNum ? '含数字' : hasProper ? '含专名/文献' : '含年份引注', w: -9, kind: 'human' });
  } else if (L >= 16) {
    score += 8;
    hits.push({ k: '无实据', label: '无数字/专名/引注', w: 8, kind: 'empty' });
  }

  // 12) 指代堆叠（上述/该/其 + 抽象名词）
  const pr = (s.match(PRONOUN_ABSTRACT) || []).length;
  if (pr >= 2) {
    const w = Math.min(6, pr * 2);
    score += w;
    hits.push({ k: '指代堆叠', label: `${pr}处`, w, kind: 'abstract' });
  }

  // 13) 判断式结尾
  if (JINJU_RE.test(s)) {
    const w = ctx.isDocLast ? 12 : ctx.isLast ? 10 : 7;
    score += w;
    hits.push({ k: '判断式结论', label: '…具有重要意义', w, kind: 'jinju' });
  }

  // 14) 人味特征（扣分）
  for (const [re, label, w] of HUMAN_MARKS) {
    if (re.test(s)) {
      score -= w;
      hits.push({ k: '人写痕迹', label, w: -w, kind: 'human' });
    }
  }
  if (L > 0 && L <= 9) {
    score -= 8;
    hits.push({ k: '人写痕迹', label: '极短句', w: -8, kind: 'human' });
  }

  return { ai: Math.round(clamp(score)), hits };
}

/** 模板/固定套话的重复命中 */
function templateHits(sent) {
  const hits = [];
  for (const t of REPEAT_TEMPLATES) {
    if (sent.includes(t)) hits.push({ k: '模板句', label: t.slice(0, 12), w: 60, kind: 'template' });
  }
  for (const { re, hint } of TEMPLATE_FIX) {
    if (re.test(sent)) hits.push({ k: '空转句式', label: hint, w: 30, kind: 'template' });
  }
  return hits;
}

/**
 * 句子级查重（连续 13 字）
 */
export function scoreRepeat(sent, corpusGrams, gramSrc) {
  const hits = [];
  const gs = ngrams(sent, 13).map(fnv1a);
  if (!gs.length) return { repeat: 0, hits, dupChars: 0 };

  let dupChars = 0;
  let run = 0;
  const srcs = new Set();
  for (const g of gs) {
    if (corpusGrams && corpusGrams.has(g)) {
      run++;
      if (gramSrc && gramSrc.has(g)) srcs.add(gramSrc.get(g));
    } else if (run > 0) {
      dupChars += 13 + (run - 1);
      run = 0;
    }
  }
  if (run > 0) dupChars += 13 + (run - 1);

  const L = sentLen(sent);
  let repeat = L > 0 ? Math.round(clamp((dupChars / Math.max(L, 13)) * 100)) : 0;
  if (dupChars > 0) {
    hits.push({ k: '连续重合', label: `${dupChars}字`, w: repeat, kind: 'dup', src: [...srcs].slice(0, 3) });
  }
  // 模板句命中（"随着…的快速发展""首先/其次/最后"这类）不算查重——
  // 它属于"机器腔"，归到 AI 特征那边；这里只留一条 kind:'tmpl' 的诊断线索。
  for (const h of templateHits(sent)) {
    hits.push({ ...h, kind: 'tmpl', label: `[模板]${h.label ?? ''}`.trim() });
  }
  return { repeat: Math.round(clamp(repeat)), hits, dupChars };
}

/** 等级：用于上色 */
export function levelOf(score) {
  if (score >= 70) return 'crit';
  if (score >= 50) return 'high';
  if (score >= 30) return 'mid';
  return 'ok';
}

/**
 * 整篇分析
 * @param {{paras:string[], sents:Array}} struct
 * @param {{corpusGrams?:Set<number>, gramSrc?:Map<number,string>, platform?:object, mode?:'both'|'ai'|'dup'}} opt
 */
export function analyzeDoc(struct, opt = {}) {
  const { paras, sents } = struct;
  const platform = opt.platform || {};
  const mode = opt.mode || 'both';

  // 段落分组
  const byPara = new Map();
  sents.forEach((s) => {
    if (!byPara.has(s.para)) byPara.set(s.para, []);
    byPara.get(s.para).push(s);
  });

  // 段级特征预计算
  const paraFeat = new Map();
  for (const [pid, list] of byPara) {
    const lens = list.map((x) => sentLen(x.text));
    const mean = lens.reduce((a, b) => a + b, 0) / (lens.length || 1);
    const sd = Math.sqrt(lens.reduce((a, b) => a + (b - mean) ** 2, 0) / (lens.length || 1));
    const cv = mean > 0 ? +(sd / mean).toFixed(3) : 0.5;
    const enumChain = list.filter((x) => ENUM_CHAIN_RE.test(x.text)).length;
    const shapes = list.map((x) => shapeOf(x.text));
    const shapeCount = new Map();
    shapes.forEach((sh) => shapeCount.set(sh, (shapeCount.get(sh) || 0) + 1));
    paraFeat.set(pid, { cv, enumChain, shapes, shapeCount });
  }

  const out = sents.map((s, gi) => {
    const list = byPara.get(s.para) || [];
    const f = paraFeat.get(s.para);
    const isLast = s.sentInPara === list.length - 1;
    const shapeRepeat = (f.shapeCount.get(f.shapes[list.indexOf(s)]) || 1) - 1;
    const aiRes = scoreAI(s.text, {
      cv: f.cv,
      enumChain: f.enumChain,
      shapeRepeat,
      isLast,
      isDocLast: gi === sents.length - 1,
    });
    const rpRes = scoreRepeat(s.text, opt.corpusGrams, opt.gramSrc);
    return {
      ...s,
      len: sentLen(s.text),
      ai: aiRes.ai,
      repeat: rpRes.repeat,
      hits: [...aiRes.hits, ...rpRes.hits],
      dupChars: rpRes.dupChars,
    };
  });

  // ── 段级传播：整段同质 / 整段零实据 ──────────────────────────
  // 这是 v1 最致命的缺口：单句都"还行"，但整段每句都一个味道，恰恰是最强的机器痕迹。
  const paraIdx = new Map();
  out.forEach((s, i) => {
    if (!paraIdx.has(s.para)) paraIdx.set(s.para, []);
    paraIdx.get(s.para).push(i);
  });
  for (const [, ids] of paraIdx) {
    if (ids.length < 2) continue;
    const density = ids.reduce((a, i) => a + out[i].hits.filter((h) => h.kind !== 'human').length, 0) / ids.length;
    const anyConcrete = ids.some((i) => out[i].hits.some((h) => h.kind === 'human' && h.label.startsWith('含')));
    if (density >= 1.8) {
      ids.forEach((i) => {
        out[i].ai = Math.round(clamp(out[i].ai + 8));
        out[i].hits.push({ k: '整段同质', label: '段内每句都带 AI 特征', w: 8, kind: 'para' });
      });
    }
    if (!anyConcrete && ids.length >= 3) {
      ids.forEach((i) => {
        out[i].ai = Math.round(clamp(out[i].ai + 6));
        out[i].hits.push({ k: '整段零实据', label: '全段无数字/专名/引注', w: 6, kind: 'para' });
      });
    }
  }

  // 综合风险
  const aiW = platform.aiWeight ?? 1;
  const dupW = platform.dupWeight ?? 1;
  out.forEach((s) => {
    let r;
    if (mode === 'ai') r = s.ai;
    else if (mode === 'dup') r = s.repeat;
    else {
      const a = s.ai * aiW;
      const d = s.repeat * dupW;
      r = Math.round(clamp(Math.max(a, d) * 0.55 + (a + d) * 0.225));
    }
    s.risk = r;
    s.level = levelOf(r);
  });

  // 文档级
  const totalChars = out.reduce((a, b) => a + b.len, 0) || 1;
  const dupChars = out.reduce((a, b) => a + b.dupChars, 0);
  const avgAI = out.length ? out.reduce((a, b) => a + b.ai, 0) / out.length : 0;
  const riskSents = out.filter((s) => s.risk >= 50);
  const doc = {
    chars: totalChars,
    sents: out.length,
    paras: paras.length,
    avgAI: +avgAI.toFixed(1),
    dupRate: +((dupChars / totalChars) * 100).toFixed(2),
    riskCount: riskSents.length,
    riskRatio: +((riskSents.length / (out.length || 1)) * 100).toFixed(1),
    critCount: out.filter((s) => s.level === 'crit').length,
    band: avgAI >= 60 ? '高' : avgAI >= 40 ? '中高' : avgAI >= 25 ? '中' : '低',
  };
  return { sents: out, doc };
}

/** 换一版建议（按命中项给具体改法，不泛泛） */
export function advise(sent) {
  const tips = [];
  const kinds = new Set((sent.hits || []).map((h) => h.kind));
  const labels = (sent.hits || []).map((h) => h.label).join('、');
  if (kinds.has('cliche')) tips.push(`删掉套话（${sent.hits.filter((h) => h.kind === 'cliche').map((h) => h.label).join('、')}），直接上事实`);
  if (kinds.has('enumchain')) tips.push('打散"首先/其次/最后"的骨架：改成因果或让步关系，或将三句并成一句复句');
  if (kinds.has('aiword')) tips.push('把"具有重要意义/不容忽视"这类空判断换成具体机制或后果');
  if (kinds.has('rhythm')) tips.push('句长过于整齐：在中间插一个 10 字以内的短句，或把一句拆成两句');
  if (kinds.has('shape')) tips.push('与相邻句同构：换开头方式（状态、时间、条件、让步）');
  if (kinds.has('empty')) tips.push('这句没有任何数字、专名或引注：补一个可核验的事实（数据、政策名、样本量）');
  if (kinds.has('abstract')) tips.push('抽象名词太密：把"-性/-化/-度"改写成动作（"进行了评估"→"逐条打分"）');
  if (kinds.has('parallel')) tips.push('去掉工整对举，改成主次分明的表述');
  if (kinds.has('jinju')) tips.push('结论句写太满：换成一句限定条件下的判断');
  if (kinds.has('dup')) tips.push('与库内文献连续重合：整块语序重排，别只换同义词');
  if (kinds.has('template')) tips.push('这是模板句式，必须换结构而不是换词');
  if (!tips.length) tips.push('风险低，保留原样即可');
  if (labels) tips.push(`依据：${labels}`);
  return tips;
}
