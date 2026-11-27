#!/usr/bin/env node
/**
 * 阡理 · 浏览器桥命令行
 * ------------------------------------------------------------------
 * 用法：
 *   node bridge/run.mjs --probe                       看浏览器有没有开调试端口
 *   node bridge/run.mjs --site cnki --inspect         看当前标签页是什么
 *   node bridge/run.mjs --site cnki --file paper.txt  把论文粘进页面（不提交）
 *   node bridge/run.mjs --site cnki --file paper.txt --submit   真点提交（会扣费！）
 *   node bridge/run.mjs --site cnki --report-json out.json      把读到的百分比存下来
 *   node bridge/run.mjs --site cnki --save-sample --local-ai 36.8 --local-dup 4.2
 *                                                     把这次官方数字存成标定样本
 *
 * 为什么默认不提交：一次点击可能是几块到几十块。钱是你出的，提交权也归你。
 */

import fs from 'node:fs';
import path from 'node:path';
import { probeBrowser } from './cdp.mjs';
import { siteList, getSite } from './sites.mjs';
import { connectFor, inspectPage, fillPaper, clickSubmit, waitReport, readPercents, summarizePercents, closeBridge } from './ops.mjs';
import { addSample } from '../core/calibrate.mjs';

function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) { out._.push(a); continue; }
    const key = a.slice(2);
    const next = argv[i + 1];
    if (next && !next.startsWith('--')) { out[key] = next; i++; }
    else out[key] = true;
  }
  return out;
}

function println(...a) { console.log(...a); }
function hr(t) { println('\n' + '─'.repeat(12) + (t ? ` ${t} ` : '') + '─'.repeat(12)); }

async function main() {
  const args = parseArgs(process.argv.slice(2));

  if (args.help || args.h) {
    println(fs.readFileSync(new URL(import.meta.url), 'utf8').split('*/')[0]);
    return;
  }

  if (args.probe) {
    const p = await probeBrowser();
    hr('浏览器探测');
    println(JSON.stringify(p, null, 2));
    if (!p.ok) println('\n提示：' + p.hint);
    return;
  }

  if (args.sites) {
    hr('平台档案');
    for (const s of siteList()) println(`${s.id.padEnd(10)} ${s.name}${s.url ? '  ' + s.url : ''}${s.verify ? '  [' + s.verify + ']' : ''}`);
    return;
  }

  const siteId = String(args.site || 'generic');
  const site = getSite(siteId);

  const { page, targets } = await connectFor(siteId, { match: args.match ? String(args.match) : undefined });
  hr(`已连接 · ${site.name}`);
  println(`可用标签页：${targets.length} 个`);
  for (const t of targets.slice(0, 8)) println(`  · ${t.title}  ${t.url}`);

  const info = await inspectPage(page);
  hr('当前页');
  println(`标题：${info.title}`);
  println(`地址：${info.url}`);
  if (site.url && site.domain && !site.domain.test(info.url)) {
    println(`⚠ 当前页看起来不是「${site.name}」，可能选错标签页。用 --site 指定，或手动切到平台页面。`);
  }

  // 手动点一个按钮（按文字匹配），例如 --click "只检测"
  if (args.click) {
    hr(`点击：${args.click}`);
    const { clickByTextExpr } = await import('./cdp.mjs');
    const r = await page.eval(clickByTextExpr(String(args.click)));
    println(JSON.stringify(r, null, 2));
    await new Promise((r2) => setTimeout(r2, Number(args['click-wait'] || 2000)));
  }

  // 只读报告
  if (args.read || args['report-json']) {
    const r = await readPercents(page);
    hr('页面上的百分比');
    println(JSON.stringify(r, null, 2));
    if (args['report-json']) {
      const out = path.resolve(String(args['report-json']));
      fs.mkdirSync(path.dirname(out), { recursive: true });
      fs.writeFileSync(out, JSON.stringify(r, null, 2), 'utf8');
      println(`已写入 ${out}`);
    }
  }

  // 填文本
  let text = '';
  if (args.text) text = String(args.text);
  else if (args.file) text = fs.readFileSync(path.resolve(String(args.file)), 'utf8');

  if (text) {
    hr('粘贴论文');
    const r = await fillPaper(page, text);
    println(JSON.stringify(r, null, 2));
    println('\n文本已填进页面，**没有提交**。请自己核对页面内容与费用后再点提交。');
  }

  // 提交 + 等报告
  if (args.submit) {
    if (!args.yes) {
      println('\n⚠ --submit 需要同时给 --yes（确认会消耗你账号里的检测额度）。已中止。');
      closeBridge();
      return;
    }
    hr('提交');
    const c = await clickSubmit(page, site);
    println(JSON.stringify(c, null, 2));
    hr('等报告（最多 4 分钟）');
    const waitSec = Number(args.wait || 240);
    const rep = await waitReport(page, site, { timeoutMs: waitSec * 1000 });
    println(JSON.stringify(rep, null, 2));
    const s = summarizePercents(rep.matched);
    hr('结果');
    println(`AIGC / AI 疑似：${s.aigc ?? '未读到'}%`);
    println(`复制比 / 相似度：${s.dup ?? '未读到'}%`);

    if (args['save-sample']) {
      if (!Number.isFinite(Number(args['local-ai'])) && !Number.isFinite(Number(args['local-dup']))) {
        println('\n要存标定样本，请用 --local-ai / --local-dup 给出同一篇原文在阡理里的本地分。');
      } else {
        const cal = addSample({
          platform: siteId,
          localAI: Number(args['local-ai']),
          officialAI: s.aigc ?? undefined,
          localDup: Number(args['local-dup']),
          officialDup: s.dup ?? undefined,
          note: args.note ? String(args.note) : '',
        });
        println(`\n已写入标定样本：${JSON.stringify(cal.platforms[siteId].line)}`);
      }
    }
  } else if (args['save-sample']) {
    println('\n--save-sample 需要配合 --submit（先拿到官方数字才能配对）。');
  }

  closeBridge();
}

main().catch((e) => {
  console.error('\n出错了：' + (e?.message || e));
  if (e?.hint) console.error('提示：' + e.hint);
  process.exitCode = 1;
});
