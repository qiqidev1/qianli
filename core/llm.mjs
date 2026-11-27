/**
 * 阡理 · 大模型客户端（OpenAI 兼容协议）
 * 支持：DeepSeek / 通义 / 智谱 / Kimi / 任意 OpenAI 兼容端点 / 本地 Ollama(/v1)
 * 无 SDK、无依赖，只用全局 fetch。
 */

import fs from 'node:fs';
import path from 'node:path';

const DATA_DIR = path.resolve(import.meta.dirname, '..', 'data');
const CFG_FILE = path.join(DATA_DIR, 'config.json');

const DEFAULTS = {
  baseUrl: 'https://api.deepseek.com/v1',
  model: 'deepseek-reasoner',
  apiKey: '',
  temperature: 1.0,
  timeoutMs: 120000,
};

const PRESETS = [
  { id: 'deepseek', name: 'DeepSeek 推理（最深）', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-reasoner' },
  { id: 'deepseek-chat', name: 'DeepSeek 对话（快）', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
  { id: 'qwen', name: '通义千问（DashScope 兼容）', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen-plus' },
  { id: 'zhipu', name: '智谱 GLM', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', model: 'glm-4-plus' },
  { id: 'moonshot', name: 'Kimi', baseUrl: 'https://api.moonshot.cn/v1', model: 'moonshot-v1-8k' },
  { id: 'ollama', name: '本地 Ollama', baseUrl: 'http://127.0.0.1:11434/v1', model: 'qwen2.5:14b' },
];

function readFileJSON(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

export function getConfig() {
  const disk = readFileJSON(CFG_FILE, {});
  const llm = { ...DEFAULTS, ...(disk.llm || {}) };
  // 环境变量优先级最高
  if (process.env.QIANLI_API_KEY) llm.apiKey = process.env.QIANLI_API_KEY;
  if (process.env.DEEPSEEK_API_KEY && !llm.apiKey) llm.apiKey = process.env.DEEPSEEK_API_KEY;
  if (process.env.QIANLI_BASE_URL) llm.baseUrl = process.env.QIANLI_BASE_URL;
  if (process.env.QIANLI_MODEL) llm.model = process.env.QIANLI_MODEL;
  return llm;
}

export function saveConfig(patch = {}) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const disk = readFileJSON(CFG_FILE, {});
  const next = { ...disk };
  if (patch.llm) next.llm = { ...(disk.llm || {}), ...patch.llm };
  if (patch.ui) next.ui = { ...(disk.ui || {}), ...patch.ui };
  if (patch.corpus) next.corpus = patch.corpus;
  fs.writeFileSync(CFG_FILE, JSON.stringify(next, null, 2), 'utf8');
  return next;
}

export function publicConfig() {
  const c = getConfig();
  return {
    ...c,
    apiKey: c.apiKey ? c.apiKey.slice(0, 4) + '***' + c.apiKey.slice(-4) : '',
    hasKey: !!c.apiKey,
    presets: PRESETS,
  };
}

/**
 * 调用 chat/completions
 * @param {Array<{role:string,content:string}>} messages
 * @param {{temperature?:number, maxTokens?:number, json?:boolean, timeoutMs?:number, model?:string}} opt
 */
export async function chat(messages, opt = {}) {
  const cfg = getConfig();
  if (!cfg.apiKey && !/^http:\/\/(127\.0\.0\.1|localhost)/.test(cfg.baseUrl)) {
    return { ok: false, error: '未配置 API Key（可在「设置」里填写，或设环境变量 QIANLI_API_KEY）', code: 'NO_KEY' };
  }
  const url = cfg.baseUrl.replace(/\/+$/, '') + '/chat/completions';
  const body = {
    model: opt.model || cfg.model,
    messages,
    temperature: opt.temperature ?? cfg.temperature ?? 1.0,
    max_tokens: opt.maxTokens ?? 2048,
    stream: false,
  };
  if (opt.json) body.response_format = { type: 'json_object' };

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), opt.timeoutMs || cfg.timeoutMs || 120000);
  const t0 = Date.now();
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${cfg.apiKey || 'sk-local'}`,
      },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
    const raw = await res.text();
    if (!res.ok) {
      let msg = raw.slice(0, 400);
      try { msg = JSON.parse(raw)?.error?.message || msg; } catch { /* noop */ }
      return { ok: false, error: `HTTP ${res.status}：${msg}`, code: 'HTTP' };
    }
    let data;
    try { data = JSON.parse(raw); } catch { return { ok: false, error: '返回不是合法 JSON', code: 'PARSE' }; }
    const text = data?.choices?.[0]?.message?.content ?? '';
    if (!text) return { ok: false, error: '模型返回空内容', code: 'EMPTY' };
    return { ok: true, text, usage: data.usage || null, ms: Date.now() - t0 };
  } catch (e) {
    if (e.name === 'AbortError') return { ok: false, error: `请求超时（>${(opt.timeoutMs || cfg.timeoutMs) / 1000}s）`, code: 'TIMEOUT' };
    return { ok: false, error: String(e.message || e), code: 'NET' };
  } finally {
    clearTimeout(timer);
  }
}

/** 连通性自检 */
export async function probe() {
  const r = await chat(
    [{ role: 'user', content: '只回复两个字：可用' }],
    { maxTokens: 16, temperature: 0, timeoutMs: 20000 }
  );
  return r.ok ? { ok: true, ms: r.ms, model: getConfig().model } : r;
}
