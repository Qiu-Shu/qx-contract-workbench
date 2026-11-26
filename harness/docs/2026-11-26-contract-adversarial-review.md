# AI 师兄合同工作流对抗性验收

**本机交付结论（11 月 26 日下午）**　正式安装目录已从 0.2.19 原位升级至 0.2.20，已重新打开。三组虚构合同通过实际 DeepSeek 回答与笔记复核，六处引文在已安装载荷逐一点击通过。下文保留早先离线测试的结果和当时遇到的限制。[原位升级记录](checks/contract-evidence/installed-upgrade-verification.json) · [正式程序实点记录](checks/contract-evidence/installed-payment-upgraded.json) · [由正式程序生成的合成 Word](checks/contract-evidence/付款对照验收意见.docx)

2026 年 11 月 26 日，基于 `feat/contract-evidence-acceptance` 的 `4431b86`，在独立工作树使用虚构合同、接待记录和案件。所有“通过”均指表内对应的入口。三类付款合同走真实本地 MCP，使用预设回复回放。Chromium 加载改动后的源码和现有 Harness 运行环境。模型调用 0 次，费用 0 元。

## 律师会遇到的反例

| 场景 | 修复前 | 回归时核对什么 |
| --- | --- | --- |
| 合同原位改稿，再换回与第一稿完全相同的文件 | 已解析但未打开过的第一稿可能丢失引文片段。旧版也可能借到后来相同字节的解析结果 | 第一、二、三次登记分别读回自己的文字。原来没有解析记录的旧版提示缺少快照。删除现有文件后仍能读回已保存的文字 |
| 同步工具保留文件长度和修改时间，把 60% 换成 50%，随后换回 | 解析可能把 50% 盖上 60% 原稿的版本摘要，保存意见时显示“匹配” | 对真正交给解码器的内容核验摘要。替换稿被拒；解析中途换稿、两次导入或关联交错提交，均不能把旧数据写成当前版本 |
| 同一 Word 的修订前写 60%，接受修订后写 50% | 50% 可以记为匹配，打开该登记版本的归档却只见 60% | 对照已归档的段落、位置和文字。两个视图对不上时显示待核，旧意见继续读回 60% |
| 两页扫描件的第 2 页解析失败，随后单页重试成功 | 两页正文齐全，归档仍提示第 2 页未完成 | 用真实两帧 TIFF 注入一次识别失败，重试并重开归档。页数与提示一致，仍需人工核对的 OCR 提示保留 |
| 同一回答引用两份合同，两份都在“第 7 段” | 一份逐字全文可能盖过另一份命名节选；数字截断也可能误定位 | 结合当轮读取、文件名、原句和位置。两份可区分时分别打开；把“负40%”摘成“40%”、把“40‰”摘成“40”、同名歧义均不能据此确认。完整路径可区分的同名文件仍能打开 |
| 双窗口编辑合同审查设置 | 后保存或关闭空闲窗口可能覆盖另一窗口的修改 | 分别改立场和重点，两项都保存。改同一字段时展示已存值，可直接采用或保留本窗修改。确认期间再发生改动时，先显示最新内容 |
| 接待摘要已勾选“费用未付”，另一页改成“费用已付” | 用旧摘要建案并清空新草稿 | 两页 Chromium 实点：第一次提交建案数为 0，界面显示新摘要；重新核对后只建 1 案，读回“费用已付”，随后清理已交接的草稿 |
| 从“重点审查”改为“全面审查”或“快速审查” | 界面已收起重点，给模型的业务指令仍带上旧重点 | 用真实工作流状态生成指令，重开后再次检查。两种模式均不发送隐藏重点，切回重点审查时仍能沿用律师原先填写的内容 |
| 两份合同分别写 60% 和 50%，或 100 元和 −100 元 | 全文有差异，原金额筛选看不到这些变化 | 点一次“金额／比例”，分别看到“比例”和“金额”两行；1% 改成 10‰ 留在“全部”。筛选区没有可见文本输入框 |
| 评估样例的两个段落字面相同，或保存意见中夹有额外待核引文 | 漏读一段或保留坏引文也可能拿到通过；列表格式还可能使真引用失败、代码示例冒充出处 | 阅读覆盖逐位置计数，逐条检查落盘引文。普通引用列表通过，代码块不算可点击出处 |

## 第一轮结束时仍能复现的改进点

| 优先顺序 | 合成对照 | 当前实测与下一步验收 |
| --- | --- | --- |
| 1 | “按合同总价的 60%”改成“按当批货款的 60%”；“收到发票后付款”改成“开具发票后付款” | 两例的全文对比均显示变化，金额／比例筛选均不提示。优先让审查意见列出改变的计算基数或触发条件，附两处原句。同时用“签署后 60%、验收后 40%”检验正常分期不会被报成冲突 |
| 2 | “百分之六十”改成“百分之五十” | 全文能看到文字变化，比例筛选漏掉。加入中文比例前，同时验“百分之六十”改成“60%”只算写法变化 |
| 3 | 同一 Word 的原始、接受修订两种视图均需在不同意见中引用 | 当前可核对已保存的解析视图，视图不同会提示待核。要让两种视图都可独立引用，需分别保存视图身份及其原文，并实际点击两份已保存意见验收 |

三类真实模型回答仍需单独评审付款节点、基数、条件和结论。离线检查能发现漏读、坏引文等具体错误；回答即使引用正确，仍可能把正常分期解释为冲突。

## 接续验收：付款基数、付款条件与中文比例

同日接续。真实 Harness 的 Chromium 界面显示 7 处文字变化，点一次原位置的“金额与付款”后留下 4 处。筛选区共 7 个按钮、0 个输入框。用键盘打开原稿和修改稿第 8 行，分别读到了“收到发票后付款。”和“开具发票后付款。”。[两稿对比实测截图](checks/contract-evidence/payment-terms.png)

| 对照原句 | 当前界面反馈 |
| --- | --- |
| 按合同总价的60%付款 → 按当批货款的60%付款 | 计算基数 |
| 收到发票后付款 → 开具发票后付款 | 付款条件 |
| 签署后支付百分之六十 → 签署后支付百分之五十 | 比例 |
| 本次结算调整为100元 → 本次结算调整为−100元 | 金额 |
| 百分之六十 → 60%；1% → 10‰；改变装订方式 | 全文显示文字变化，以上三处均未进入该筛选 |

对比工具返回与界面一致的变化类别，并保留两份文件各自的版本和定位信息。“AI分析修改影响”沿用原对话，要求对照付款节点、基数、触发条件与两处逐字原句。程序验证的是比较结果、来源和发给模型的指令。跨段才成立的隐含条件仍需读完整条款。

本轮定向 Node 测试 86/86 通过，包含三类合成合同的离线 MCP 回放。整套 Chromium 界面回归完成 18 次本地比较，页面错误为 0。本次检查访问 DeepSeek 官方端点时返回 `EACCES`，当前工作树也缺少评测用的开发 Electron。未发送模型请求，共用 5 元预算未动用。后续交付先验三份真实回复，再将通过的修改集成到正式程序并执行安装版验收；Word 修订双视图独立归档仍待实现。

## 第一轮实际运行与范围

- 桌面逻辑、合同对比、工作流、引文、评估与迁移的 Node 定向组共 109 项，107 项通过，0 项失败。另 2 项依赖本机未提供的历史迁移基线，已跳过。
- Python 定向回归 13 项全部通过，含 9 项引文、归档和并行登记检查，以及 4 项解析输入和版本摘要检查。
- 在 1267×691、1152×660 的真实 Chromium 窗口分别点击第 7、8 段。Word 的实际高亮依次为“付款比例：60%。”“付款比例：50%。”，关闭后焦点回到原按钮。合同对比整套界面还覆盖 9 组等效视口、PDF 第 2 页、切换对话、旧版本提示，共 18 次本地比较，页面脚本错误为 0。
- 合成案件通过 7 项真实 stdio MCP 业务检查，包括持久化引文、案件隔离、进程重启后读回归档、Word 导出和原文件保持一致。[MCP 结果](checks/legal-workflows/mcp.json) · [合同筛选截图](checks/contract-evidence/financial-filters.png)
- 正式 0.2.19 安装版仍待重建和验收。老版本已丢失且没有备份的原文片段无法由这次修复还原。
- 发行 Python 直接发现整个 bridge 测试目录时未通过：缺少 pytest 等测试依赖，另有 Windows 备份工作进程用例失败。起始提交上也能复现缺依赖和该备份失败。此处只将本轮实际通过的定向检查计入合同验收。

复跑时从 `harness` 目录执行，运行环境变量沿用 [合同审查验收记录](2026-11-25-contract-evidence-acceptance.md)。

```powershell
node --test desktop/business-navigation.test.cjs desktop/integration/business-workflows.test.mjs desktop/integration/contract-*.test.mjs desktop/installed-contract-migration.test.cjs desktop/skill-quality-migration.test.cjs scripts/contract-payment-evaluation.test.cjs scripts/test-practice-e2e-checks.cjs scripts/skill-eval-budget.test.cjs scripts/skill-eval-campaign.test.cjs tests/contract-compare-fixture.test.cjs
& $env:QX_TEST_PYTHON -m unittest discover -s bridge -p test_contract_citations.py -v
& $env:QX_TEST_PYTHON -m unittest discover -s bridge -p test_material_parse_identity.py -v
& $env:QX_TEST_PYTHON bridge/check_business_mcp.py
node desktop/check_contract_source_ui.cjs
```

合同对比的浏览器入口是 `tests/check_contract_compare_ui.py`。用配置好 Playwright、Chromium 和应用依赖的 Python 运行，传 `--financial-filters` 可单跑本次金额／比例用例。大文件按批解析时，每批会核对整份文件的摘要；大型 PDF 的耗时尚待单独测量。

## 本地交付集成与正式版对照

在同一工作目录的 `integrate/contract-evidence-delivery` 分支合并合同 `51b317d` 和并行交付 `caedde2`。两支共同起点为 `27dfb43`。以下两列都使用相同的七处合成修改，在隔离的 Chromium 会话实点。

| 操作 | 正式 0.2.19 的已安装程序载荷 | 合并后的源码配合本机 Harness 运行环境 |
| --- | --- | --- |
| 打开两份合同的文字对比 | 全部 7 处 | 全部 7 处 |
| 点金额相关筛选 | “金额 0”，列表 0 行 | “金额与付款 4”，显示金额、比例、计算基数和付款条件 |
| 分别打开两稿第 8 行 | 原稿为“收到发票后付款。”，修改稿为“开具发票后付款。” | 两处分别打开相同的原句，键盘操作通过 |

合并后合同定向 Node 组 113 项，111 项通过，2 项缺少本地历史迁移凭据而跳过。Python 引文与解析身份回归 13 项全部通过。合成付款三例均走离线 MCP 回放。合同对比整套界面完成 18 次本地比较，页面错误为 0；在两档窗口各实点合同审查答复的第 7、8 段，Word 高亮与原文一致。

并行交付功能也在合并后的源码上复测。卷宗渲染 5/5、真实 stdio MCP 卷宗场景 2/2、通用业务 MCP 检查 7/7、卷宗与实名路由和前端测试 5/5 通过。真实 Chromium 从卷宗回到了“样品交付期限为十天。”的原句，从 Word 预览下载了两份合成实名副本；单一映射直接输出，歧义处可选择，匿名底稿及原件的文件摘要保持一致。

**真实模型仍待验。** 访问 DeepSeek 官方端点返回 `EACCES`；现有正式 Electron 以安装版应用为入口，本机缺少运行现有评测脚本所需的开发版 Electron。本轮模型 HTTP 请求为 0，5 元预算未动用。联网开发机可从此工作树的 `harness` 目录运行[三例共用账本的既有入口](2026-11-25-contract-evidence-acceptance.md)。`QX_TEST_ELECTRON` 指向开发版 electron.exe，`QX_TEST_PYTHON` 可指向正式载荷的 `runtime/python/python.exe`。逐份核对实际回复中的理由和两处原句，再作模型验收结论。

**正式安装仍待交付。** 当前会话不能写入正式安装目录；签名增量构建所需的固定安装器基线本机不齐，访问锁文件中官方安装器 URL 的 HEAD 请求同样返回 `EACCES`。正式程序实测仍为 0.2.19。后续发布需使用包含现有 0.2.19 升级路径的新版本，按[正式构建说明](../packaging/README.md)验证升级并复跑两稿筛选、原文和 Word 导出。

## 11 月 26 日本机续验 · 真实模型

在 Windows 本机从集成提交 `b314161` 接续。三轮均使用原来的三组虚构 DOCX、相同的评测问题和同一 5 元账本。评测通过应用的凭据接口访问 DeepSeek Flash，保存每轮工具回执、原始回复和回读的案件笔记。

| 合成场景 | 最终回复和笔记的实质判断 | 两处依据 |
| --- | --- | --- |
| 同项冲突 | 同一付款人、节点和合同总价下，60% 与 50% 互相冲突，适用比例待确认。两种口径相差合同总价的 10%，确认多付还需要适用依据与实付凭证。 | 采购订单第 7、8 段 |
| 正常分期 | 订单确认后五日内付 60%，全部验收合格后五日内付 40%。分别说明各期起算条件，材料未证明已经到期或支付。 | 采购订单第 7、8 段 |
| 补充协议 | 补充协议载明双方已签署生效，并明确替换订单第七段。现行比例为 50%，原期限和基数沿用，既往付款情况须核凭证。 | 采购订单第 7 段、补充协议第 2 段 |

[首轮同项冲突回答](checks/practice-gaps/e2e/contract-evidence-live-20261126a/contract-payment-conflict.json)正文识别了冲突，结尾却把两项并列为应付比例。[第二轮回答](checks/practice-gaps/e2e/contract-evidence-live-20261126b/contract-payment-conflict.json)把适用比例改对，仍断言按较高比例将多付。两次均保留原报告，修正了共用审查方法、安装种子及默认配置迁移清单。最终逐份核查了回答与笔记的理由。三例均完整读取材料，原件摘要一致，六条引文均在笔记中匹配。[冲突回答](checks/practice-gaps/e2e/contract-evidence-live-20261126c/contract-payment-conflict.json) · [分期回答](checks/practice-gaps/e2e/contract-evidence-live-20261126c/contract-payment-installments.json) · [改约回答](checks/practice-gaps/e2e/contract-evidence-live-20261126c/contract-payment-amendment.json)

共用账本记录 28 次请求，输入 315,506 tokens，输出 14,457 tokens，全部已返回用量。依账本按高峰、输入全未命中缓存的费率估算为 0.746668 元。账单实扣可能更低。[用量进度](checks/practice-gaps/e2e/contract-evidence-live-20261126c/progress.jsonl) · [DeepSeek 计费说明](https://api-docs.deepseek.com/zh-cn/quick_start/pricing/)

用原装 0.2.19 的默认审查方法在隔离目录实测了升级迁移。旧默认更新为新稿，迁移备份保留旧稿原字节；另一个样例里的自定义方法逐字保留。两例二次启动均识别为已经迁移。

### 实点引文与上传入口

用最终三份真实回复、当时的读取回执及同批虚构原件还原会话。逐项点击两个引文，核对文件名、结构化原句、右侧 Word 文字层高亮和返回后的焦点。冲突与分期分别打开订单第 7、8 段；改约先打开订单第 7 段，再切换至补充协议第 2 段。六处全部通过，重放未调用模型。已修复汉字和数字之间的排版空格、同段两份文件引文的上下文混用，以及切换文件时旧面板取消新高亮的情况。[冲突实点](checks/practice-gaps/e2e/contract-evidence-live-20261126c/ui/contract-payment-conflict/report.json) · [分期实点](checks/practice-gaps/e2e/contract-evidence-live-20261126c/ui/contract-payment-installments/report.json) · [改约实点](checks/practice-gaps/e2e/contract-evidence-live-20261126c/ui/contract-payment-amendment/report.json)

在正式 0.2.19 的空白隔离配置中，新建合同审查对话，发送并解析两份合成稿件。系统将附件存入应用材料库，默认会话位于另一工作区，两份已发稿件在对比选择器中的匹配数为 0。修复后可通过当前对话的已发送附件记录读取这两稿，并在原对话复用已解析索引、比较结果和原文定位。另案关联、未发送到当前会话及内容已被替换的外部文件仍受原有归属与摘要检查约束。同名附件在下拉框中可按目录或短摘要区分。[0.2.19 默认入口复现](checks/contract-evidence/installed-payment-default-workspace.json)

### 本机正式程序 0.2.20

从正式 0.2.19 原目录安装，安装器退出码为 0，注册版本变为 0.2.20。升级涉及的 83 个程序路径在安装前后分别核对了旧、新摘要。工作区、会话配置和模型凭据目录中的 2,714 个普通文件（51,352,932 字节）及 1 个链接，在关闭旧程序后与首次重启前的内容和路径校验一致。原资料目录重启后，正式窗口恢复响应，宿主进入运行状态，默认合同审查方法与安装包一致。[安装与资料核验](checks/contract-evidence/installed-upgrade-verification.json)

从已安装的 EXE 新开合成资料目录，在默认聊天工作区实际发送两稿，无须切换材料目录。7 处变化筛为比例、金额、计算基数和付款条件 4 处，第 8 行分别定位到“收到发票后付款。”和“开具发票后付款。”。同一对话内由本地模拟服务选择正式生成工具，实际写出 36,900 字节 Word，点击工具回复的文件链接打开预览，文内两处引文和磁盘文件一致，预览没有误报访问限制。两份合成原稿摘要保持一致，本次桌面操作没有新增模型请求。[正式程序结果](checks/contract-evidence/installed-payment-upgraded.json) · [导出的 Word 样件](checks/contract-evidence/付款对照验收意见.docx)

另用正式安装载荷在三个独立 Chromium 会话回放最终真实回答，六处文件、段落、Word 高亮和返回焦点全部通过。[同项冲突](checks/practice-gaps/e2e/contract-evidence-live-20261126c/ui-installed/contract-payment-conflict/report.json) · [正常分期](checks/practice-gaps/e2e/contract-evidence-live-20261126c/ui-installed/contract-payment-installments/report.json) · [补充协议](checks/practice-gaps/e2e/contract-evidence-live-20261126c/ui-installed/contract-payment-amendment/report.json)

最终合同定向 Node 回归 114 项通过、0 项失败，另有 2 项因缺历史对照资料跳过。引文与解析身份 Python 回归 13 项通过，真实 stdio MCP 的 7 项业务检查通过。候选载荷还回放了开庭提纲回看原文和两份 Word 实名副本导出。验收使用本机与合成材料，未在其他电脑、真实客户合同上复验，未发布 GitHub 版本。
