/**
 * 阡理 · DOCX 导出（零依赖：手写 ZIP + WordprocessingML）
 * 生成的稿件结构：
 *   H1 标题
 *   统计段（AI 风险 / 重复率 / 改写句数）
 *   逐句对照：原句（高危标红/高亮） → 改写句（绿色，前缀「改：」）
 * 这样导出的 Word 既是成稿，也是可核对的修改记录。
 */

import zlib from 'node:zlib';

// ── CRC32 ──────────────────────────────────────────────────────
const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();

function crc32(buf) {
  let c = -1;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

const DOS_TIME = (() => {
  const d = new Date(2024, 0, 1, 0, 0, 0);
  const time = ((d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() / 2)) & 0xffff;
  const date = (((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate()) & 0xffff;
  return { time, date };
})();

/** 打包 ZIP（deflate） */
export function zip(files) {
  const locals = [];
  const centrals = [];
  let offset = 0;

  for (const f of files) {
    const name = Buffer.from(f.name, 'utf8');
    const data = Buffer.isBuffer(f.data) ? f.data : Buffer.from(String(f.data), 'utf8');
    const comp = zlib.deflateRawSync(data, { level: 9 });
    const crc = crc32(data);

    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(0x0800, 6); // UTF-8 名称
    lh.writeUInt16LE(8, 8);      // deflate
    lh.writeUInt16LE(DOS_TIME.time, 10);
    lh.writeUInt16LE(DOS_TIME.date, 12);
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(comp.length, 18);
    lh.writeUInt32LE(data.length, 22);
    lh.writeUInt16LE(name.length, 26);
    lh.writeUInt16LE(0, 28);
    locals.push(lh, name, comp);

    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(0x0800, 8);
    ch.writeUInt16LE(8, 10);
    ch.writeUInt16LE(DOS_TIME.time, 12);
    ch.writeUInt16LE(DOS_TIME.date, 14);
    ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(comp.length, 20);
    ch.writeUInt32LE(data.length, 24);
    ch.writeUInt16LE(name.length, 28);
    ch.writeUInt16LE(0, 30);
    ch.writeUInt16LE(0, 32);
    ch.writeUInt16LE(0, 34);
    ch.writeUInt16LE(0, 36);
    ch.writeUInt32LE(0, 38);
    ch.writeUInt32LE(offset, 42);
    centrals.push(ch, name);

    offset += lh.length + name.length + comp.length;
  }

  const localBuf = Buffer.concat(locals);
  const centralBuf = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(localBuf.length, 16);
  eocd.writeUInt16LE(0, 20);
  return Buffer.concat([localBuf, centralBuf, eocd]);
}

// ── XML 工具 ───────────────────────────────────────────────────
const escXml = (s) => String(s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&apos;')
  .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');

const FONT = '<w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:eastAsia="宋体" w:cs="Times New Roman"/>';

function run(text, opts = {}) {
  const rpr = [];
  rpr.push(FONT);
  if (opts.bold) rpr.push('<w:b/>');
  if (opts.size) rpr.push(`<w:sz w:val="${opts.size}"/><w:szCs w:val="${opts.size}"/>`);
  if (opts.color) rpr.push(`<w:color w:val="${opts.color}"/>`);
  if (opts.highlight) rpr.push(`<w:highlight w:val="${opts.highlight}"/>`);
  if (opts.strike) rpr.push('<w:strike/>');
  const parts = String(text).split('\n').map((line, i) => (
    (i ? '<w:br/>' : '') + `<w:t xml:space="preserve">${escXml(line)}</w:t>`
  )).join('');
  return `<w:r><w:rPr>${rpr.join('')}</w:rPr>${parts}</w:r>`;
}

function para(runs, opts = {}) {
  const ppr = [];
  if (opts.align) ppr.push(`<w:jc w:val="${opts.align}"/>`);
  if (opts.indent) ppr.push('<w:ind w:firstLine="480"/>');
  if (opts.spaceAfter != null) ppr.push(`<w:spacing w:before="0" w:after="${opts.spaceAfter}" w:line="360" w:lineRule="auto"/>`);
  else ppr.push('<w:spacing w:before="0" w:after="120" w:line="360" w:lineRule="auto"/>');
  if (opts.keepNext) ppr.push('<w:keepNext/>');
  return `<w:p><w:pPr>${ppr.join('')}</w:pPr>${[].concat(runs).join('')}</w:p>`;
}

const LEVEL_STYLE = {
  crit: { color: 'C00000', highlight: 'yellow' },
  high: { color: 'C55A11', highlight: null },
  mid: { color: '7F6000', highlight: null },
  ok: { color: null, highlight: null },
};

/**
 * @param {{title:string, stats:{avgAI:number, dupRate:number, sents:number}, items:Array<{orig:string, out:string, level:string, ai:number, repeat:number}>, mode:'both'|'ai'|'dup', note?:string}} data
 */
export function buildDocx(data) {
  const { title = '阡理导出稿', stats = {}, items = [], note = '' } = data;
  const body = [];

  body.push(para(run(title, { bold: true, size: 36 }), { align: 'center', spaceAfter: 240 }));

  const stamp = new Date().toLocaleString('zh-CN', { hour12: false });
  const statLine = `AI 风险均值 ${stats.avgAI ?? '-'} · 重复率 ${stats.dupRate ?? '-'}% · 句子 ${stats.sents ?? items.length} 句 · ${stamp}`;
  body.push(para(run(statLine, { size: 18, color: '808080' }), { align: 'center', spaceAfter: 120 }));
  if (note) body.push(para(run(note, { size: 18, color: '808080' }), { spaceAfter: 240 }));

  body.push(para(run('正文（红底为高危原句，绿色为改写句，可逐条核对）', { bold: true, size: 24 }), { spaceAfter: 160, keepNext: true }));

  for (const it of items) {
    const st = LEVEL_STYLE[it.level] || LEVEL_STYLE.ok;
    const tag = it.level === 'ok' ? '' : `〔AI ${it.ai}${it.repeat ? ' / 重 ' + it.repeat : ''}〕`;
    body.push(para(
      [run(tag, { size: 16, color: st.color || '808080', bold: !!st.color }), run(it.orig, { color: st.color, highlight: st.highlight })],
      { indent: true }
    ));
    if (it.out && it.out !== it.orig) {
      body.push(para(run('改：' + it.out, { color: '1F7A33' }), { indent: true, spaceAfter: 200 }));
    }
  }

  const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:body>${body.join('')}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1418" w:bottom="1440" w:left="1418" w:header="851" w:footer="992" w:gutter="0"/></w:sectPr></w:body></w:document>`;

  const stylesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:docDefaults><w:rPrDefault><w:rPr>${FONT}<w:sz w:val="24"/><w:szCs w:val="24"/></w:rPr></w:rPrDefault>
<w:pPrDefault><w:pPr><w:spacing w:line="360" w:lineRule="auto"/><w:jc w:val="both"/></w:pPr></w:pPrDefault></w:docDefaults>
<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>
</w:styles>`;

  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>
<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>
</Types>`;

  const rels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>
<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/>
</Relationships>`;

  const docRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`;

  const now = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
  const core = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
<dc:title>${escXml(title)}</dc:title><dc:creator>阡理</dc:creator><cp:lastModifiedBy>阡理</cp:lastModifiedBy>
<dcterms:created xsi:type="dcterms:W3CDTF">${now}</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">${now}</dcterms:modified>
</cp:coreProperties>`;

  const app = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes">
<Application>阡理 Qianli</Application><AppVersion>1.0</AppVersion>
</Properties>`;

  return zip([
    { name: '[Content_Types].xml', data: contentTypes },
    { name: '_rels/.rels', data: rels },
    { name: 'word/document.xml', data: documentXml },
    { name: 'word/styles.xml', data: stylesXml },
    { name: 'word/_rels/document.xml.rels', data: docRels },
    { name: 'docProps/core.xml', data: core },
    { name: 'docProps/app.xml', data: app },
  ]);
}
