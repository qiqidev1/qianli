/**
 * 阡理 · 文档取文（不依赖第三方库）
 * 支持 docx / pptx / xlsx / txt / md / csv / json
 * 做法：读 ZIP 中央目录 → 挑需要的 xml → inflateRaw → 去标签取文字
 */
import zlib from 'node:zlib';

function readZip(buf) {
  const files = new Map();
  // 找 End of Central Directory
  let eocd = -1;
  for (let i = buf.length - 22; i >= 0 && i > buf.length - 66000; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('不是有效的 zip / Office 文件');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) break;
    const method = buf.readUInt16LE(p + 10);
    const compSize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const cmtLen = buf.readUInt16LE(p + 32);
    const localOff = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
    // 本地头长度
    const lnameLen = buf.readUInt16LE(localOff + 26);
    const lextraLen = buf.readUInt16LE(localOff + 28);
    const dataStart = localOff + 30 + lnameLen + lextraLen;
    const raw = buf.subarray(dataStart, dataStart + compSize);
    let data = Buffer.alloc(0);
    try {
      data = method === 0 ? raw : zlib.inflateRawSync(raw);
    } catch { data = Buffer.alloc(0); }
    files.set(name, { data, method });
    p += 46 + nameLen + extraLen + cmtLen;
  }
  return files;
}

const decodeEntities = (t) => t
  .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCodePoint(parseInt(h, 16)))
  .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)));

const stripTags = (xml) => decodeEntities(String(xml)
  .replace(/<w:p[ >][^]*?<\/w:p>/g, (m) => m + '\n')
  .replace(/<a:p>/g, '\n')
  .replace(/<[^>]+>/g, '')
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
  .replace(/&quot;/g, '"').replace(/&apos;/g, "'")
  .replace(/\r/g, '')
  .replace(/[ \t]+/g, ' ')
  .replace(/\n{3,}/g, '\n\n')
  .trim());

export function extractText(name, buf) {
  const lower = String(name || '').toLowerCase();
  if (/\.(txt|md|csv|json|log)$/.test(lower)) return buf.toString('utf8');

  const files = readZip(buf);
  const pick = (re) => [...files.entries()].filter(([n]) => re.test(n)).map(([, v]) => v.data);

  if (/\.docx$/.test(lower)) {
    const main = files.get('word/document.xml');
    if (!main) throw new Error('docx 里没有 word/document.xml');
    return stripTags(main.data.toString('utf8'));
  }
  if (/\.pptx$/.test(lower)) {
    const slides = pick(/^ppt\/slides\/slide\d+\.xml$/).map((d) => stripTags(d.toString('utf8')));
    return slides.filter(Boolean).join('\n\n');
  }
  if (/\.xlsx$/.test(lower)) {
    const shared = files.get('xl/sharedStrings.xml');
    const list = shared ? [...decodeEntities(shared.data.toString('utf8')).matchAll(/<t[^>]*>([^<]*)<\/t>/g)].map((m) => m[1]) : [];
    const sheets = pick(/^xl\/worksheets\/sheet\d+\.xml$/).map((d) => d.toString('utf8'));
    const rows = [];
    for (const sh of sheets) {
      for (const m of sh.matchAll(/<row[^>]*>([^]*?)<\/row>/g)) {
        const cells = [...m[1].matchAll(/<c[^>]*?(?:t="(\w+)")?[^>]*>([^]*?)<\/c>/g)].map((cm) => {
          const type = cm[1];
          const inner = cm[2];
          const v = (inner.match(/<v>([^<]*)<\/v>/) || [, ''])[1];
          if (type === 's') return list[Number(v)] ?? '';
          const is = (inner.match(/<t[^>]*>([^<]*)<\/t>/) || [, ''])[1];
          return decodeEntities(is || v);
        }).filter((x) => x !== '');
        if (cells.length) rows.push(cells.join('\t'));
      }
    }
    return rows.join('\n');
  }
  if (/\.(doc|ppt|xls)$/.test(lower)) {
    throw new Error('老版 Office（doc/ppt/xls）请先另存为 docx/pptx/xlsx');
  }
  // 兜底：把所有 xml 拼起来
  return pick(/\.xml$/).map((d) => stripTags(d.toString('utf8'))).filter(Boolean).join('\n');
}
