import { analyzeStructure, textStats, splitSentences } from '../core/text.mjs';
import { analyzeDoc, scoreAI } from '../core/risk.mjs';
import { rewriteSentence } from '../core/rewrite.mjs';
import { getPlatform } from '../core/platforms.mjs';

const SAMPLE = `随着数字经济的快速发展，短视频平台在文化传播中的作用日益凸显，已成为青年群体获取信息的重要渠道。首先，平台通过算法推荐机制精准匹配用户兴趣，显著提升了内容触达效率；其次，平台降低了内容生产门槛，使普通人获得了表达机会；最后，平台构建了互动社区，增强了用户黏性。值得注意的是，上述机制在带来便利的同时，也引发了信息茧房、内容同质化等问题，这些问题的存在不容忽视。因此，构建多元共治的治理体系，对于促进短视频行业的高质量发展具有重要意义。`;

const struct = analyzeStructure(SAMPLE);
console.log('=== 分句 ===');
struct.sents.forEach((s) => console.log(`[${s.idx}] ${s.text}`));

const idx = { set: new Set(), src: new Map() };
const p = getPlatform('cnki');
const res = analyzeDoc(struct, { corpusGrams: idx.set, gramSrc: idx.src, platform: p, mode: 'both' });
console.log('\n=== 打分 ===');
res.sents.forEach((s) => {
  const hits = s.hits.slice(0, 5).map((h) => `${h.k}:${h.label}`).join(' ');
  console.log(`AI${String(s.ai).padStart(3)} 重${String(s.repeat).padStart(3)} | ${s.text.slice(0, 26)}… | ${hits}`);
});
console.log('\n文档级:', JSON.stringify(res.doc, null, 0));
console.log('文本统计:', JSON.stringify(textStats(SAMPLE)));

for (const level of [1, 2, 3]) {
  console.log(`\n=== 深度 ${level} ===`);
  for (const s of res.sents.slice(0, 4)) {
    const c = rewriteSentence(s.text, { level, variants: 2 });
    console.log(`原(${s.ai}): ${s.text}`);
    console.log(`改:      ${c[0].text}   ${c[0].safe ? '' : '[回退:' + c[0].note + ']'}`);
    console.log(`手法:    ${c[0].steps.join(' / ')}  字数 ${s.text.length}→${c[0].text.length}`);
    console.log('');
  }
}
