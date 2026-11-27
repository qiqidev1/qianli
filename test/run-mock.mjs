#!/usr/bin/env node
/**
 * 阡理 · 浏览器桥端到端演练（用自带仿真页，不联网、不花钱）
 * ------------------------------------------------------------------
 * 走完整条链路：开标签页 → 填论文 → 点「开始检测」→ 等报告 → 读百分比 → 归类。
 * 需要浏览器开 --remote-debugging-port=9222。
 *
 * 用法：node test/run-mock.mjs [论文txt路径]
 */

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { probeBrowser, openTab, Page } from '../bridge/cdp.mjs';
import { getSite } from '../bridge/sites.mjs';
import { fillPaper, clickSubmit, waitReport, summarizePercents } from '../bridge/ops.mjs';

const TXT = process.argv[2] || path.join(import.meta.dirname, '..', 'build', 'bridge-test.txt');
const FAKE = pathToFileURL(path.join(import.meta.dirname, 'fake-platform.html')).href;

function hr(t) { console.log('\n──────────── ' + t + ' ────────────'); }

const probe = await probeBrowser();
if (!probe.ok) {
  console.error('浏览器没开调试端口，先这样启动一次：');
  console.error('  msedge.exe --remote-debugging-port=9222 --user-data-dir="%USERPROFILE%\\qianli-bridge"');
  process.exit(2);
}

const text = (await readFile(TXT, 'utf8')).trim();
hr('打开仿真页');
const tab = await openTab(FAKE);
console.log('新标签页：', tab.url);

const page = await Page.attach({ match: /fake-platform\.html/i });
const site = getSite('mock');
await page.waitFor('document.readyState === "complete"', { timeoutMs: 8000 });

hr('填入论文');
const filled = await fillPaper(page, text);
console.log(filled);

hr('点提交（仿真页不扣费）');
const clicked = await clickSubmit(page, site);
console.log(clicked);

hr('等报告');
const rep = await waitReport(page, site, { timeoutMs: 30000, intervalMs: 400 });
console.log(`等了 ${(rep.waitedMs / 1000).toFixed(1)}s，抓到 ${rep.matched.length} 个字段：`);
for (const m of rep.matched) console.log(`  · ${m.label || '(空)'}：${m.value}%`);

const sum = summarizePercents(rep.matched);
hr('归档结果');
console.log(JSON.stringify(sum, null, 2));

const ok = rep.matched.length > 0 && (sum.aigc != null || sum.dup != null);
console.log(ok ? '\n✓ 整条链路通了（填 → 提交 → 读数字）' : '\n✗ 没读到预期字段');
page.close();
process.exit(ok ? 0 : 1);
