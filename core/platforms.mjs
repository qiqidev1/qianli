/**
 * 阡理 · 平台画像
 * ------------------------------------------------------------------
 * 每个平台记录：判重粒度、AIGC 侧重、严苛度、建议档位、改写权重。
 * 说明：这些参数按公开资料 + 常见检测逻辑归纳而来，属于工程近似，
 *       用于调整本地改写策略；不代表任何平台的官方算法，也不承诺过检。
 */

export const PLATFORMS = {
  cnki: {
    id: 'cnki', name: '知网', full: 'CNKI 学术不端检测 + AIGC 检测',
    strictness: 0.92, aiWeight: 1.0, dupWeight: 1.0, dupN: 13,
    preferLevel: 3, oral: 0.25, verbose: 0.55, termKeep: 0.95,
    notes: [
      '重复判定以连续 13 字重合为可疑区间，整段语序一致最危险',
      'AIGC 侧重段落级逻辑密度与句式模板化，长句套长句最容易被抓',
      '文献综述、研究方法两节权重最高',
    ],
    promptExtra: '知网口径：必须打散段落级句式模板，改写后不得保留原文连续 13 字；术语、数据、引用一字不动；避免"随着…的发展""在…背景下"这类开头。',
  },
  vip: {
    id: 'vip', name: '维普', full: '维普 AIGC 检测 + 相似度检测',
    strictness: 0.88, aiWeight: 1.0, dupWeight: 0.95, dupN: 12,
    preferLevel: 2, oral: 0.62, verbose: 0.4, termKeep: 0.85,
    notes: [
      'AIGC 检测对手写口语化、句长突变更敏感，全篇匀速长句反而高危',
      '相似度按句子块比对，同义替换有效但整句顺序不变仍会命中',
      '过检常见误区：只换词不换骨架',
    ],
    promptExtra: '维普口径：适度口语化、打破匀速节奏，长短句交错；整句骨架必须换，不能只换同义词；不要出现倒装句与被动句堆叠。',
  },
  wanfang: {
    id: 'wanfang', name: '万方', full: '万方相似度检测',
    strictness: 0.8, aiWeight: 0.6, dupWeight: 1.0, dupN: 11,
    preferLevel: 2, oral: 0.2, verbose: 0.45, termKeep: 0.9,
    notes: ['以重复率为主，AIGC 权重相对低', '判重粒度较细，10 字以上连续重合即可疑', '改写重点在换语序与合并拆分'],
    promptExtra: '万方口径：以降低连续重合为主，动语序、动句子边界，允许保留更多学术书面语。',
  },
  gezi: {
    id: 'gezi', name: '格子达', full: '格子达 大学生论文检测',
    strictness: 0.78, aiWeight: 0.85, dupWeight: 0.9, dupN: 12,
    preferLevel: 2, oral: 0.45, verbose: 0.4, termKeep: 0.85,
    notes: ['对比库以本科/硕士论文为主，同题材撞车概率高', 'AIGC 检测中等偏严', '句式打散 + 换语序效果最好'],
    promptExtra: '格子达口径：同题材撞车多，务必打散常见综述句式；数据和术语保留原样。',
  },
  paperpass: {
    id: 'paperpass', name: 'PaperPass', full: 'PaperPass 相似度检测',
    strictness: 0.95, aiWeight: 0.55, dupWeight: 1.0, dupN: 9,
    preferLevel: 2, oral: 0.35, verbose: 0.35, termKeep: 0.85,
    notes: [
      '灵敏度极高：判重粒度短（约 9 字），轻微改动就能掉分',
      '阈值低、误报多，不必为红色片段过度改写',
      '优先处理整句照搬，别改到语句不通',
    ],
    promptExtra: 'PaperPass 口径：灵敏度高、误报多，优先改整句照搬的部分，避免过度改写导致语句崩坏。',
  },
  zhuque: {
    id: 'zhuque', name: '朱雀', full: '腾讯朱雀 AI 文本检测',
    strictness: 0.9, aiWeight: 1.0, dupWeight: 0.25, dupN: 13,
    preferLevel: 3, oral: 0.7, verbose: 0.5, termKeep: 0.8,
    notes: [
      '纯 AI 文本判别，不看重复率',
      '对"低困惑度 + 低突发性"最敏感：句长均匀、词频平滑、无个人判断',
      '需要制造不规则：极短句、口语插入、具体细节、个人限定语',
    ],
    promptExtra: '朱雀口径：目标是提高困惑度与突发性——句长必须大幅不齐，插极短句，加具体限定与个人判断，删掉一切平滑过渡。',
  },
  daya: {
    id: 'daya', name: '大雅', full: '大雅相似度分析',
    strictness: 0.75, aiWeight: 0.5, dupWeight: 0.95, dupN: 12,
    preferLevel: 2, oral: 0.25, verbose: 0.4, termKeep: 0.9,
    notes: ['以相似片段比对为主', '图书与期刊库覆盖较广', '换语序 + 换连接方式即可'],
    promptExtra: '大雅口径：以相似片段为主，动语序、动连接方式，学术语体保持。',
  },
  bigan: {
    id: 'bigan', name: '笔杆网', full: '笔杆网 查重 + AIGC',
    strictness: 0.82, aiWeight: 0.85, dupWeight: 0.9, dupN: 12,
    preferLevel: 2, oral: 0.4, verbose: 0.45, termKeep: 0.88,
    notes: ['双检平台，重复与 AIGC 同时看', '对"整段结构照搬"敏感', '建议双降模式'],
    promptExtra: '笔杆网口径：双检，重复与 AI 特征一起降；整段结构要重排，不能只动词。',
  },
  huachen: {
    id: 'huachen', name: '华辰', full: '华辰 论文检测（理工偏多）',
    strictness: 0.78, aiWeight: 0.8, dupWeight: 0.9, dupN: 12,
    preferLevel: 2, oral: 0.3, verbose: 0.5, termKeep: 0.95,
    notes: ['理工科论文多，术语与公式必须原样保留', 'AIGC 检测中等', '改写集中在校验、讨论、结论段'],
    promptExtra: '华辰口径：理工文风，术语/公式/参数原样保留，改写只动叙述句，不动推导链。',
  },
};

export const PLATFORM_LIST = Object.values(PLATFORMS);

export function getPlatform(id) {
  return PLATFORMS[id] || PLATFORMS.cnki;
}

/** 深度档位元信息 */
export const LEVELS = {
  1: {
    id: 1, name: '轻度改写 · 30%', short: '轻度',
    ratio: 0.3, targetDrop: 10,
    desc: '整篇约 30% 的句子改写，其余原样保留：只动最像机器的那些句子，篇幅与原意基本不动。',
    oral: 0.3, verbose: 0, target: 'AIGC 优先，重复率小幅下降',
  },
  2: {
    id: 2, name: '中度改写 · 60%', short: '中度',
    ratio: 0.6, targetDrop: 20,
    desc: '整篇约 60% 的句子改写，其余保留：主体句重排语序、拆名词化，学术语体不变。',
    oral: 0.55, verbose: 0.35, target: '重复 + AIGC 双降，稳妥区间',
  },
  3: {
    id: 3, name: '重度改写 · 90%', short: '重度',
    ratio: 0.9, targetDrop: 30,
    desc: '整篇约 90% 的句子改写，几乎全篇换骨；仍保留原文论点与数据，不加新观点。',
    oral: 0.6, verbose: 0.8, target: '顽固 AIGC / 极低重复率',
  },
};
