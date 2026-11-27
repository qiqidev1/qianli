/**
 * 阡理 · 本地对比库
 * 把用户导入的参考文献/往届论文/自有稿件建成「连续 13 字」指纹库，
 * 用 FNV-1a 32 位哈希压缩存储（撞库概率 1/2^32，工程上够用）。
 * 用途：模拟查重的"连续重合"判定，让红标有据可依。
 */

import fs from 'node:fs';
import path from 'node:path';
import { ngrams, fnv1a } from './text.mjs';

const DATA_DIR = path.resolve(import.meta.dirname, '..', 'data');
const CORPUS_DIR = path.join(DATA_DIR, 'corpus');
const META_FILE = path.join(DATA_DIR, 'corpus.json');

function ensureDirs() {
  fs.mkdirSync(CORPUS_DIR, { recursive: true });
}

function readJSON(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

export function listDocs() {
  return readJSON(META_FILE, { docs: [] }).docs || [];
}

/**
 * 新增一篇文档到库
 * @returns {{id:string, grams:number, chars:number}}
 */
export function addDoc(name, text, n = 13) {
  ensureDirs();
  const id = 'd' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const grams = [...new Set(ngrams(text, n).map(fnv1a))];
  const chars = (String(text).match(/[\u4e00-\u9fff]/g) || []).length;
  fs.writeFileSync(path.join(CORPUS_DIR, id + '.json'), JSON.stringify(grams), 'utf8');
  const meta = readJSON(META_FILE, { docs: [] });
  meta.docs = meta.docs || [];
  meta.docs.push({ id, name: String(name || '未命名').slice(0, 80), grams: grams.length, chars, n, at: Date.now() });
  fs.writeFileSync(META_FILE, JSON.stringify(meta, null, 2), 'utf8');
  cache = null;
  return { id, grams: grams.length, chars };
}

export function removeDoc(id) {
  ensureDirs();
  const meta = readJSON(META_FILE, { docs: [] });
  meta.docs = (meta.docs || []).filter((d) => d.id !== id);
  fs.writeFileSync(META_FILE, JSON.stringify(meta, null, 2), 'utf8');
  try { fs.unlinkSync(path.join(CORPUS_DIR, id + '.json')); } catch { /* 已删 */ }
  cache = null;
  return { ok: true, docs: meta.docs.length };
}

let cache = null;

/** 载入指纹库（带缓存） */
export function loadIndex() {
  if (cache) return cache;
  const docs = listDocs();
  const set = new Set();
  const src = new Map();
  for (const d of docs) {
    const arr = readJSON(path.join(CORPUS_DIR, d.id + '.json'), []);
    for (const g of arr) {
      set.add(g);
      if (!src.has(g)) src.set(g, d.name);
    }
  }
  cache = { set, src, docs, total: docs.reduce((a, b) => a + (b.chars || 0), 0) };
  return cache;
}

export function corpusStats() {
  const idx = loadIndex();
  return {
    docs: idx.docs.map((d) => ({ id: d.id, name: d.name, chars: d.chars, grams: d.grams })),
    totalChars: idx.total,
    totalGrams: idx.set.size,
  };
}

export { fnv1a };
