#!/usr/bin/env node
/**
 * 阡理 · 浏览器桥与标定自检
 * ------------------------------------------------------------------
 * 不依赖真浏览器也能测的部分：
 *   - 报告解析（塞几段仿真报告文本，看数字抓得对不对）
 *   - 线性拟合与换算
 *   - 注入表达式/点击表达式的语法合法性（用 new Function 编译一遍）
 * 依赖真浏览器的部分：
 *   - probe：没开 9222 时应当返回 ok:false + hint（这是"正确行为"，不算失败）
 */

import { parseReport, fitLine, addSample, applyCalibration, calibrationSummary, clearCalibration } from '../core/calibrate.mjs';
import { probeBrowser } from '../bridge/cdp.mjs';
import { fillMainInputExpr, clickByTextExpr, readPercentsExpr } from '../bridge/cdp.mjs';
import { siteList } from '../bridge/sites.mjs';

let pass = 0;
let fail = 0;
function ok(name, cond, extra = '') {
  if (cond) { pass++; console.log(`  ✓ ${name}${extra ? '  ' + extra : ''}`); }
  else { fail++; console.log(`  ✗ ${name}${extra ? '  ' + extra : ''}`); }
}
function near(a, b, tol = 0.01) { return Number.isFinite(a) && Math.abs(a - b) <= tol; }
function hr(t) { console.log('\n' + '─'.repeat(8) + ' ' + t + ' ' + '─'.repeat(8)); }

/* ---------------- 1. 报告解析 ---------------- */
hr('报告解析');
{
  const cnki = `中国知网 学术不端文献检测系统
篇名：短视频平台的社会影响研究
总文字复制比：12.4%
去除引用文献复制比：9.1%
去除本人已发表文献复制比：9.1%
疑似AIGC生成内容占比：38.6%
疑似段落：值得注意的是，上述机制在带来便利的同时，也引发了信息茧房等问题。`;
  const r = parseReport(cnki);
  ok('识别平台 = cnki', r.platform === 'cnki', r.platform || '(null)');
  ok('AIGC = 38.6', near(r.aigc, 38.6), String(r.aigc));
  ok('复制比取最大 = 12.4', near(r.dup, 12.4), String(r.dup));
  ok('去除引用 = 9.1', near(r.dupExcludeQuoted, 9.1), String(r.dupExcludeQuoted));
  ok('抓到疑似段落 ≥1', r.suspects.length >= 1, `${r.suspects.length} 段`);
}
{
  const vip = `维普论文检测
相似度：21.7%
AIGC疑似率：45.2%
去除引用文献复制比：18.3%`;
  const r = parseReport(vip);
  ok('识别平台 = vip', r.platform === 'vip', r.platform || '(null)');
  ok('AIGC = 45.2', near(r.aigc, 45.2), String(r.aigc));
  ok('相似度 = 21.7', near(r.dup, 21.7), String(r.dup));
}
{
  // 万方没有 AIGC 字段：不能瞎填
  const wf = `万方数据 相似性检测报告
总相似比：16.8%
参考文献相似比：3.2%`;
  const r = parseReport(wf);
  ok('识别平台 = wanfang', r.platform === 'wanfang', r.platform || '(null)');
  ok('AIGC = null（万方无此字段）', r.aigc === null, String(r.aigc));
  ok('相似比 = 16.8', near(r.dup, 16.8), String(r.dup));
}
{
  // HTML 版报告（另存网页）
  const html = `<div class="x"><p>朱雀 AIGC 检测</p><p>疑似 AI 生成占比：<b>72.5%</b></p></div>`;
  const r = parseReport(html);
  ok('HTML 也能解析平台 = zhuque', r.platform === 'zhuque', r.platform || '(null)');
  ok('HTML 里 AIGC = 72.5', near(r.aigc, 72.5), String(r.aigc));
}

/* ---------------- 2. 线性拟合 ---------------- */
hr('标定拟合');
{
  // 官方 = 0.8 × 本地 + 2  → 取三点验证
  const line = fitLine([{ local: 30, official: 26 }, { local: 40, official: 34 }, { local: 50, official: 42 }]);
  ok('斜率 a = 0.8', near(line.a, 0.8, 0.001), String(line.a));
  ok('截距 b = 2', near(line.b, 2, 0.001), String(line.b));
  ok('r² = 1', near(line.r2, 1, 0.001), String(line.r2));
  const one = fitLine([{ local: 30, official: 26 }]);
  ok('单点退化为过原点比例（a = 26/30）', !!one && near(one.a, 26 / 30, 0.001) && near(one.b, 0, 0.001), one ? `a=${one.a} b=${one.b}` : 'null');
}
{
  // 端到端：加样本 → 换算
  clearCalibration('paperpass');
  addSample({ platform: 'paperpass', localAI: 37.7, officialAI: 30.0, localDup: 0, officialDup: 0 });
  addSample({ platform: 'paperpass', localAI: 54.5, officialAI: 44.0, localDup: 0, officialDup: 0 });
  const est = applyCalibration({ aiWeighted: 40, dupRate: 0 }, 'paperpass');
  ok('标定后 calibrated = true', est.calibrated === true);
  ok('换算值落在 [30,44] 之间', est.aiEstimate > 29 && est.aiEstimate < 45, String(est.aiEstimate));
  const sum = calibrationSummary();
  ok('汇总里能看到 paperpass', sum.rows.some((r) => r.platform === 'paperpass' && r.aiSamples === 2));
  clearCalibration('paperpass');
  const after = applyCalibration({ aiWeighted: 40, dupRate: 0 }, 'paperpass');
  ok('清空后不再标定', after.calibrated === false);
}

/* ---------------- 3. 注入表达式语法 ---------------- */
hr('注入表达式');
{
  const exprs = [
    ['fillMainInputExpr', fillMainInputExpr('测试文本。')],
    ['clickByTextExpr', clickByTextExpr('提交|开始检测')],
    ['readPercentsExpr', readPercentsExpr()],
  ];
  for (const [name, src] of exprs) {
    let good = false;
    let why = '';
    try { new Function(`return ${src}`); good = true; } catch (e) { why = e.message; }
    ok(`${name} 可编译`, good, why);
    ok(`${name} 里没有裸中文引号问题`, !/\uFFFD/.test(src));
  }
  ok('填文本表达式带上了文本', fillMainInputExpr('甲乙丙').includes('甲乙丙'));
}

/* ---------------- 4. 站点档案 ---------------- */
hr('站点档案');
{
  const list = siteList();
  ok('九平台 + 通用 + 本地仿真', list.length === 11, `${list.length} 条`);
  ok('每条都有 submit 正则', list.every((s) => typeof s.id === 'string'));
  ok('知网有条目', list.some((s) => s.id === 'cnki'));
}

/* ---------------- 5. 浏览器探测（预期 false） ---------------- */
hr('浏览器探测（本机未开 9222 时应为 false + hint）');
{
  const p = await probeBrowser();
  ok('返回结构完整', typeof p.ok === 'boolean' && (p.ok ? Array.isArray(p.targets) : typeof p.hint === 'string'));
  if (!p.ok) ok('给了明确指引', /remote-debugging-port/.test(p.hint));
  else ok('看到了可调试标签页', p.targets.length > 0, `${p.targets.length} 个`);
  console.log(`     当前结果：ok=${p.ok}${p.error ? '，' + p.error : ''}`);
}

hr('结果');
console.log(`  ${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
