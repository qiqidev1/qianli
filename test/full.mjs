/**
 * 端到端验证：分析 → 逐句改写 → 整篇贪心 → 重组 → 再分析，看分数真的降了没有。
 * 走的是 core/pipeline.mjs，与服务端 /api/analyze、/api/rewrite 完全同一套实现，
 * 所以这里的数字就是界面上的数字。
 *
 * 跑法：node test/full.mjs [平台id]
 */
import fs from 'node:fs';
import path from 'node:path';
import { normalize } from '../core/text.mjs';
import { analyzeText, rewriteOne, polishWhole } from '../core/pipeline.mjs';
import { buildDocx } from '../core/docx.mjs';
import { DOC as sampleDoc } from './sample.mjs';

const PLATFORM = process.argv[2] || 'cnki';

const DOC = sampleDoc;

const text = normalize(DOC);
const base = analyzeText(text, { platform: PLATFORM, mode: 'both' });
const before = base.doc;

console.log(`平台口径：${base.platform.name}`);
console.log('【改写前】');
console.log(
  `  AI 均值 ${before.avgAI}  重复率 ${before.dupRate}%  高危句 ${before.riskCount}/${before.sents}  等级 ${before.band}  字数 ${before.chars}`
);

for (const level of [1, 2, 3]) {
  const items = base.sents.map((s) =>
    rewriteOne(s, level, { platform: PLATFORM, options: {}, corpusSet: new Set() })
  );
  polishWhole(items, { platform: PLATFORM, mode: 'both', level });

  const paras = [];
  let cur = null;
  let pid = -1;
  for (const it of items) {
    if (it.para !== pid) {
      pid = it.para;
      cur = [];
      paras.push(cur);
    }
    cur.push(it.best.text);
  }
  const afterText = paras.map((a) => a.join('')).join('\n\n');
  const after = analyzeText(afterText, { platform: PLATFORM, mode: 'both' }).doc;
  const changed = items.filter((it) => it.best.text !== it.orig).length;

  console.log(
    `\n【深度 ${level}】AI ${before.avgAI} → ${after.avgAI}   重复率 ${before.dupRate} → ${after.dupRate}%   字数 ${before.chars} → ${after.chars}   高危 ${before.riskCount} → ${after.riskCount}`
  );
  console.log(`  改动句 ${changed}/${items.length}`);
  const tailed = items.filter((it) => (it.best.steps || []).includes('补边界×1'));
  console.log(`  补边界 ${tailed.length} 句（每句后处理加限定，靠全篇分数把关）`);
  const per = analyzeText(afterText, { platform: PLATFORM, mode: 'both' }).sents;
  if (level === 3) {
    per.forEach((s) => console.log(`    ${s.ai}\t${s.text.slice(0, 34)}`));
  }
  items.slice(0, 3).forEach((it, k) => {
    if (it.best.text === it.orig) return;
    console.log(`  ${k + 1}. 原：${it.orig}`);
    console.log(`     改：${it.best.text}`);
    console.log(`     手法：${it.best.steps.join('/')}  保真 ${it.best.fid}`);
  });

  if (level === 3) {
    const buf = buildDocx({
      title: '端到端验证稿',
      stats: { avgAI: after.avgAI, dupRate: after.dupRate, sents: after.sents },
      items: items.map((it) => ({ orig: it.orig, out: it.best.text, level: 'ok', ai: 0, repeat: 0 })),
    });
    const out = path.join(import.meta.dirname, '..', 'build', 'verify.docx');
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, buf);
    console.log(`\n  docx 已生成：${(buf.length / 1024).toFixed(1)} KB → ${out}`);
  }
}
