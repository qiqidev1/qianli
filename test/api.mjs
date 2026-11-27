/**
 * 接口自检：把 server.mjs 的每条路由都打一遍，输出通过/失败。
 * 用法：先 `node server.mjs`，再 `node test/api.mjs [baseUrl]`
 */
const BASE = process.argv[2] || 'http://127.0.0.1:7788';

const SAMPLE = `随着数字经济的快速发展，短视频平台在文化传播中的作用日益凸显，已成为青年群体获取信息的重要渠道。首先，平台通过算法推荐机制精准匹配用户兴趣，显著提升了内容触达效率；其次，平台降低了内容生产门槛，使普通人获得了表达机会；最后，平台构建了互动社区，增强了用户黏性。值得注意的是，上述机制在带来便利的同时，也引发了信息茧房、内容同质化等问题，这些问题的存在不容忽视。

在研究方法上，本研究采用问卷调查法收集数据。研究表明，平台使用时长对用户的认知多样性具有显著的负向影响。`;

let pass = 0;
let fail = 0;

async function call(method, path, body, expectBin = false) {
  const t0 = Date.now();
  const r = await fetch(BASE + path, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const ms = Date.now() - t0;
  if (!r.ok) {
    const t = await r.text();
    throw new Error(`${r.status} ${t.slice(0, 200)}`);
  }
  const data = expectBin ? await r.arrayBuffer() : await r.json();
  return { data, ms };
}

function ok(name, extra = '', ms = 0) {
  pass++;
  console.log(`  ✓ ${name}${extra ? '  ' + extra : ''}${ms ? `  (${ms}ms)` : ''}`);
}
function bad(name, e) {
  fail++;
  console.log(`  ✗ ${name}  ${e.message || e}`);
}

async function main() {
  console.log(`阡理接口自检 → ${BASE}\n`);

  try { const { data, ms } = await call('GET', '/api/health'); ok('GET  /api/health', data.name || '', ms); }
  catch (e) { bad('GET  /api/health', e); }

  try {
    const { data, ms } = await call('GET', '/api/platforms');
    ok('GET  /api/platforms', `${data.platforms.length} 个平台 / ${data.levels.length} 档深度`, ms);
  } catch (e) { bad('GET  /api/platforms', e); }

  try { const { data, ms } = await call('GET', '/api/config'); ok('GET  /api/config', `key=${data.hasKey ? '有' : '无'}`, ms); }
  catch (e) { bad('GET  /api/config', e); }

  let analyzed = null;
  try {
    const { data, ms } = await call('POST', '/api/analyze', { text: SAMPLE, platform: 'cnki', mode: 'both' });
    analyzed = data;
    ok('POST /api/analyze', `AI ${data.doc.avgAI} · 重复 ${data.doc.dupRate}% · ${data.doc.sents} 句 · band=${data.doc.band}`, ms);
  } catch (e) { bad('POST /api/analyze', e); }

  if (analyzed && !analyzed.doc.sents) {
    console.log('  ! 分句为空，后续跳过');
    return finish();
  }

  for (const level of [1, 2, 3]) {
    try {
      const { data, ms } = await call('POST', '/api/rewrite', { text: SAMPLE, platform: 'cnki', mode: 'both', level });
      const s = data.summary;
      const changed = data.items.filter((it) => it.best && it.best.text !== it.orig).length;
      ok(`POST /api/rewrite L${level}`, `AI ${s.beforeAI}→${s.afterAI} · 重复 ${s.beforeDup}→${s.afterDup}% · 改 ${changed}/${s.total} · 字 ${s.charsBefore}→${s.charsAfter}`, ms);
    } catch (e) { bad(`POST /api/rewrite L${level}`, e); }
  }

  try {
    const { data, ms } = await call('POST', '/api/prompt', { text: SAMPLE, platform: 'cnki', level: 2 });
    const okLen = data.system.length > 200 && data.user.length > 60;
    ok('POST /api/prompt', `${data.sents.length} 句 · system ${data.system.length} 字${okLen ? '' : '（内容可疑）'}`, ms);
  } catch (e) { bad('POST /api/prompt', e); }

  try {
    const { data, ms } = await call('POST', '/api/corpus/add', { name: '自检语料', text: SAMPLE.repeat(2) });
    ok('POST /api/corpus/add', `${data.id || ''}`, ms);
    const r2 = await call('POST', '/api/analyze', { text: SAMPLE, platform: 'cnki', mode: 'both' });
    ok('  语料生效验证', `重复率 ${r2.data.doc.dupRate}%`);
    await call('POST', '/api/corpus/remove', { id: data.id });
    const { data: c } = await call('GET', '/api/corpus');
    ok('POST /api/corpus/remove', `库中 ${c.docs.length} 篇`);
  } catch (e) { bad('POST /api/corpus/*', e); }

  try {
    const r = await fetch(BASE + '/api/export/docx', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: '自检稿',
        stats: { avgAI: 30, dupRate: 5, sents: 2 },
        items: [{ orig: '原句一。', out: '改写句一。', level: 'crit', ai: 70 }, { orig: '原句二。', out: '改写句二。', level: 'ok', ai: 20 }],
      }),
    });
    if (!r.ok) throw new Error(r.status + ' ' + (await r.text()).slice(0, 120));
    const buf = Buffer.from(await r.arrayBuffer());
    const zipSig = buf[0] === 0x50 && buf[1] === 0x4b;
    ok('POST /api/export/docx', `${(buf.length / 1024).toFixed(1)} KB · zip 头 ${zipSig ? '正确' : '异常'}`);
  } catch (e) { bad('POST /api/export/docx', e); }

  try {
    const r = await fetch(BASE + '/api/export/txt', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: '成稿内容测试' }),
    });
    const t = await r.text();
    ok('POST /api/export/txt', `${t.length} 字节 · ${t.includes('成稿内容测试') ? '内容正确' : '内容异常'}`);
  } catch (e) { bad('POST /api/export/txt', e); }

  try {
    const r = await fetch(BASE + '/');
    const html = await r.text();
    ok('GET  /', `${(html.length / 1024).toFixed(1)} KB${html.includes('阡理') ? '' : '（缺品牌名）'}`);
    for (const f of ['/app.js', '/style.css']) {
      const rr = await fetch(BASE + f);
      const b = await rr.arrayBuffer();
      ok(`GET  ${f}`, `${(b.byteLength / 1024).toFixed(1)} KB`);
    }
  } catch (e) { bad('GET  / 静态资源', e); }

  try {
    const { data } = await call('POST', '/api/selfcheck', { text: SAMPLE, platform: 'cnki' });
    ok('POST /api/selfcheck', Object.keys(data).slice(0, 4).join(','));
  } catch (e) { bad('POST /api/selfcheck', e); }

  finish();
}

function finish() {
  console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
  if (fail) process.exitCode = 1;
}

main().catch((e) => { console.error('自检异常中断：', e); process.exitCode = 1; });
