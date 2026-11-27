# 阡理 Qianli


![License: MIT](https://img.shields.io/badge/License-MIT-2f7a52) ![Node](https://img.shields.io/badge/Node-%E2%89%A518-3c873a) ![Deps](https://img.shields.io/badge/runtime%20deps-0-blue) ![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-lightgrey)
> 论文降重 · 降 AIGC 的本地工作台。整篇原文对照、逐句给理由、可一键压到底，全程不出本机（除了你自己填的大模型接口）。

阡理是一个跑在自己电脑上的网页应用：左边贴论文，中间逐句改写，右边看诊断。它的目标不是「一键骗过检测」，而是把**为什么像机器写的、怎么改才像人写的**摊开给你看，改完自己判断要不要采纳。

<p align="center"><img src="docs/screenshot.png" width="860" alt="阡理界面"></p>

## 核心特性

- **整篇原文版**：按段落铺开全文，机器腔重的句子只改字色（红=高危、黄=可疑），标红句下面直接挂改写后的句子，不改动原文结构。
- **逐句改写 + 可解释**：每句给出 AI 特征分、保真度、改写步骤（删连接词 ×1 / 拆句 ×1 / 人味化 ×1 / 保留原文·按比例…），支持采纳、换一版、还原。
- **三档力度**：轻度 30% / 中度 60% / 重度 90%，按比例挑「最像机器」的句子动刀，其余原样保留。
- **三种模式**：降 AIGC / 降 AIGC + 改写 / 改写。
- **循环降 AI**：一轮接一轮跑，连续两轮没有明显收益就停，并告诉你停在哪里、为什么停。
- **全模型压到底**：把整篇丢给池子里的每个模型轮着压，每份候选都打分，只留更低的那个；有 90 秒时间上限，超时自动回落到本地规则，不会卡死。
- **本地规则引擎**：不填任何 key 也能跑。词表 + 句法变换 + 人味化，离线、免费、可预期。
- **WPS 文档导入**：docx / pptx / xlsx / txt / md / csv 直接拖进来取正文（自写 ZIP 解析，不依赖第三方库）。
- **导出**：Word 红绿对照、纯文本、一键复制成稿。
- **手机可用**：同一个进程额外监听 7790 端口，iPhone Safari 打开后「添加到主屏幕」，就是一个独立的应用图标。

## 快速开始

需要 Node.js 18 以上，无需安装依赖（零第三方运行时依赖）。

```bash
# 方式一：双击
阡理.bat

# 方式二：命令行
node server.mjs
```

桌面上会以独立窗口打开 `http://127.0.0.1:7788`。不想要窗口、只想起服务，就用 `阡理（静默启动）.vbs`；停止服务双击 `停止阡理.bat`。

## 接入大模型（可选）

不接也能用，只是降幅有限（本地规则大约 15~20% 封顶）。想更狠一点：

1. 复制 `data/config.example.json` 为 `data/config.json`
2. 填上你自己接口的 `baseUrl`、`model`、`apiKey`
3. `llmPool` 里可以放多个模型名，越靠前越优先参与「全模型压到底」

```json
{
  "llm": {
    "baseUrl": "https://api.deepseek.com/v1",
    "model": "deepseek-reasoner",
    "apiKey": "sk-你的key",
    "llmPool": ["deepseek-reasoner", "deepseek-chat"]
  }
}
```

任何 OpenAI 兼容接口都能填。**key 只存在本机 `data/config.json`，不会上传，也不会写进日志。**

## 手机端

服务启动后会自动在局域网再开一个端口（默认 7790）：

```
http://<你电脑的局域网IP>:7790
```

iPhone Safari 打开 → 分享 → 添加到主屏幕。桌面端和手机端是同一个进程，改的是同一份数据。想关掉手机端：启动前设置环境变量 `QIANLI_MOBILE=off`。

## 目录结构

```
core/      规则引擎：pipeline(改写调度) / rewrite(候选生成) / humanize(人味化) /
           lexicon(词表) / calibrate(报告解析) / import(文档取文) / docx(导出) / llm(接口)
web/       前端：index.html / app.js / style.css / manifest / sw.js
bridge/    「平台桥」：CDP 方式接管你自己已登录的浏览器页面（默认关闭）
desktop/   桌面启动器（C# 单文件，编译成 exe）与图标
test/      接口与回归测试
docs/      体检报告、自检报告
```

## 设计取向

- **不允许虚标**：界面上每个按钮都真的跑得通，每个数字都来自 `core/` 里的实际计算，没有占位符文案。
- **不替你做决定**：改写句可以逐句采纳，也可以整篇还原；导出 Word 是红绿对照，方便自己复核。
- **改动留痕**：每一句的改写都带步骤标签，能看出是删了连接词、拆了长句，还是替换了措辞。
- **不碰你的登录态**：平台桥走 CDP，用你本机已登录的浏览器页面，不读 cookie、不存密码。

## 免责声明

本项目是**写作辅助工具**，帮你识别机器腔、改进表达。请遵守所在学校/期刊关于 AI 使用的规定，不要用它批量生成不属于自己的内容。使用本工具产生的一切后果由使用者自负。

## License

MIT
