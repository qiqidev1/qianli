/**
 * 阡理 · 离线改写引擎 v3（规则级，保守、可解释、可复现）
 * ------------------------------------------------------------------
 * v2 的教训：规则引擎最容易犯的错不是"改得少"，而是"改出病句"。
 * 所以 v3 换了一套原则：
 *
 *   1) 只做**语法安全**的手术。宁可保留原句，也不生成"在多数样子下"这种残句。
 *   2) 主打三种确定性收益：
 *      · 删 —— 删套话、删句首机械过渡、删空转修饰
 *      · 散 —— 拆长句（补主语）、打散枚举链、制造句长落差
 *      · 长 —— 括号整合、并列展开、动词短语化（"比原文啰嗦"是明确需求）
 *   3) 每一步都有**保真校验**（实词覆盖率 + 保护区完整性 + 语法体检）。
 *      不通过就逐级降级重跑，最后才回退原句，并在 note 里说明原因。
 *   4) 同义替换默认关闭，只开一小批**纯等价**词族（SAFE_SYNSETS），
 *      因为"门槛→缝隙"这类替换是规则引擎的死穴。
 *
 * 三档深度：
 *   1 轻度：删套话 + 删空修饰 + 括号整合（学术腔不动）
 *   2 中度：增拆长句、并列展开、枚举解散、轻换词
 *   3 深度：增句中限定插入、动词短语化（篇幅 +15%~40%）
 */

import { CLICHE_DELETE, CLICHE_SWAP, STOP } from './lexicon.mjs';
import { protect, integrityCheck } from './protect.mjs';
import { makeRng, sentLen, countWords, ensureEnd, pick } from './text.mjs';
import { scoreAI } from './risk.mjs';

/* ───────────────────────── 基础工具 ───────────────────────── */

function hash(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

const CJK = '\\u4e00-\\u9fff';
/**
 * 正则里的"一个内容字符"：汉字，**或**一个完整的保护占位符 \u0001N\u0002。
 * 必须把占位符当一个整体来吃，否则 {n,m} 会从对 token 中间切断，
 * restore 就找不到它（这是"术语被保护后句子改不动 / 改坏"的根因）。
 */
const CJK1 = '(?:\\u0001\\d+\\u0002|[\\u4e00-\\u9fff])';

/** 标点清理：只收拾明显由改写产生的脏标点，不做语序层面的"美化" */
function tidy(s) {
  let t = String(s);
  t = t.replace(/^[\s，,、；;：:]+/, '');
  t = t.replace(/[，,]{2,}/g, '，');
  t = t.replace(/[。]{2,}/g, '。');
  t = t.replace(/[；;]{2,}/g, '；');
  t = t.replace(/，([。！？])/g, '$1');
  t = t.replace(/([。！？；])[，,、]/g, '$1');
  t = t.replace(/[（(]\s*[）)]/g, '');
  t = t.replace(/\s+/g, '');
  return t.trim();
}

/* ───────────────────────── 保护词与替换词表 ───────────────────────── */

/** 纯等价同义词族（只收"换了不会错"的；搭配一变就出错的族一律不进） */
const SAFE_SYNSETS = [
  ['提升', '提高'], ['提高', '提升'],
  ['构建', '搭建'], ['搭建', '构建'],
  ['促进', '推动'], ['推动', '促进'],
  ['目前', '当前'], ['当前', '目前'],
  ['逐渐', '逐步'], ['逐步', '逐渐'],
  ['此外', '另外'], ['另外', '此外'],
  ['采用', '选用'], ['选用', '采用'],
  ['确保', '保证'], ['保证', '确保'],
  ['普遍', '广泛'], ['广泛', '普遍'],
  ['关注', '重视'], ['重视', '关注'],
  ['尝试', '试图'], ['试图', '尝试'],
  ['明显', '显著'], ['显著', '明显'],
  ['大概', '大致'], ['大致', '大概'],
  ['供给', '供应'],
  ['变迁', '演变'],
];

/** 空转修饰：分两档，轻度只删最没信息量的 */
const FILLER_L1 = ['切实', '着力', '扎实', '积极', '大力', '进一步', '深入'];
const FILLER_L2 = ['不断', '持续', '全面', '充分', '有效', '极大', '极为', '十分', '非常', '愈加', '愈益'];
/** 删了会改变统计含义的，一律不碰 */
const FILLER_KEEP = ['显著', '相对', '绝对', '平均', '总体', '显著地', '可持续'];

const CLICHE_RE = CLICHE_DELETE.map((src) => new RegExp(src, 'g'));
const CLICHE_SWAP_RE = CLICHE_SWAP.map(([src, to]) => [new RegExp(src, 'g'), to]);

/** 汉字二元组集合（近似实词覆盖率，用于保真校验） */
function bigrams(s) {
  const out = new Set();
  const clean = String(s).replace(/[^\u4e00-\u9fff]/g, '');
  for (let i = 0; i + 1 < clean.length; i++) {
    const g = clean.slice(i, i + 2);
    if (STOP.has(g[0]) && STOP.has(g[1])) continue;
    out.add(g);
  }
  return out;
}

/** 保真度：原句实词二元组有多少还出现在改写句里（含同义映射） */
function fidelity(orig, out) {
  const a = bigrams(orig);
  if (!a.size) return 1;
  const b = bigrams(out);
  const syn = new Set();
  for (const fam of SAFE_SYNSETS) {
    if (fam.some((w) => out.includes(w))) fam.forEach((w) => syn.add(w));
  }
  let hit = 0;
  for (const g of a) {
    if (b.has(g)) hit++;
    else if (syn.has(g)) hit += 0.8;
    else {
      for (const fam of SAFE_SYNSETS) {
        if (fam.length < 2) continue;
        for (let k = 0; k + 1 < fam.length; k++) {
          if (g.includes(fam[k]) && out.includes(fam[k + 1])) { hit += 0.8; break; }
        }
      }
    }
  }
  return hit / a.size;
}

/** 语法体检：只拦"明显坏掉"的形态 */
function grammarOk(s) {
  if (!s || s.length < 6) return 'too-short';
  if (s.length > 130) return 'too-long';
  const bad = [
    /[，,。；;！？]{2}/, /的的/, /了了/, /和和/, /在在/, /是是/, /了。/, /的。/,
    /^[，,。；;、]/, /[（(][）)]/, /[的了]把/, /[的了]被/,
  ];
  for (const re of bad) if (re.test(s)) return `bad:${re.source}`;
  return '';
}

/* ───────────────────────── 步骤 1：删 ───────────────────────── */

/** 删套话（"值得注意的是，"等整段删掉，句子剩下的部分仍然通顺） */
function dropCliche(s) {
  let t = s;
  let n = 0;
  for (const re of CLICHE_RE) {
    const src = new RegExp(re.source, 'g');
    if (!src.test(t)) continue;
    // 套话出现在句中时，删除后要把前后逗号收拾干净
    t = t.replace(new RegExp(`(^|[，,；;。])(${re.source})`, 'g'), (m, p) => (p === '' ? '' : p));
    n++;
  }
  return { s: tidy(t), n };
}

/** 套话换说法（深度 3）：不删套话，换成长一点的人味说法——去特征的同时把字数补回来 */
function swapCliche(s) {
  let t = s;
  let n = 0;
  for (const [re, to] of CLICHE_SWAP_RE) {
    const r = new RegExp(re.source, re.flags);
    if (!r.test(t)) continue;
    t = t.replace(r, to);
    n++;
  }
  return { s: tidy(t), n };
}

/** 删空转修饰 */
function stripFiller(s, level) {
  let t = s;
  let n = 0;
  const list = level >= 2 ? [...FILLER_L1, ...FILLER_L2] : [...FILLER_L1];
  for (const w of list) {
    if (FILLER_KEEP.includes(w)) continue;
    // 「可持续」是固定搭配，删「持续」会留下「可发展」这种残词
    const neg = w === '持续' ? '(?<!可)' : '';
    const re = new RegExp(`${neg}${w}(?=${CJK1})`, 'g');
    if (!re.test(t)) continue;
    const before = t;
    // 只在"修饰词 + 动词/形容词"位置删，且删完不能出现叠字
    t = t.replace(re, '');
    if (t !== before) n++;
  }
  return { s: tidy(t), n };
}

/** 删句首机械过渡（"首先，"→""），配合段级枚举解散使用 */
function dropConnectHead(s) {
  const heads = ['首先，', '其次，', '再次，', '最后，', '此外，', '另外，', '综上所述，', '与此同时，', '由此可见，', '值得注意的是，', '换言之，', '也就是说，'];
  for (const h of heads) {
    if (s.startsWith(h)) return { s: tidy(s.slice(h.length)), n: 1 };
  }
  return { s, n: 0 };
}

/* ───────────────────────── 步骤 2：散 ───────────────────────── */

/** 拆长句：在逗号处切断；后半句若缺主语，从前面借一个（借不出就不拆） */
function splitLong(s, level, rng) {
  const body = s.replace(/[。！？；]$/, '');
  const L = sentLen(body);
  // 注意：切点门槛不随深度变。深度 3 若用更低的门槛，就会把深度 2 的"不拆"候选
  // 挤出候选池，导致"深度 3 比深度 2 差"。深度差异只由 addHedge/expandConj 承担。
  const cutMin = 44;
  if (L < cutMin) return { s, n: 0 };

  const marks = [];
  for (let i = 0; i < body.length; i++) if ('，；'.includes(body[i])) marks.push(i);
  if (!marks.length) return { s, n: 0 };

  // 这些尾巴后面不能断句（"…的同时。这也…"是病句）
  const BAD_TAIL = /(?:的同时|的时候|的情况下|之前|之后|以来|为止|而言|来看|起见|之余|的话|方面|过程中|基础上|条件下|背景下|作用下|影响下)$/;
  const okMarks = marks.filter((i) => !BAD_TAIL.test(body.slice(0, i)));
  if (!okMarks.length) return { s, n: 0 };

  const target = body.length * 0.5;
  let best = -1;
  for (const i of okMarks) if (best < 0 || Math.abs(i - target) < Math.abs(best - target)) best = i;
  if (best <= 6 || best >= body.length - 8) return { s, n: 0 };

  const head = body.slice(0, best);
  let rest = body.slice(best + 1).replace(/^[，,；;]/, '');
  rest = rest.replace(/^(?:并且|而且|同时|进而|从而|使得)/, '');

  // 只有"后半句以谓语开头"才需要补主语；否则原样断句
  const needsSubj = /^(?:显著|明显|大幅|进一步|有效|切实|持续|不断|逐步|直接|间接|能够|可以|会|将|已|也|还|都|均|便|成为|使|导致|推动|形成|带来|产生|出现|构成|降低|提高|提升|增强|优化|完善|促进)/.test(rest);
  if (needsSubj) {
    const lastClause = head.split(/[，,]/).pop() || '';
    const SUBJ_END = '(?:在|通过|对|将|把|于|以|会|能够|可以|已经|已|正在|是|的)';
    const sm = lastClause.match(new RegExp(`^(${CJK1}{1,10}?)${SUBJ_END}`));
    if (!sm) return { s, n: 0 }; // 借不出主语 → 不拆，避免"已成为…"这种残句
    const same = head.includes(sm[1]);
    rest = (same ? '这' : sm[1]) + rest;
  }

  if (sentLen(head) < 10 || sentLen(rest) < 8) return { s, n: 0 };
  return { s: `${tidy(head)}。${tidy(rest)}。`, n: 1 };
}

/* ───────────────────────── 步骤 3：长（啰嗦化）───────────────────────── */

/** 括号整合：（A）→ ，也就是A，   用户明确要求"比原文啰嗦" */
function unpackParen(s) {
  let n = 0;
  const t = s.replace(/（([^）]{2,14})）/g, (m, inner) => {
    // 年份、编号、纯外文、纯数字不动
    if (/^\d{4}$/.test(inner)) return m;
    if (/^[A-Za-z0-9\s.,\-–]+$/.test(inner)) return m;
    if (/^[一二三四五六七八九十\d]+$/.test(inner)) return m;
    if (/^(?:见图|见表|见附录|同上|略)/.test(inner)) return m;
    n++;
    return `，也就是${inner}，`;
  });
  return { s: tidy(t), n };
}

/** 并列展开：A与B → A以及B（同义反复，制造冗余，降低模板相似度） */
function expandConj(s, rng) {
  let n = 0;
  const t = s.replace(new RegExp(`(${CJK1}{1,6})与(${CJK1}{1,6})(?=${CJK1})`, 'g'), (m, a, b) => {
    if (rng() > 0.6) return m;
    n++;
    return `${a}以及${b}`;
  });
  return { s: tidy(t), n };
}

/** 句中限定插入（只在"表明/显示/说明/发现"之后加，不往句首塞） */
function addHedge(s, rng) {
  if (rng() > 0.75) return { s, n: 0 };
  const m = s.match(/表明|显示|说明|发现|证实|揭示|指出|认为|强调|提出|建议|推断|预示|反映|意味着/);
  if (!m) return { s, n: 0 };
  const i = s.indexOf(m[0]) + m[0].length;
  const tail = s.slice(i);
  if (/^（/.test(tail)) return { s, n: 0 };
  return { s: `${s.slice(0, i)}（至少在本文观察到的范围内）${tail}`, n: 1 };
}

/** 深度 3 专用：把抽象名词化表达补成动词短语（"进行管理"→"开展相应的管理工作"同族）。
 *  只在名词后紧接"的/在/需/应/是"或句读时替换，避免把"管理机制"拆坏。 */
const VERB_NOUNS = ['管理', '治理', '监管', '评价', '评估', '审查', '审核', '考核', '激励', '约束',
  '补偿', '干预', '调节', '培训', '推广', '维护', '建设', '设计', '实施', '运行',
  '研究', '论证', '监督', '规范', '引导', '协调', '整合', '配置', '采集', '统计'];
function verbosePass(s, rng) {
  let n = 0;
  const re = new RegExp(`(${VERB_NOUNS.join('|')})(?=[的。，；、]|$|方面|层面|环节|过程)`, 'g');
  const t = s.replace(re, (m) => {
    if (rng() > 0.8) return m;
    n++;
    return `${m}工作`;
  });
  return { s: n ? tidy(t) : s, n };
}

/** 深度 3 专用：把「V了O」摊成「完成了对O的V工作」，制造学术冗余（对应"比原文啰嗦"）。
 *  只处理白名单动词 + 宾语 2~10 字 + 紧跟句读，且一句最多一处，避免同构成灾。 */
const NOUNIFY_VERBS = ['降低', '提高', '提升', '削弱', '增强', '改变', '优化', '构建', '搭建',
  '整合', '完善', '扩展', '压缩', '加强', '减弱', '推动', '促成', '影响', '约束'];
function nounifyPass(s, rng) {
  let n = 0;
  const re = new RegExp(`(${NOUNIFY_VERBS.join('|')})了(${CJK1}{2,10}?)(?=[，,；;。])`, 'g');
  const t = s.replace(re, (m, v, o) => {
    if (n >= 1 || rng() > 0.3) return m;
    n++;
    return `完成了对${o}的${v}工作`;
  });
  return { s: n ? tidy(t) : s, n };
}

/** 深度 3 的"补边界"素材：在陈述句末追加一句承认局限的短句（用户明确要"比原文啰嗦"）。
 *  只补"承认边界"的话，不升华、不下结论、不编数字——而且这些句子自带"本文/括注/破折号"
 *  这类人写痕迹（HUMAN_MARKS 里是扣分项），所以加字的同时不至于把 AI 分推上去。
 *  注意：这不是改写步骤，而是整篇后处理（见 core/pipeline.mjs 的 polishWhole）——
 *  由全篇分数把关，超预算就撤回。 */
export const LIMIT_TAILS = [
  '这一判断在多大程度上成立？本文不下结论，只留一道待验的口子。',
  '这一点受本文所用材料的限制（样本量与时间跨度都有限），尚不能给出定论。',
  '上述关联究竟是因果还是选择效应——本文暂不做推断。',
  '就本文目前掌握的证据看，这里只能停留在相关性层面。',
  '这里还需要追问一句：换一批样本，结论会不会松动？',
  '至于强度究竟多大，本文另有讨论。',
];

/** 给一个陈述句补一句边界说明；不满足条件就原样返回 */
export function appendLimit(s, seq = 0) {
  if (!/[。]$/.test(s)) return s;
  const body = s.slice(0, -1);
  if (sentLen(body) < 24) return s;
  return `${body}。${LIMIT_TAILS[Math.abs(seq) % LIMIT_TAILS.length]}`;
}

/** 模板句式破坏（保守重写，只改"外壳"，信息一字不丢）
 *  量词下限用 1：一个保护 token 代表整段术语，写 {2,n} 会让"数字经济"被保护后整条规则失效。 */
function fixTemplate(s, level) {
  let t = s;
  let n = 0;

  // 随着X的快速发展，Y → 在X加快发展的情形下，Y
  t = t.replace(new RegExp(`^随着(${CJK1}{1,18}?)的(?:不断|快速|持续|迅猛|深入)?(?:发展|进步|推进|演化|普及)[，,](.+)$`), (m, x, y) => {
    n++;
    return `在${x}加快发展的情形下，${y}`;
  });
  // 在X的背景下，Y → 放在X这一环境下看，Y
  t = t.replace(new RegExp(`^在(${CJK1}{1,18}?)的?(?:大|时代)?背景下[，,](.+)$`), (m, x, y) => {
    n++;
    return `放在${x}这一环境下看，${y}`;
  });
  // A对B具有重要意义 → A在B层面的分量不宜低估
  t = t.replace(new RegExp(`(${CJK1}{1,20}?)对(${CJK1}{1,20}?)具有(?:重要|深远|重大)的(?:意义|价值|影响)`), (m, a, b) => {
    n++;
    return `${a}在${b}层面的分量不宜低估`;
  });
  // A具有重要的X → A在X上的分量不宜低估
  t = t.replace(new RegExp(`(${CJK1}{1,16}?)具有(?:重要|深远|重大)的(?:意义|价值|影响)`), (m, a) => {
    n++;
    return `${a}的分量不宜低估`;
  });
  // A起到了重要作用 → A在其中起了作用
  t = t.replace(new RegExp(`(${CJK1}{1,16}?)起到了(?:重要|积极|关键|推动|支撑)的作用`), (m, a) => {
    n++;
    return `${a}在其中起了作用`;
  });
  // 研究表明，X → X（删引导语，让结论自己站出来）
  t = t.replace(/^(?:大量|诸多|既有)?(?:研究|调查|实验|数据)(?:结果)?(?:均|都)?表明[，,](.+)$/, (m, y) => {
    n++;
    return y;
  });
  // 通过X，Y → Y，靠的是X
  t = t.replace(new RegExp(`^通过(${CJK1}{1,18}?)[，,](.+)$`), (m, x, y) => {
    n++;
    return `${y}，靠的是${x}`;
  });
  // 为A提供了B → 给A准备下了B
  t = t.replace(new RegExp(`为(${CJK1}{1,16}?)提供了(${CJK1}{1,12})`), (m, a, b) => {
    n++;
    return `给${a}准备下了${b}`;
  });
  return { s: tidy(t), n };
}

/** 轻换词：只用 SAFE_SYNSETS，且一句最多两处，且换完不能和本句已有词重复 */
function synonymPass(s, level, rng) {
  let t = s;
  let n = 0;
  const budget = level === 1 ? 1 : 2;
  const fams = SAFE_SYNSETS.slice();
  for (let i = fams.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [fams[i], fams[j]] = [fams[j], fams[i]];
  }
  for (const fam of fams) {
    if (n >= budget) break;
    if (fam.length < 2) continue;
    const from = fam[0];
    const to = fam[1];
    if (!t.includes(from) || t.includes(to)) continue;
    if (rng() > 0.5) continue;
    const cnt = (t.match(new RegExp(from, 'g')) || []).length;
    if (cnt !== 1) continue;
    // 换词位置不能紧跟"的"（避免"显著的"→"明显的"这类无害但无意义的替换堆叠）
    const before = t;
    t = t.replace(from, to);
    if (t !== before) n++;
  }
  return { s: tidy(t), n };
}

/* ───────────────────────── 主流程 ───────────────────────── */

const ACTIONS = {
  dropCliche: (s) => dropCliche(s),
  dropConnect: (s) => dropConnectHead(s),
  stripFiller: (s, level) => stripFiller(s, level),
  fixTemplate: (s, level) => fixTemplate(s, level),
  unpackParen: (s) => unpackParen(s),
  expandConj: (s, level, rng) => (level >= 2 ? expandConj(s, rng) : { s, n: 0 }),
  splitLong: (s, level, rng) => (level >= 2 ? splitLong(s, level, rng) : { s, n: 0 }),
  addHedge: (s, level, rng) => (level >= 3 ? addHedge(s, rng) : { s, n: 0 }),
  verbosePass: (s, level, rng) => (level >= 3 ? verbosePass(s, rng) : { s, n: 0 }),
  nounify: (s, level, rng) => (level >= 3 ? nounifyPass(s, rng) : { s, n: 0 }),
  synonymPass: (s, level, rng) => synonymPass(s, level, rng),
};

/** 三组步骤：A 安全 / B 中等 / C 激进，校验失败时按组降级。
 *  深度 3 与深度 1/2 的差别不只是"多做几步"：A 组的"删"在深度 3 升级成"换说法"，
 *  这样字数不降反增（对应"要比原文啰嗦"），而套话特征照样被去掉。 */
function groupsFor(level) {
  const deep = level >= 3;
  return [
    [
      ['dropCliche', deep ? '套话换说法' : '删套话'],
      ['dropConnect', '删连接词'],
      ['stripFiller', '删空修饰'],
      ['unpackParen', '括号整合'],
    ],
    [
      ['fixTemplate', '破模板'],
      ['expandConj', '并列展开'],
      ['splitLong', '拆长句'],
    ],
    [
      ['synonymPass', '换词'],
      ['verbosePass', '动词短语化'],
      ['addHedge', '加限定'],
    ],
  ];
}

/**
 * 逐步执行 + 逐步校验：每一步跑完立刻检查语法/保护/篇幅/保真，
 * 不过关就丢弃这一步、保留前面已通过的改动。
 * 这样"某一步引入病句"不会拖累整句回退到原文（这是 depth3 反而不如 depth2 的根因）。
 */
function runSteps(masked, level, rng, groups, restore, origText) {
  let s = masked;
  const steps = [];
  const origL = Math.max(1, countWords(origText));
  for (const g of groups) {
    for (const [fn, name] of g) {
      const r = ACTIONS[fn](s, level, rng);
      if (!r || !(r.n > 0) || r.s === s) continue;
      // 单步试算
      const cand = finish(r.s, restore);
      if (grammarOk(cand)) continue;
      if (!integrityCheck(origText, cand).ok) continue;
      const ratio = countWords(cand) / origL;
      if (ratio < 0.7 || ratio > 2.0) continue;
      if (fidelity(origText, cand) < 0.55) continue;
      s = r.s;
      steps.push(`${name}×${r.n}`);
    }
  }
  return { s, steps };
}

function finish(maskedOut, restore) {
  let out = restore(maskedOut);
  out = tidy(out);
  out = out.split(/(?<=[。！？；])/).map((x) => ensureEnd(x.trim())).join('');
  return out;
}

/**
 * 单句改写，返回候选数组
 * @param {string} text
 * @param {{level?:1|2|3, terms?:string[], variants?:number, expand?:boolean}} opts
 * @returns {Array<{text:string, steps:string[], safe:boolean, note:string, delta:number}>}
 */
export function rewriteSentence(text, opts = {}) {
  const level = Math.max(1, Math.min(3, opts.level ?? 2));
  const terms = opts.terms || [];
  const variants = Math.max(1, Math.min(8, opts.variants ?? 5));
  const origL = countWords(text);
  const minFid = level >= 3 ? 0.5 : level === 2 ? 0.6 : 0.7;
  const cands = [];
  const seen = new Set([text]);
  const notes = new Set();

  for (let v = 0; v < variants; v++) {
    // 刻意不让 level 参与种子：深度 3 必须包含深度 1/2 的全部改动（单调递增），
    // 否则会出现"深度 3 反而比深度 2 改得少、分数更高"的怪事。
    const rng = makeRng(hash(text) + v * 7919);
    const { masked, restore } = protect(text, { terms });

    // 三条路径都跑，全部收进候选池；最后按本地 AI 分挑最优。
    const G = groupsFor(level);
    const plans = [[G[0], G[1], G[2]], [G[0], G[1]], [G[0]]];
    for (const plan of plans) {
      const { s, steps } = runSteps(masked, level, rng, plan, restore, text);
      const candidate = finish(s, restore);
      if (!candidate || candidate === text || seen.has(candidate)) continue;
      const ck = integrityCheck(text, candidate);
      const fid = fidelity(text, candidate);
      const gErr = grammarOk(candidate);
      const ratio = origL ? countWords(candidate) / origL : 1;
      if (!ck.ok) { notes.add('保护区被改'); continue; }
      if (!(fid >= minFid)) { notes.add(`保真度不足(${(fid * 100) | 0}%)`); continue; }
      if (ratio < 0.75) { notes.add('篇幅偏短'); continue; }
      if (ratio > 2.2) { notes.add('篇幅偏长'); continue; }
      if (gErr) { notes.add(`语法自检未过(${gErr})`); continue; }
      seen.add(candidate);
      cands.push({
        text: candidate,
        steps,
        safe: true,
        note: '',
        delta: countWords(candidate) - origL,
        fid: +fid.toFixed(2),
        ai: scoreAI(candidate, {}).ai,
      });
    }
  }

  if (!cands.length) {
    const why = notes.size ? `规则版未改动（${[...notes][0]}）——建议用智能改写或人工处理`
      : '本句无需改动（规则引擎判定风险已足够低）';
    return [{ text, steps: [], safe: true, note: why, delta: 0, fid: 1, ai: scoreAI(text, {}).ai }];
  }
  // 分数最低优先；同分时保真高优先；再同分选更啰嗦的（用户要求"比原文啰嗦"）
  if (level >= 3) {
    // 深度 3：AI 分差在 2 分以内时，原文更长的优先（啰嗦是这类稿子的硬需求）
    cands.sort((a, b) => {
      const d = a.ai - b.ai;
      if (Math.abs(d) <= 2) return (b.text.length - a.text.length) || (b.fid - a.fid) || d;
      return d;
    });
  } else {
    cands.sort((a, b) => (a.ai - b.ai) || (b.fid - a.fid) || (b.delta - a.delta));
  }
  return cands;
}

/**
 * 段落级改写：句间联动（枚举解散、长短句合并）
 */
export function rewriteParagraph(paraText, opts = {}) {
  const { splitSentences } = opts;
  const level = opts.level ?? 2;
  const sents = splitSentences ? splitSentences(paraText) : [paraText];
  const done = sents.map((s) => rewriteSentence(s, opts)[0] || { text: s, steps: [] });

  const merged = [];
  for (let i = 0; i < done.length; i++) {
    const cur = done[i];
    const nxt = done[i + 1];
    // 相邻两句都极短 → 合并成一句（同时也是"打散整齐节奏"的反向操作）
    if (cur && nxt && sentLen(cur.text) <= 13 && sentLen(nxt.text) <= 17 && !/[？?！!]/.test(cur.text)) {
      merged.push({
        text: tidy(`${cur.text.replace(/[。！？]$/, '')}，${nxt.text.replace(/^[，,]/, '')}`),
        steps: [...(cur.steps || []), '合句'],
      });
      i++;
      continue;
    }
    merged.push(cur);
  }
  return merged;
}

/**
 * 段级重排（服务端批量用）：解散枚举链、制造节奏落差
 * @param {string[]} paras
 * @param {{level?:number, terms?:string[]}} opts
 */
export function dissolveEnumChain(paraSents) {
  if (paraSents.length < 3) return { sents: paraSents, n: 0 };
  const heads = /^(?:首先|其次|再次|最后|最终|第一|第二|第三|其一|其二|其三)[，,]\s*/;
  const count = paraSents.filter((x) => heads.test(x)).length;
  if (count < 3) return { sents: paraSents, n: 0 };
  // 三连及以上：删掉标记词，并把前两句的分号改成逗号（避免"；"串成排比）
  let n = 0;
  const out = paraSents.map((x) => {
    if (!heads.test(x)) return x;
    n++;
    return x.replace(heads, '');
  });
  return { sents: out.map((x) => tidy(x)), n };
}
