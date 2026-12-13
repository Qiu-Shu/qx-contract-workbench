---
name: design-taste-frontend
description: >-
  Taste Skill 2.5.1 庭序离线版。制作或审阅网页时提供排版、配色、数据图与窄屏预览。
  用户需要法律意见书、审查报告、证据说明或审计报告的视觉优化时，按需补充 impeccable 的 Read 模式。
---

# Taste Skill 2.5.1 · 庭序

## 本机法律报告适配

法律报告先用 `impeccable` 的 Read 模式组织摘要、发现、证据来源与建议。用户已给内容和版式时直接按模板制作。逐字引文、金额、日期、主体、限定、出处和图表单位都要保留，未能核实的内容标明待核。Word 继续走庭序已有的文档流程。

HTML 报告默认单文件、内联样式和本地中文字体。正文与证据图注自然延续，窄屏检查长文和四列风险表，打印检查分页、重复表头、引文与出处是否分开。法律报告不执行营销 draw、随机视觉方案、图片数量和首屏 CTA 等检查，也不为满足网页评分添加照片、统计或动效。不上传客户资料、不引用远程图表和字体。

## 按需使用的工具

- **排版与可读性**。使用一致的左右边界、清晰的标题层级、可辨的链接与键盘焦点。正文宜用至少 16px、1.5 至 1.8 倍行高。字号和边距以现有模板及实际阅读效果为准。相关上游原文节选见 [页面布局](references/layout-v4.md) 和 [排版与键盘阅读](references/system.md)。
- **配色与字体**。已有品牌色可用 `brand` 输出 HTML 内联样式。无指定风格的对外网页才考虑按行业选配色和字型。脚本用本地字体回退，不需下载。把合适的颜色和字体变量用于现有页面样式，保留法律状态的文字说明。
- **图表与关系图**。金额、数量和时间变化按[数值图表](references/app-screens.md)选择，关系与先后次序见[关系图](references/diagrams.md)。同步保留数值、出处和可打印文本。只有已有材料确实支持时才作图。
- **预览**。在本地打开实际生成的文件。桌面、窄屏分别检查正文、图表、表头、长链接和逐条回点的出处。需要截图时可用下方工具。截图不代表已检查打印分页，打印另用打印预览或生成实际 PDF 检查。未打开或未检查的范围在交付时说明。

## 本地命令

以下在成果目录运行，`<skill>` 替换为本技能目录。需要 Node 22+，截图另需 Chrome 或 Edge，可用 `CHROME_PATH` 指定。只处理自己生成、离线可读的文件。截屏时将 `--root` 指向仅含本次交付内容的目录；真实资料不放入示例或共享目录。

```text
node "<skill>/scripts/start.mjs" types --page service
node "<skill>/scripts/start.mjs" brand --page service --bg "#ffffff" --ink "#20252a" --accent "#285475" --type hanken
node "<skill>/scripts/start.mjs" css --page service --palette cool-white-slate --type hanken --no-record
node "<skill>/scripts/shoot.mjs" --url report.html --root . --w 1440 --h 900 --out preview/desktop.png --no-tiles
node "<skill>/scripts/shoot.mjs" --url report.html --root . --w 390 --h 844 --out preview/mobile.png --no-tiles
```

## 对外网页

先明确页面供谁使用、能做什么，以及用户已提供哪些素材。律所对外介绍选 `service`，重点放在服务内容与已获准公开的材料。使用现有品牌样式；用户要不同视觉方向且没有模板时，可用 `start.mjs deal --page service --trade law --no-record --no-recent` 比较候选。生成 `css` 或 `brand` 后核对图片、标题和关键操作在实际窗口中的位置。工作台操作界面继续由 `impeccable` 指导。

上游入口在拟定网页方向时给出的类型如下，最后一列是 `start.mjs --page` 的值。

| Brief | page type | site-kind | kind |
|---|---|---|---|
| App, SaaS, AI, developer tool, fintech or banking app, a studio selling its own software | software | software | software |
| A game, a studio launching its game | software | gaming | gaming |
| Hardware or a tech device (a drone, a robot arm, a keyboard) | product | tech | tech |
| Any other physical product or brand (a chair, a bike, coffee beans sold online) | product | other | product |
| People are hired: clinic, law firm, agency, creative studio, trade | service | other | service |
| People come to it: cafe, bar, bakery, restaurant, guesthouse, small hotel, shop, florist, bike shop, gym, local studio | place | other | place |
