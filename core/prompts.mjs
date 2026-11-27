/**
 * 阡理 · 提示词层
 * 三档深度 × 九平台口径；输出强制 JSON，便于逐句采纳与标红对照。
 * 指令细则融合了「降AI.txt」「新建 文本文档.txt」里的两套写法，并做了工程化收口。
 */

import { getPlatform, LEVELS } from './platforms.mjs';

const COMMON_RULES = `
【绝对不能碰的东西】
1. 数字、百分比、年份、样本量、公式、参数、单位、p 值、R² —— 一个字都不许改。
2. 专业术语、专有名词、机构名、政策名、模型名、缩写 —— 原样保留。
3. 引用标记（[1]、（张三，2021））与引号内的原话 —— 原样保留。
4. 原文的学术观点、结论方向、因果关系 —— 不许增删，不许反向。
5. 不许编造数据、文献、案例。没有具体信息就换个说法讲，不要凭空补细节。

【必须做到的】
1. 以句为单位重写，禁止只做同义词替换；句子骨架（主谓宾顺序、分句顺序）必须变。
2. 句长必须不齐：短句可以短到 4~8 字，长句可以到 40 字以上，同一段内不许匀速。
3. 删掉所有可预判的填充语：值得注意的是、不难发现、众所周知、在……背景下、随着……的发展、综上所述、由此可见。
4. 不许出现三连排比（形容词×3、短句×3、顿号三项工整并列）；遇到就砍成两项或打散成不对称结构。
5. 不许用"不是……而是……""与其说……不如说……""不仅……而且……"这类二阶套话替换原来的套话。
6. 句尾不许升华、不许下金句、不许"具有重要意义""提供了有益参考"式收束；停在事实、动作或判断上。
7. 不许写"……呢""大家""我们"这类口水表达；不许第一人称叙事（除非原文就是）。
8. 中文标点用全角；不要冒出一串破折号或省略号来凑节奏。
`;

const LEVEL_RULES = {
  1: `
【本档：轻度 · 保学术腔】
- 目标：读起来仍是规范论文，只是不再像机器写的。
- 手法：删填充语、拆工整排比、把"进行/开展/实施+名词"拆成直接动词、适度换词（每句不超过 1 处）。
- 语序：可以微调，但主谓宾骨架基本保留。
- 句长：允许小幅不齐，不要求大幅落差。
- 字数：与原文相当，上下浮动不超过 10%。
- 语体：书面、克制、可投稿；不许出现"说白了""说到底"这类口语。
`,
  2: `
【本档：中度 · 换骨架】
- 目标：字面几乎找不到原文痕迹，学术语体完整保留。
- 手法：整句重排（状语前置、结论前置、主被动互换）、长句拆两句、短句合一句、名词化拆解、同义替换（每句 2 处以内）。
- 去连接词："首先/其次/最后"换成"先说/再说/末了"或直接去掉；句号过多的段落改成逗号、分号串起来，但一句不要超过 45 字。
- 语体：通顺的学术书面语，不用倒装，不用被动句堆叠，不用儿化音。
- 字数：可增加 0%~15%。
`,
  3: `
【本档：深度 · 换骨加解释（比原文更啰嗦）】
- 目标：像一个人边想边写出来的稿子，解释性更强、字数明显多于原文。
- 手法：
  · 动词短语化：分析→作出分析 / 评估→开展评估 / 验证→加以验证 / 实现→得以实现 / 管理→开展相应的管理工作。
  · 补充语法上允许但非必需的成分："的、了、所、会、可以、这一层、在……方面"。
  · 括号内容整合进句子：用"也就是/即/比如"引导，不要留孤零零的括注（数据与缩写除外）。
  · 加限定语："就现有样本而言""在多数情形下""按较保守的估计"，让判断显出分寸。
  · 把抽象结论改写成具体情形：谁、在什么条件下、做了什么、结果如何。
- 字数：比原文多 15%~40%，但不许注水堆形容词，每一处加长都要带信息或限定。
- 语体：学术为底，允许少量克制的口语过渡（"往细里看""问题在于"），不许油滑，不许段子。
`,
};

const FORBIDDEN_SAMPLES = `
【反面样例（不许这样写）】
× 原文：短视频平台通过算法推荐显著提升了用户粘性。
× 差：短视频平台借助算法推荐，极大地增强了用户黏性。（只换词，骨架没动）
√ 好：用户一刷就停不下来，很大程度是算法在推——黏性是被推荐机制一点点养出来的。
`;

export function buildSystemPrompt({ level = 2, platform = 'cnki', options = {} } = {}) {
  const p = getPlatform(platform);
  const lv = LEVELS[level] || LEVELS[2];
  const termLine = (options.terms || []).length
    ? `\n【用户指定必保留术语】${options.terms.join('、')}`
    : '';
  return `你是中文论文改写引擎，代号「阡理」。任务：把给定的中文句子逐句重写，让它在 ${p.name} 的查重与 AIGC 检测下风险尽可能低，同时保持学术可信度。
${COMMON_RULES}${LEVEL_RULES[level]}${FORBIDDEN_SAMPLES}
【平台口径 · ${p.name}】
${p.promptExtra}
${p.notes.map((n) => '- ' + n).join('\n')}
${termLine}
【输出格式 · 硬要求】
只输出一个 JSON 对象，不要解释、不要 Markdown 代码块、不要前后缀：
{"items":[{"i":0,"text":"改写后的句子"}]}
- i 对应输入句子的编号，必须齐全，顺序不变。
- text 只放改写后的那一句（含句末标点），不要编号、不要引号包裹、不要换行。
- 若某句实在不该改（如纯公式、纯引用），text 原样返回该句。`;
}

export function buildUserPrompt(sents) {
  const lines = sents.map((s, i) => `[${i}] ${s}`).join('\n');
  return `待改写句子（共 ${sents.length} 句，逐句重写）：\n${lines}`;
}

/** 容错解析 LLM 返回 */
export function parseItems(raw, expect = 0) {
  let t = String(raw || '').trim();
  // 剥代码块
  t = t.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();
  // 找最外层 JSON
  const s = t.indexOf('{');
  const e = t.lastIndexOf('}');
  const body = s >= 0 && e > s ? t.slice(s, e + 1) : t;
  try {
    const obj = JSON.parse(body);
    const arr = Array.isArray(obj) ? obj : obj.items || obj.rewrites || obj.data || [];
    if (Array.isArray(arr) && arr.length) {
      return arr.map((x, k) => ({
        i: Number.isFinite(x.i) ? x.i : k,
        text: String(x.text ?? x.rewrite ?? x.content ?? '').trim(),
      })).filter((x) => x.text);
    }
  } catch { /* fallthrough */ }
  // 退化：按行取，去掉编号
  const lines = t.split(/\n+/).map((x) => x.trim()).filter(Boolean);
  const out = [];
  const re = /^\[?(\d+)[\].、:：]\s*(.+)$/;
  for (const ln of lines) {
    const m = ln.match(re);
    if (m) out.push({ i: +m[1], text: m[2].replace(/^["“]|["”]$/g, '').trim() });
  }
  if (out.length >= Math.min(expect, 1)) return out;
  // 再退：单句直接返回
  if (expect === 1 && lines.length === 1) return [{ i: 0, text: lines[0].replace(/^["“]|["”]$/g, '') }];
  return [];
}

/** 段落级评审：让模型自查是否还有 AI 味（复检环节） */
export function buildReviewPrompt(level, platform) {
  const p = getPlatform(platform);
  return `你是 ${p.name} 检测口径的审稿人。下面这段改写稿，请判断还有哪些句子容易被判为 AI 生成或高重复，只指出问题，不要重写。
输出 JSON：{"problems":[{"i":0,"why":"一句话原因","fix":"一句话改法"}]}
没有问题就输出 {"problems":[]}。`;
}
