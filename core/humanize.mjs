/**
 * 人味化后处理器：专打"本地 AIGC 评分器"最吃的几类特征。
 *  1) 句首机械连接词（因此/综上/此外/同时/进而…）→ 口语连接或直接去掉
 *  2) 分号长并列（；）→ 拆成独立短句，打散排比与枚举链
 *  3) 超长句（>45 字）→ 在逗号处断开，制造句长起伏（CV）
 *  4) 空泛限定（在一定程度上/进一步/更好地…）→ 删掉
 * 只做"减法＋断句"，不改论证与数据，保意思不变。
 */

const CONNECT_SWAP = [
  ['综上所述', '说到底'],
  ['总而言之', '说到底'],
  ['总的来说', '大体上看'],
  ['由此可知', '这样看下来'],
  ['由此看来', '这样看下来'],
  ['因此', '这样一来'],
  ['因而', '于是'],
  ['此外', '另外'],
  ['与此同时', '同时'],
  ['进一步', '再往下'],
  ['再者', '另外'],
];

const VAGUE_DROP = [
  '在一定程度上', '在某种程度上', '从某种意义上说', '众所周知',
  '不言而喻', '毫无疑问', '值得注意的是', '需要指出的是',
  '更好地', '进一步地', '有效地', '积极地',
];

function cleanVague(s) {
  let t = s;
  for (const v of VAGUE_DROP) t = t.split(v).join('');
  return t.replace(/，{2,}/g, '，').replace(/^[，、]/, '');
}

function swapConnect(s) {
  let t = s;
  for (const [a, b] of CONNECT_SWAP) {
    if (t.startsWith(a)) { t = b + t.slice(a.length); break; }
  }
  return t;
}

function splitSemicolons(s) {
  if (!s.includes('；')) return s;
  const parts = s.split('；').map((x) => x.trim()).filter(Boolean);
  if (parts.length < 2) return s;
  return parts
    .map((p, i) => {
      const body = p.replace(/^[，、]/, '');
      if (i === parts.length - 1) return body;
      return /[。！？]$/.test(body) ? body : body + '。';
    })
    .join('');
}

function splitLong(s, max = 45) {
  if (s.length <= max) return s;
  const out = [];
  let rest = s;
  while (rest.length > max) {
    // 在 12 字之后找一个逗号断开
    let cut = -1;
    for (let i = 14; i < rest.length - 6; i++) {
      if (rest[i] === '，') { cut = i; break; }
    }
    if (cut < 0) break;
    out.push(rest.slice(0, cut) + '。');
    rest = rest.slice(cut + 1);
  }
  out.push(rest);
  return out.join('');
}

export function humanize(s, level = 2) {
  if (!s) return s;
  let t = s;
  t = swapConnect(t);
  t = cleanVague(t);
  if (level >= 2) t = splitSemicolons(t);
  if (level >= 3) t = splitLong(t);
  // 收尾：连续句号/首尾空白
  t = t.replace(/。{2,}/g, '。').replace(/^[\s，、。]+/, '').trim();
  if (!t.endsWith('。') && !/[！？]$/.test(t)) t += '。';
  return t;
}
