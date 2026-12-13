# Taste Skill 2.5.1 庭序离线版

来源为 [Leonxlnx/taste-skill v2.5.1](https://github.com/Leonxlnx/taste-skill/tree/f6b76575f949707b4e3c37cd86cb44b0b98643e8/skills/taste-skill)，提交 `f6b76575f949707b4e3c37cd86cb44b0b98643e8`。本目录保留[上游 MIT 许可证](LICENSE)。

| 文件 | 来源与适配 |
|---|---|
| SKILL.md、references/layout-v4.md、references/system.md | 上游入口、网格、正文与无障碍规则的选用部分，附庭序报告分流、离线与打印要求 |
| scripts/start.mjs、scripts/lib/color.mjs、library/*.json | 上游配色选择、品牌色、字体组合与对比度计算。保留两份完整数据。颜色模块摘自 assets/effects/fx.js；输出只包含可内联的 CSS，字体在本地查找；不设置构建钩子，支持 --no-record |
| assets/diagrams/、references/diagrams.md | 上游图示运行时、CSS 和入口。调整注释示例，使模块可直接内联；两份预设去掉第三方图标引用；附庭序示例 |
| scripts/shoot.mjs | 上游原版，使用本地浏览器创建页面截图 |
| assets/charts.js、references/app-screens.md | 庭序原有 Taste Skill v2 的数值图表及其选型说明节选，继续按同一 MIT 许可保留。图表脚本 SHA-256 为 `a7e916594729576b7c7e37048a68508a3243fe8fbc9654775cd245232e9f8100` |

不随包分发第三方照片、字体文件、商标图标、3D 模型、演示素材、整站营销验收器或停止钩子。脚本无需安装 npm 依赖。庭序报告适配及调用示例见 [SKILL.md](SKILL.md)。
