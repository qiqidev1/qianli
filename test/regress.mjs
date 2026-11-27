/**
 * 九平台 × 三档 的回归测试：验证"深度越深、分数越低、字数越多"这条承诺。
 * 判定：L1 ≥ L2 ≥ L3（允许 0.15 的浮点噪声），且 L3 字数 > L2 字数。
 * 跑法：node test/regress.mjs
 */
import { normalize } from '../core/text.mjs';
import { analyzeText, rewriteOne, polishWhole } from '../core/pipeline.mjs';
import { PLATFORMS } from '../core/platforms.mjs';
import { DOC } from './sample.mjs';

const text = normalize(DOC);
const rows = [];
let bad = 0;

for (const [id, p] of Object.entries(PLATFORMS)) {
  const base = analyzeText(text, { platform: id, mode: 'both' });
  const docs = {};
  for (const level of [1, 2, 3]) {
    const items = base.sents.map((s) =>
      rewriteOne(s, level, { platform: id, options: {}, corpusSet: new Set() })
    );
    polishWhole(items, { platform: id, mode: 'both', level });
    const paras = [];
    let pid = -1;
    let cur = null;
    for (const it of items) {
      if (it.para !== pid) {
        pid = it.para;
        cur = [];
        paras.push(cur);
      }
      cur.push(it.best.text);
    }
    docs[level] = analyzeText(paras.map((a) => a.join('')).join('\n\n'), {
      platform: id,
      mode: 'both',
    }).doc;
  }
  const mono = docs[1].avgAI + 0.15 >= docs[2].avgAI && docs[2].avgAI + 0.15 >= docs[3].avgAI;
  const longer = docs[3].chars > docs[2].chars;
  if (!mono || !longer) bad++;
  rows.push({
    平台: p.name,
    原文: base.doc.aiWeighted,
    L1: docs[1].aiWeighted,
    L2: docs[2].aiWeighted,
    L3: docs[3].aiWeighted,
    线: docs[3].thresh.mid,
    '字 原→L3': `${base.doc.chars}→${docs[3].chars}`,
    判级: `${base.doc.band}→${docs[3].band}`,
    结论: mono && longer ? '✓' : `✗${mono ? '' : '单调'}${longer ? '' : '不加字'}`,
  });
}

console.table(rows);
const before = analyzeText(text, { platform: 'cnki', mode: 'both' }).doc;
console.log(
  `\n样本：${before.chars} 字 / ${before.sents} 句 / 原文 AI ${before.avgAI}（${before.band}）；` +
    `${rows.length} 个平台口径，${bad === 0 ? '全部通过' : `${bad} 个不达标`}`
);
if (bad) process.exit(1);
