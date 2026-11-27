/**
 * 阡理 · 平台站点档案（浏览器桥用）
 * ------------------------------------------------------------------
 * 说明：
 *   - url 只给入口，具体提交页在登录之后，阡理不猜你的账号路径，进入页面后由你确认；
 *   - submit 用"按钮文字"匹配而不是 CSS class，因为平台前端一改版 class 就变；
 *   - 各平台的字段名（复制比 / 相似度 / 疑似率）不同，result 里给的是用来识别报告页的正则；
 *   - 这些 URL 与文案随时可能被平台改掉，**使用前请自己核一遍**（标了 待核 的就是没核对过）。
 */

export const SITES = {
  cnki: {
    id: 'cnki',
    name: '知网',
    url: 'https://check.cnki.net/',
    verify: '待核',
    domain: /cnki\.net/i,
    submit: '提交|开始检测|立即检测|上传并检测|确认提交',
    result: '复制比|相似度|文字重合|疑似|AIGC|学术不端',
    notes: [
      '知网个人查重按篇计费，提交即扣费；先确认余额与篇数',
      '报告页有时是 PDF 预览，此时页面上读不到百分比，需要下载报告再用「报告解析」导入',
    ],
  },
  vip: {
    id: 'vip',
    name: '维普',
    url: 'https://vpcs.fanyu.com/',
    verify: '待核',
    domain: /fanyu\.com|cqvip\.com/i,
    submit: '提交|开始检测|立即检测|检测',
    result: '相似度|复制比|AIGC|疑似',
    notes: ['维普报告页通常是网页版，能直接读到总相似比与 AIGC 疑似率'],
  },
  wanfang: {
    id: 'wanfang',
    name: '万方',
    url: 'https://check.wanfangdata.com.cn/',
    verify: '待核',
    domain: /wanfangdata\.com\.cn/i,
    submit: '提交|开始检测|检测',
    result: '相似比|相似度|重复率|疑似',
    notes: ['万方以相似比为主，AIGC 字段可能不存在，读不到是正常的'],
  },
  gezi: {
    id: 'gezi',
    name: '格子达',
    url: 'https://www.gezida.com/',
    verify: '待核',
    domain: /gezida\.com/i,
    submit: '提交|开始检测|立即检测',
    result: '相似度|重复率|AIGC|疑似',
    notes: ['格子达多为学校统一采购，个人账号可能没有提交入口'],
  },
  paperpass: {
    id: 'paperpass',
    name: 'PaperPass',
    url: 'https://www.paperpass.com/',
    verify: '待核',
    domain: /paperpass\.com/i,
    submit: '提交|开始检测|立即检测|检测',
    result: '相似度|重复率|AIGC|疑似',
    notes: ['按字数计费，长文提交前先看价格'],
  },
  zhuque: {
    id: 'zhuque',
    name: '朱雀（腾讯 AIGC 检测）',
    url: 'https://matrix.tencent.com/ai-detect/',
    verify: '待核',
    domain: /tencent\.com|matrix\./i,
    submit: '检测|开始检测|立即检测|提交',
    result: '疑似|AI|生成|%',
    notes: ['朱雀是纯 AIGC 检测，没有重复率；适合用来校准 AI 分'],
  },
  daya: {
    id: 'daya',
    name: '大雅',
    url: 'https://daya.jituanyun.com/',
    verify: '待核',
    domain: /jituanyun\.com|daya/i,
    submit: '提交|开始检测|检测',
    result: '相似度|重复率|疑似',
    notes: [],
  },
  bigan: {
    id: 'bigan',
    name: '笔杆网',
    url: 'https://www.bigan.net/',
    verify: '待核',
    domain: /bigan\.net/i,
    submit: '提交|开始检测|检测',
    result: '相似度|重复率|AIGC|疑似',
    notes: [],
  },
  huachen: {
    id: 'huachen',
    name: '华辰',
    url: '',
    verify: '待核实（入口不确定）',
    domain: /huachen/i,
    submit: '提交|开始检测|检测',
    result: '相似度|重复率|疑似',
    notes: ['入口不公开，多为高校/机构内部系统，个人通常无法直接提交'],
  },
  mock: {
    id: 'mock',
    name: '本地仿真页（演练用）',
    url: 'file:///<阡理目录>/test/fake-platform.html',
    verify: '本地自带',
    domain: /fake-platform\.html/i,
    submit: '开始检测|立即检测',
    result: '复制比|AIGC|检测完成',
    notes: [
      '阡理自带的演练页，用来验证「填充 → 提交 → 读数字」整条链路，不联网、不花钱',
      '建议先用它跑通，再去真平台（真平台提交会扣费）',
    ],
  },
};

/** 通用档案：用户没说平台、或平台选择器全变时用 */
export const GENERIC = {
  id: 'generic',
  name: '当前窗口（通用）',
  url: '',
  verify: '通用',
  domain: /.*/,
  submit: '提交|开始检测|立即检测|上传|检测',
  result: '相似度|复制比|重复率|疑似|AIGC|%',
  notes: [
    '不指定平台时：阡理只往当前标签页里最大的输入框粘贴文本，按钮靠文字模糊匹配',
    '如果你手动点过提交，阡理能读结果；但更稳的做法是让阡理粘完、你自己点',
  ],
};

export function getSite(id) {
  return SITES[id] || GENERIC;
}

export function siteList() {
  return [...Object.values(SITES), GENERIC].map((s) => ({
    id: s.id,
    name: s.name,
    url: s.url,
    verify: s.verify,
    notes: s.notes,
  }));
}
