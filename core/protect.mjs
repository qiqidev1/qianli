/**
 * 阡理 · 保护区
 * 改写在疯，也不许动数据、术语、引用、公式、外文与用户自定词。
 * 做法：把保护区换成 \u0001序号\u0002 占位，改写完成后原样还原。
 */

const A = '\u0001';
const B = '\u0002';
const PH_RE = /\u0001(\d+)\u0002/g;

/** 默认不可改的固定搭配（专业术语/政策专名） */
export const DEFAULT_TERMS = [
  '深度学习', '机器学习', '神经网络', '卷积神经网络', '循环神经网络', 'Transformer',
  '大语言模型', '自然语言处理', '计算机视觉', '知识图谱', '强化学习', '迁移学习',
  '结构方程模型', '回归分析', '方差分析', '因子分析', '聚类分析', '显著性检验',
  '双重差分', '工具变量', '断点回归', '倾向得分匹配', '面板数据', '时间序列',
  '扎根理论', '焦点小组', '半结构访谈', '参与式观察', '内容分析法', '混合研究',
  '社会主义核心价值观', '马克思主义', '习近平新时代中国特色社会主义思想',
  '供给侧结构性改革', '共同富裕', '乡村振兴', '双碳目标', '碳中和', '碳达峰',
  '中华人民共和国', '国务院', '教育部', '国家统计局', '工信部', '财政部',
  '党的二十大', '十四五规划', '数字经济', '新质生产力', '全国统一大市场',
];

function esc(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * 建保护区
 * @param {string} text
 * @param {{terms?:string[], keepQuote?:boolean, keepParen?:boolean, keepRef?:boolean}} opt
 * @returns {{masked:string, slots:string[], restore:(s:string)=>string}}
 */
export function protect(text, opt = {}) {
  const terms = [...DEFAULT_TERMS, ...(opt.terms || [])].filter(Boolean);
  const slots = [];
  let s = String(text);

  const stash = (m) => {
    slots.push(m);
    return A + (slots.length - 1) + B;
  };

  // 1) 引用标记：[1] [1,2] [1-3] [12-15]
  s = s.replace(/\[\s*\d+(?:\s*[,\-–—]\s*\d+)*\s*\]/g, stash);
  // 2) 上标式文献：(作者，2019) （张三，2020）(Smith, 2019)
  s = s.replace(/[（(]\s*[\u4e00-\u9fffA-Za-z][\u4e00-\u9fffA-Za-z\s.&]{0,20}[，,]\s*(?:19|20)\d{2}[a-z]?\s*[）)]/g, stash);
  // 3) URL / DOI / 邮箱
  s = s.replace(/(?:https?:\/\/|www\.)[^\s，。；）)]+/g, stash);
  s = s.replace(/\b10\.\d{4,9}\/[^\s，。；]+/g, stash);
  s = s.replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, stash);
  // 4) 公式块 $...$ 与 \(...\)
  s = s.replace(/\$[^$]{1,120}\$/g, stash);
  // 5) 数字 + 单位/百分比/年份/区间：34.5%、2023年、12—15个、3.2倍、p<0.05
  s = s.replace(/\d+(?:\.\d+)?\s*(?:%|％|‰|倍|个|项|人|户|家|元|万元|亿元|天|年|月|日|小时|分钟|秒|km|kg|cm|mm|GB|MB|TB|℃|°C|万|亿|页|条|次|组|轮|台|套|件)/g, stash);
  s = s.replace(/(?:19|20)\d{2}\s*年(?:度)?/g, stash);
  s = s.replace(/[pP]\s*[<>=≤≥]\s*0?\.\d+/g, stash);
  s = s.replace(/R\s*2\s*[=＝]\s*0?\.\d+/g, stash);
  // 6) 纯数字（>=2 位，避免把"一二三"误伤）
  s = s.replace(/\d{2,}(?:\.\d+)?/g, stash);
  // 7) 引号内容（默认保护，避免改掉别人的话）
  if (opt.keepQuote !== false) {
    s = s.replace(/“[^”]{1,200}”/g, stash);
    s = s.replace(/「[^」]{1,200}」/g, stash);
    s = s.replace(/"[^"\n]{1,200}"/g, stash);
  }
  // 8) 括号内容（英文缩写、路径、代码标识）
  if (opt.keepParen !== false) {
    s = s.replace(/（[^（）]{0,80}）/g, stash);
    s = s.replace(/\([^()]{0,80}\)/g, stash);
    s = s.replace(/\[[^\[\]]{0,60}\]/g, stash);
  }
  // 9) 纯外文串（≥2 个字母的单词序列）
  s = s.replace(/[A-Za-z][A-Za-z0-9_.\-]{1,}(?:\s+[A-Za-z][A-Za-z0-9_.\-]{1,})*/g, stash);
  // 10) 用户术语表
  if (terms.length) {
    const re = new RegExp(terms.slice().sort((a, b) => b.length - a.length).map(esc).join('|'), 'g');
    s = s.replace(re, stash);
  }

  const restore = (str) => String(str).replace(PH_RE, (_, i) => slots[+i] ?? '');
  return { masked: s, slots, restore };
}

/** 校验：改写后原句里的数字/百分比/术语是否全在 */
export function integrityCheck(original, rewritten) {
  const grab = (s) => ({
    nums: (String(s).match(/\d+(?:\.\d+)?/g) || []).sort().join(','),
    pct: (String(s).match(/\d+(?:\.\d+)?\s*[%％]/g) || []).sort().join(','),
    terms: DEFAULT_TERMS.filter((t) => String(original).includes(t)),
  });
  const a = grab(original);
  const b = grab(rewritten);
  const missing = [];
  if (a.nums !== b.nums) missing.push('数字');
  if (a.pct !== b.pct) missing.push('百分比');
  a.terms.forEach((t) => {
    if (!String(rewritten).includes(t)) missing.push('术语:' + t);
  });
  return { ok: missing.length === 0, missing };
}
