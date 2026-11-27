/**
 * 阡理 · 浏览器桥操作层
 * ------------------------------------------------------------------
 * 把"连接页面 / 看当前页 / 粘论文 / 点提交 / 等报告 / 读百分比"拆成可复用的步骤，
 * 既给命令行（bridge/run.mjs）用，也给 HTTP 接口（/api/bridge/*）用。
 *
 * 安全边界（写死在代码里）：
 *   - 填文本（fill）永远不会触发提交，不花钱；
 *   - 提交（submit）必须由调用方显式要求，且要求带上 confirm 字段；
 *   - 不碰账号、不改密码、不读 cookie、不伪造订单。
 */

import { Page, probeBrowser, listTargets, clickByTextExpr, fillMainInputExpr, readPercentsExpr } from './cdp.mjs';
import { getSite } from './sites.mjs';

let current = null;

export async function connectFor(siteId = 'generic', { match, reuse = true } = {}) {
  const site = getSite(siteId);
  // 同一个平台、连接还活着 → 复用，避免每步重连（填完文本后提交要落在同一个标签页）
  if (reuse && current && current.siteId === site.id && current.ws?.readyState === 1) {
    return { page: current, site, targets: [], reused: true };
  }
  const probe = await probeBrowser();
  if (!probe.ok) {
    const err = new Error(`浏览器桥不可用：${probe.error}`);
    err.hint = probe.hint;
    err.targets = [];
    throw err;
  }
  if (current) { try { current.close(); } catch {} current = null; }
  const page = await Page.attach({ match: match || (site.id === 'generic' ? null : site.domain) });
  page.siteId = site.id;
  current = page;
  return { page, site, targets: probe.targets, reused: false };
}

export function activePage() { return current; }

export function closeBridge() { if (current) { try { current.close(); } catch {} current = null; } }

export async function inspectPage(page) {
  const [url, title, txt] = await Promise.all([page.url(), page.title(), page.text()]);
  return { url, title, preview: String(txt || '').slice(0, 600), pageTitle: title };
}

/** 把论文粘进当前页最大的输入框；不会提交 */
export async function fillPaper(page, text) {
  if (!text || String(text).trim().length < 20) throw new Error('论文文本太短，至少 20 字');
  const r = await page.eval(fillMainInputExpr(String(text)));
  if (!r?.ok) throw new Error(r?.reason || '没能把文本填进去（页面上可能没有可编辑的大框）');
  return r;
}

/** 点提交按钮（会真的消耗额度）——调用方必须先拿到用户明确同意 */
export async function clickSubmit(page, site) {
  const r = await page.eval(clickByTextExpr(site.submit));
  if (!r?.ok) throw new Error(`没找到可点的提交按钮（匹配：${site.submit}）`);
  return r;
}

/** 读页面上所有百分比 */
export async function readPercents(page) {
  return page.eval(readPercentsExpr());
}

/**
 * 等报告出现：轮询页面百分比，直到出现 label 匹配平台 result 正则的项。
 * @returns {{list:Array, matched:Array, url:string, title:string, waitedMs:number}}
 */
export async function waitReport(page, site, { timeoutMs = 240000, intervalMs = 2500 } = {}) {
  const re = new RegExp(site.result, 'i');
  const t0 = Date.now();
  let last = null;
  while (Date.now() - t0 < timeoutMs) {
    try {
      const r = await readPercents(page);
      last = r;
      const matched = (r.list || []).filter((x) => re.test(x.label));
      if (matched.length) return { ...r, matched, waitedMs: Date.now() - t0 };
    } catch {
      /* 页面可能在跳转，忽略继续等 */
    }
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  return { ...(last || { list: [] }), matched: [], waitedMs: Date.now() - t0, timeout: true };
}

/** 把 matched 列表里最常见的字段归到 aigc / dup 两栏 */
export function summarizePercents(matched = []) {
  const pick = (re) => {
    const hit = matched.find((x) => re.test(x.label));
    return hit ? hit.value : null;
  };
  const aigc = pick(/AI|AIGC|人工智能|生成/i);
  const dup = pick(/复制比|相似|重复|重合/i);
  return { aigc, dup, raw: matched.slice(0, 20) };
}
