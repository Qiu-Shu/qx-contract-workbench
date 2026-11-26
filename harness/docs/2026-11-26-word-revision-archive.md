# 两份历史意见回看同一份 Word 修订合同

2026 年 11 月 26 日，在 Windows 上用独立资料目录、开发分支的业务代码、现有预览版运行环境和 Chromium 验收，进程退出码为 0。

同一份[虚构采购合同](checks/word-revision-archive/虚构采购修订合同.docx)第 2 段保留了 Word 修订记录。材料和案件服务经过本地 MCP，分别读取原始稿与接受修订稿，并通过 `record_case_note` 保存两份独立审查意见。重新启动案件服务后，按笔记编号和案件历史两种方式均读到原来保存的意见及其引文。

桌面侧将这些真实回执与预设回答写入隔离会话，重新启动宿主。在侧栏展开“合同审查”的历史对话，进入“两份历史合同审查意见”。下表中的每项均在 Chromium 点过。

| 历史记录入口 | 查看原始稿原文 | 查看接受修订稿原文 |
| --- | --- | --- |
| 单份审查意见 | 第 2 段高亮“付款比例：60%。”，[截图](checks/word-revision-archive/read_case_note-original.png) | 第 2 段高亮“付款比例：50%。”，[截图](checks/word-revision-archive/read_case_note-accepted_view.png) |
| 案件历史中的意见列表 | 第 2 段高亮“付款比例：60%。”，[截图](checks/word-revision-archive/get_case-original.png) | 第 2 段高亮“付款比例：50%。”，[截图](checks/word-revision-archive/get_case-accepted_view.png) |

四次点击都以案件内已保存的版本 1 为依据。展开“查看上下文与文件信息”后，当前归档显示该稿的付款比例和相邻段落，另一比例未混入。点击“返回意见引文”后，键盘焦点回到原按钮。输入 DOCX 验收前后的 SHA-256 均为 `b9ecaf08d8472e3cb61a74fdafe1d4a868478b35be69bea9e986c3c6d54f4420`。本次模型请求为 0；验收范围为开发版原文回查。[逐项结果](checks/word-revision-archive/report.json)

另用合成材料检查了双窗口同时开始解析、原件改动后恢复相同字节、两稿共用同一句话、旧意见缺少视图标记和跨案读取。两稿都能匹配而意见没有指定视图时，保留正文并将引文标为待核。旧意见按原有归档回看，界面提示“未记录修订视图”。共用同一套材料库的来源台账也已验证：接受稿打开时，原始稿的独有引文无法与接受稿上下文组合保存。[引文与并发回归](../bridge/test_contract_citations.py)

本轮最终定向测试中，Python 的合同引文、材料登记、解析、案件与卷宗工具组运行了 48 项和 10 个子测试，全部通过。桌面来源、合同对比与配置迁移组运行了 41 项，39 项通过，2 项因本机缺少历史迁移样本跳过。

全量离线回归按项目脚本的用例清单复跑。Node 通过 776 项、跳过 23 项，另有 2 项因 Windows 拒绝启动测试子进程和创建符号链接而失败。Python 通过 586 项及 68 个子测试、跳过 6 项，1 项诉讼文稿用例在已有快照后直接修改活动片段号，随后被引文一致性检查拒绝。以上 3 项在起点提交 `2f480e1` 上也已复现。

在仓库根目录设置 `QX_QA_PAYLOAD` 指向本机已解包的 Windows workbench 目录后，可以用随包 Node 复跑。每次运行会在 `harness/.local` 下创建独立测试资料、截图和结果。

```powershell
& "$env:QX_QA_PAYLOAD/runtime/node.exe" harness/desktop/check_word_revision_ui.cjs
```

## 合同审查界面更新

两份历史意见各自显示稿别、意见正文、引文和文件版本。点击“查看原文”会在对应引文下方展开阅读区。按钮保留文字，收起方向和键盘焦点均有视觉提示。原文采用 180 毫秒入场动画；开启系统“减少动态效果”后直接显示。[历史意见列表](checks/contract-review-interface/history-overview.png) · [真实操作动图](checks/contract-review-interface/reading-flow.gif)

在隔离的 Windows Chromium 中运行以上脚本，退出码为 0。单份意见和案件历史列表分别点开两稿，四次均定位到各自的 60% 或 50%，展开上下文、返回焦点和原件摘要检查通过。在 1280 × 900 下检查浅色及深色，在 800 × 740 下检查减少动态效果、Escape 返回，以及收起侧栏后五个业务图标的大小、居中和点击命中。[深色原文](checks/contract-review-interface/get_case-accepted_view.png) · [窄窗原文](checks/contract-review-interface/read_case_note-accepted_view.png)

使用同一运行环境执行 `harness/desktop/check_contract_source_ui.cjs`，退出码为 0。1267 × 691 和 1152 × 660 的普通 Word 预览均能定位并高亮两处引文。分屏内可展开合同审查选项，键盘可切换立场、审查程度及自定义输入。两项浏览器回归都使用虚构材料，模型调用为 0。[审查选项](checks/contract-review-interface/contract-settings.png)

合同比对运行 `harness/tests/check_contract_compare_ui.py --financial-filters`，7 处变化中筛出 4 处金额与付款变化，两侧原文均能跳转。对比内容宽度为 682 像素时并排显示，325 像素时改为上下排列。合同、意见来源与业务导航相关的 Node 回归共 71 项，全部通过。[深色合同比对](checks/contract-review-interface/compare-wide-dark.png)
