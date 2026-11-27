/**
 * 阡理 · 文本基础层
 * 分段 / 分句 / 归一化 / n-gram / 统计
 * 纯函数，零依赖。所有中文处理都在这里收口，别处不要再自己切句。
 */

export const SENT_END = '。！？；!?;';
const CLOSERS = '”’）)』」】》’"';

/** 归一化：统一换行、压缩空白、全角英文数字转半角（不动中文标点） */
export function normalize(input) {
  let s = String(input ?? '').replace(/\r\n?/g, '\n');
  s = s.replace(/[\u00a0\u3000]/g, ' ');
  // 全角英文/数字 → 半角（保护中文标点不动）
  s = s.replace(/[\uff01-\uff5e]/g, (ch) => {
    const c = ch.charCodeAt(0) - 0xfee0;
    // ！？；：（）等中文标点保持全角，只转字母数字和 @#$%&*+-/<>=? 类
    const ch2 = String.fromCharCode(c);
    if (/[A-Za-z0-9@#$%&*+\-/<>=^_`{|}~]/.test(ch2)) return ch2;
    return ch;
  });
  s = s.replace(/[ \t]{2,}/g, ' ');
  s = s.replace(/\n{3,}/g, '\n\n');
  return s.trim();
}

/** 段落切分：保留空行信息，丢掉纯空白段 */
export function splitParas(text) {
  return normalize(text)
    .split('\n')
    .map((p) => p.trim())
    .filter((p) => p.length > 0);
}

/**
 * 句子切分：按中文句末标点切，句末标点收进本句；
 * 连续句末标点（？！、……）与右引号/右括号归入同一句。
 */
export function splitSentences(para) {
  const out = [];
  let buf = '';
  const chars = [...String(para)];
  for (let i = 0; i < chars.length; i++) {
    const c = chars[i];
    buf += c;
    if (SENT_END.includes(c)) {
      while (i + 1 < chars.length && SENT_END.includes(chars[i + 1])) buf += chars[++i];
      while (i + 1 < chars.length && CLOSERS.includes(chars[i + 1])) buf += chars[++i];
      const t = buf.trim();
      if (t) out.push(t);
      buf = '';
    }
  }
  const tail = buf.trim();
  if (tail) out.push(tail);
  return out;
}

/** 整篇 → 句列表（带 location） */
export function analyzeStructure(text) {
  const paras = splitParas(text);
  const sents = [];
  paras.forEach((p, pi) => {
    splitSentences(p).forEach((s, si) => {
      sents.push({ idx: sents.length, para: pi, sentInPara: si, text: s });
    });
  });
  return { paras, sents };
}

const HAN = /[\u4e00-\u9fff]/;
export const isHan = (ch) => HAN.test(ch);

/** 只保留汉字与字母数字，用于 n-gram */
function skeleton(s) {
  return [...String(s)].filter((c) => HAN.test(c) || /[A-Za-z0-9]/.test(c)).join('');
}

/**
 * 连续 n 字 gram（默认 n=13，近似知网"连续 13 字"判定）。
 * 汉字与字母数字都算字符，标点、空格被剔除 —— 与主流查重引擎的可疑区间近似。
 */
export function ngrams(text, n = 13) {
  const sk = skeleton(text);
  const out = [];
  if (sk.length < n) return out;
  for (let i = 0; i + n <= sk.length; i++) out.push(sk.slice(i, i + n));
  return out;
}

/** 句子级 gram 集合（更快） */
export function gramSet(text, n = 13) {
  return new Set(ngrams(text, n));
}

/** 中文"字数"统计：汉字数 + 英文单词数 */
export function countWords(text) {
  const s = String(text ?? '');
  const han = (s.match(/[\u4e00-\u9fff]/g) || []).length;
  const en = (s.match(/[A-Za-z]+/g) || []).length;
  const num = (s.match(/\d+(?:\.\d+)?/g) || []).length;
  return han + en + num;
}

/** 展示用字数：汉字算 1，连续英文/数字算 1 词 */
export function wordCountLoose(text) {
  return countWords(text);
}

/** 句长（以"字"计，去掉标点） */
export function sentLen(s) {
  return countWords(s.replace(/[。！？；，、：""''（）()《》【】…—·]/g, ''));
}

/** 基础统计 */
export function textStats(text) {
  const { paras, sents } = analyzeStructure(text);
  const lens = sents.map((s) => sentLen(s.text));
  const n = lens.length || 1;
  const mean = lens.reduce((a, b) => a + b, 0) / n;
  const varr = lens.reduce((a, b) => a + (b - mean) ** 2, 0) / n;
  const sd = Math.sqrt(varr);
  const cv = mean > 0 ? sd / mean : 0; // 变异系数：AI 文本通常偏低（0.25 以下偏高危）
  return {
    chars: countWords(text),
    paras: paras.length,
    sents: sents.length,
    meanLen: +mean.toFixed(1),
    sdLen: +sd.toFixed(1),
    cv: +cv.toFixed(3),
    maxLen: lens.length ? Math.max(...lens) : 0,
    minLen: lens.length ? Math.min(...lens) : 0,
  };
}

/** FNV-1a 32 位：n-gram 指纹压缩（撞库概率 1/2^32） */
export function fnv1a(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** 中文标点集合，判断句首/句尾用 */
export const PUNCT = /[。！？；，、：""''（）()《》【】…—·,.;:!?]/;

/** 简单的确定性随机（同一 seed 结果稳定，便于"换一版"可复现） */
export function makeRng(seed) {
  let s = seed >>> 0 || 1;
  return function rng() {
    s ^= s << 13; s >>>= 0;
    s ^= s >> 17; s >>>= 0;
    s ^= s << 5; s >>>= 0;
    return s / 4294967296;
  };
}

export function pick(arr, rng) {
  if (!arr || !arr.length) return '';
  return arr[Math.floor((rng ? rng() : Math.random()) * arr.length) % arr.length];
}

/** 保留句末标点，返回 [主体, 结尾标点] */
export function splitTail(s) {
  const str = String(s);
  const m = str.match(/^(.*?)([。！？；…]+[”’）)』」】》]*)$/s);
  if (m) return [m[1], m[2]];
  return [str.replace(/[。！？；\s]+$/, ''), ''];
}

/** 句末标点统一（改写后补一个合理的） */
export function ensureEnd(s, punctuation = null) {
  const t = String(s).trim();
  if (!t) return t;
  if (/[。！？；…]["'”’）)』」】》]*$/.test(t)) return t;
  return t + (punctuation || '。');
}
