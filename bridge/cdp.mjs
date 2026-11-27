/**
 * 阡理 · 浏览器桥（Chrome DevTools Protocol 客户端）
 * ------------------------------------------------------------------
 * 目的：把论文灌进**你自己已经登录**的检测平台窗口，绕过登录与会话，直接操作页面。
 * 原理：浏览器开了 --remote-debugging-port 之后，等价于把页面的 JS 执行权交给你。
 *       这里不逆向平台接口、不伪造 token，只是"替你点几个按钮、填一个框"。
 *
 * 前提（必须手动做一次）：
 *   关闭通过该资料目录打开的所有窗口，然后这样启动浏览器：
 *     msedge.exe --remote-debugging-port=9222 --user-data-dir="C:\Users\你\qianli-bridge"
 *   在那个窗口里登录平台、进入提交页，再回到阡理点「接入窗口」。
 *
 * 注意：
 *   - 只在你自己的账号和额度里操作，点提交会真的扣费；
 *   - 自动化操作可能违反平台服务条款，风控也可能识别；后果自负；
 *   - Node 22+ 自带 WebSocket，无需安装任何依赖。
 */

const DEFAULT_BASE = process.env.QIANLI_CDP || 'http://127.0.0.1:9222';

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

/** 列出所有可调试的页面 target（http/https 页面排前面，避免抓到浏览器内部页） */
export async function listTargets(base = DEFAULT_BASE) {
  const res = await fetch(`${base}/json/list`, { signal: AbortSignal.timeout(2500) });
  if (!res.ok) throw new Error(`CDP 端点返回 ${res.status}`);
  const list = await res.json();
  const pages = list
    .filter((t) => t.type === 'page' && t.webSocketDebuggerUrl)
    .map((t) => ({ id: t.id, title: t.title, url: t.url, ws: t.webSocketDebuggerUrl }));
  const isWeb = (u) => /^https?:/i.test(u || '');
  pages.sort((a, b) => (isWeb(b.url) ? 1 : 0) - (isWeb(a.url) ? 1 : 0));
  return pages;
}

/** 新开一个标签页（演练/跳转用）；返回 target 信息 */
export async function openTab(url, base = DEFAULT_BASE) {
  const res = await fetch(`${base}/json/new?${encodeURIComponent(url)}`, { method: 'PUT', signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error(`新建标签页失败：${res.status}`);
  const t = await res.json();
  return { id: t.id, title: t.title, url: t.url, ws: t.webSocketDebuggerUrl };
}

/** 探测浏览器是否开了调试端口 */
export async function probeBrowser(base = DEFAULT_BASE) {  try {
    const targets = await listTargets(base);
    return { ok: true, base, targets };
  } catch (e) {
    return {
      ok: false,
      base,
      error: String(e?.message || e),
      hint: '浏览器没有开远程调试端口。请用 --remote-debugging-port=9222 --user-data-dir=<独立目录> 重新启动浏览器后再试。',
    };
  }
}

/** 一条 CDP 连接（对应一个页面） */
export class Page {
  constructor(ws) {
    this.ws = ws;
    this.seq = 0;
    this.pending = new Map();
    this.ready = new Promise((resolve, reject) => {
      ws.addEventListener('open', () => resolve(), { once: true });
      ws.addEventListener('error', (e) => reject(new Error('WebSocket 连接失败：' + (e?.message || 'unknown'))), { once: true });
    });
    ws.addEventListener('message', (ev) => {
      let msg;
      try { msg = JSON.parse(typeof ev.data === 'string' ? ev.data : String(ev.data)); } catch { return; }
      if (!msg.id) return;
      const box = this.pending.get(msg.id);
      if (!box) return;
      this.pending.delete(msg.id);
      if (msg.error) box.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
      else box.resolve(msg.result);
    });
  }

  static async attach({ base = DEFAULT_BASE, match = null } = {}) {
    const targets = await listTargets(base);
    if (!targets.length) throw new Error('没有可用的页面：先在调试浏览器里打开一个标签页');
    let pick = targets[0];
    if (match) {
      const re = typeof match === 'string' ? new RegExp(match, 'i') : match;
      pick = targets.find((t) => re.test(t.url) || re.test(t.title)) || pick;
    }
    const ws = new WebSocket(pick.ws);
    const page = new Page(ws);
    await page.ready;
    page.target = pick;
    await page.send('Runtime.enable').catch(() => {});
    await page.send('Page.enable').catch(() => {});
    return page;
  }

  send(method, params = {}, timeoutMs = 15000) {
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP 超时：${method}`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (v) => { clearTimeout(timer); resolve(v); },
        reject: (e) => { clearTimeout(timer); reject(e); },
      });
      try { this.ws.send(JSON.stringify({ id, method, params })); }
      catch (e) { clearTimeout(timer); this.pending.delete(id); reject(e); }
    });
  }

  /** 在页面里求值（返回可序列化的值） */
  async eval(expression, { awaitPromise = true } = {}) {
    const r = await this.send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise,
      userGesture: true,
    });
    if (r.exceptionDetails) {
      const d = r.exceptionDetails;
      throw new Error(`页面求值异常：${d.exception?.description || d.text || 'unknown'}`);
    }
    return r.result?.value;
  }

  async goto(url, { settleMs = 1200 } = {}) {
    await this.send('Page.navigate', { url });
    await sleep(settleMs);
    return this.url();
  }

  url() { return this.eval('location.href', { awaitPromise: false }); }
  title() { return this.eval('document.title', { awaitPromise: false }); }

  /** 等到页面里出现满足条件的元素/条件表达式为真 */
  async waitFor(expression, { timeoutMs = 30000, intervalMs = 500 } = {}) {
    const deadline = Date.now() + timeoutMs;
    let last = null;
    while (Date.now() < deadline) {
      try {
        const v = await this.eval(`(() => { try { return !!(${expression}); } catch (e) { return false; } })()`);
        if (v) return true;
      } catch (e) { last = e; }
      await sleep(intervalMs);
    }
    throw new Error(`等待超时（${Math.round(timeoutMs / 1000)}s）：${expression}${last ? ' / ' + last.message : ''}`);
  }

  /** 页面纯文本 */
  text() { return this.eval('document.body ? document.body.innerText : ""', { awaitPromise: false }); }

  close() { try { this.ws.close(); } catch {} }
}

/** 在页面里按可见文字点按钮（不依赖 class，抗改版；自动下钻到最内层命中） */
export function clickByTextExpr(patternSource) {
  return `(() => {
    const re = new RegExp(${JSON.stringify(patternSource)});
    const norm = (s) => (s || '').replace(/\\s+/g, '').trim();
    const vis = (el) => {
      const r = el.getBoundingClientRect();
      return r.width > 2 && r.height > 2 && r.bottom > -3000 && r.top < 6000;
    };
    const all = [...document.querySelectorAll('button, a, [role="button"], input[type="submit"], input[type="button"], label, span, div, li, p, td')]
      .filter((el) => !el.disabled && vis(el));
    const hits = all.filter((el) => {
      const t = norm(el.innerText || el.value || '');
      return t && t.length <= 40 && re.test(t);
    });
    if (!hits.length) return { ok: false, reason: '没有元素文字匹配' };
    const inner = hits.filter((el) => !hits.some((o) => o !== el && el.contains(o)));
    const pool = inner.length ? inner : hits;
    const isBtn = (el) => {
      const t = (el.tagName || '').toUpperCase();
      return t === 'BUTTON' || t === 'A' || t === 'INPUT' || el.getAttribute('role') === 'button';
    };
    const rank = (el) => (isBtn(el) ? 0 : 1000) + norm(el.innerText || el.value || '').length;
    pool.sort((a, b) => rank(a) - rank(b));
    const hit = pool[0];
    hit.scrollIntoView({ block: 'center' });
    try {
      hit.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true }));
      hit.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
      hit.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true }));
      hit.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true }));
    } catch (e) {}
    hit.click();
    return { ok: true, text: norm(hit.innerText || hit.value || ''), tag: hit.tagName, candidates: pool.length };
  })()`;
}

/** 找到页面里主输入框并注入文本（兼容 React 受控组件） */
export function fillMainInputExpr(text, prefer = 'textarea, [contenteditable="true"]') {
  return `(() => {
    const text = ${JSON.stringify(text)};
    const box = [...document.querySelectorAll(${JSON.stringify(prefer)})]
      .map((el) => ({ el, r: el.getBoundingClientRect() }))
      .filter((x) => x.r.width > 120 && x.r.height > 40 && x.el.offsetParent !== null)
      .sort((a, b) => (b.r.width * b.r.height) - (a.r.width * a.r.height))[0];
    if (!box) return { ok: false, reason: '页面上没找到大输入框' };
    const el = box.el;
    el.scrollIntoView({ block: 'center' });
    el.focus();
    if (el.isContentEditable) {
      el.innerText = text;
      el.dispatchEvent(new InputEvent('input', { bubbles: true, data: text }));
    } else {
      const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
      if (setter) setter.call(el, text); else el.value = text;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    }
    return { ok: true, chars: text.length, tag: el.tagName, valueLen: (el.value || el.innerText || '').length };
  })()`;
}

/** 抓页面上所有百分比数字（用来读报告结果） */
export function readPercentsExpr() {
  return `(() => {
    const txt = document.body ? document.body.innerText : '';
    const out = [];
    const re = /([\\u4e00-\\u9fffA-Za-z\\s]{0,18}?)\\s*[:：]?\\s*([\\d.]+)\\s*%/g;
    let m;
    while ((m = re.exec(txt))) {
      const label = m[1].trim();
      const v = Number(m[2]);
      if (Number.isFinite(v) && v <= 100) out.push({ label, value: v });
      if (out.length > 120) break;
    }
    return { title: document.title, url: location.href, list: out };
  })()`;
}
