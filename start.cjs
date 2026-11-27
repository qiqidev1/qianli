#!/usr/bin/env node
'use strict';
/**
 * 阡理 启动器
 *   node start.cjs            启动服务（已在跑则复用）并打开浏览器
 *   node start.cjs --no-browser
 *   node start.cjs --stop     停止后台服务
 *   node start.cjs --status   查看状态
 */
const fs = require('node:fs');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');

const ROOT = __dirname;
const PORT = Number(process.env.QIANLI_PORT || 7788);
const HOST = process.env.QIANLI_HOST || '127.0.0.1';
const URL_BASE = `http://${HOST}:${PORT}`;
const DATA = path.join(ROOT, 'data');
const PID_FILE = path.join(DATA, 'server.pid');
const LOG_FILE = path.join(DATA, 'server.log');
const SERVER = path.join(ROOT, 'server.mjs');

const arg = process.argv[2] || '';
const NO_BROWSER = arg === '--no-browser' || !!process.env.QIANLI_NO_BROWSER;

function log(...a) {
  console.log('[阡理]', ...a);
}

async function healthy(timeout = 900) {
  try {
    const r = await fetch(`${URL_BASE}/api/health`, { signal: AbortSignal.timeout(timeout) });
    if (!r.ok) return null;
    return await r.json();
  } catch {
    return null;
  }
}

function readPid() {
  try {
    const n = Number(fs.readFileSync(PID_FILE, 'utf8').trim());
    return Number.isFinite(n) && n > 0 ? n : 0;
  } catch {
    return 0;
  }
}

function writePid(pid) {
  try {
    fs.mkdirSync(DATA, { recursive: true });
    fs.writeFileSync(PID_FILE, String(pid), 'utf8');
  } catch {}
}

function clearPid() {
  try {
    fs.unlinkSync(PID_FILE);
  } catch {}
}

function alive(pid) {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function openBrowser(url) {
  try {
    const p = spawn('cmd', ['/c', 'start', '', url], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    });
    p.unref();
  } catch (e) {
    log('打开浏览器失败，请手动访问：' + url);
  }
}

function pidOnPort() {
  const r = spawnSync('cmd', ['/c', `netstat -ano | findstr :${PORT} | findstr LISTENING`], {
    encoding: 'utf8',
    windowsHide: true,
  });
  const out = (r.stdout || '').trim();
  if (!out) return 0;
  const m = out.split(/\r?\n/)[0].trim().split(/\s+/).pop();
  const n = Number(m);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function killPid(pid) {
  if (!pid) return false;
  try {
    process.kill(pid);
    return true;
  } catch {}
  const r = spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true });
  return r.status === 0;
}

async function stopServer() {
  let pid = readPid();
  if (!alive(pid)) {
    // 不是本启动器拉起的：按监听端口找
    const p2 = pidOnPort();
    if (p2 && (await healthy())) pid = p2;
  }
  const h = { stopped: false, pid };
  if (alive(pid)) h.stopped = killPid(pid);
  clearPid();
  return h;
}

async function startServer() {
  fs.mkdirSync(DATA, { recursive: true });
  const fd = fs.openSync(LOG_FILE, 'a');
  fs.writeSync(fd, `\n===== ${new Date().toLocaleString()} 启动 ${SERVER} @ ${URL_BASE} =====\n`);
  const child = spawn(process.execPath, [SERVER], {
    cwd: ROOT,
    detached: true,
    stdio: ['ignore', fd, fd],
    windowsHide: true,
    env: { ...process.env, QIANLI_PORT: String(PORT), QIANLI_HOST: HOST },
  });
  child.unref();
  writePid(child.pid);
  return child.pid;
}

async function main() {
  if (arg === '--stop' || arg === '-s') {
    const r = await stopServer();
    log(r.stopped ? `已停止（pid ${r.pid}）` : '没有在运行的服务');
    return;
  }

  const h0 = await healthy();
  if (arg === '--status') {
    log(h0 ? `运行中 · ${URL_BASE} · 端口 ${PORT}` : '未运行');
    if (h0) log(JSON.stringify(h0));
    return;
  }

  if (h0) {
    log(`服务已在运行 → ${URL_BASE}`);
    if (!NO_BROWSER) openBrowser(URL_BASE);
    return;
  }

  // 端口被别的程序占了？
  const busy = spawnSync('cmd', ['/c', `netstat -ano | findstr LISTENING | findstr :${PORT}`], {
    encoding: 'utf8',
    windowsHide: true,
  });
  if (busy.status === 0 && /LISTENING/.test(busy.stdout || '')) {
    log(`端口 ${PORT} 被占用，但 /api/health 无响应。请检查是否被其他程序占用，或用 QIANLI_PORT 换端口。`);
    process.exitCode = 2;
    return;
  }

  log('正在启动服务……');
  const pid = await startServer();
  let ok = null;
  for (let i = 0; i < 60; i++) {
    await new Promise((r) => setTimeout(r, 250));
    ok = await healthy(600);
    if (ok) break;
  }
  if (!ok) {
    log('启动超时，请查看日志：' + LOG_FILE);
    process.exitCode = 3;
    return;
  }
  log(`已就绪（pid ${pid}）→ ${URL_BASE}`);
  log('日志：' + LOG_FILE);
  if (!NO_BROWSER) openBrowser(URL_BASE);
}

main().catch((e) => {
  console.error('[阡理] 启动失败：', e && e.message ? e.message : e);
  process.exitCode = 1;
});
