# U · Harness 前端与依据栏

## 本机法规条款定位 · 11 月 29 日

**RELEASED · M-20261130-law-local/r1。** M 已接收并在本地提交六项改动 `a0c29b34d3ca0182c2ca022ddf9e79998ab2bbe2`，已将三个运行文件部署到 0.2.22 的两处原插件目录。U 已释放六项源码的占用。日常入口仍为桌面「庭序 律师 AI」，指向 `C:\ai师兄平台\QunxingWorkbench.exe`。本次仅更新本机。

M 从原快捷方式重开日常资料，实际后台返回本次 JS 和 CSS。停机更新前后 2,924 个文件和 1 个链接指纹一致，重开后两份既有会话的原内容逐字节保留。[日常启动](../../../.local/installed-law-20261130/daily-start.json) · [资料保留](../../../.local/installed-law-20261130/profile-history.json) · [安装记录](../../../.local/installed-law-20261130/deployment.json)

另从同一快捷方式以独立合成资料启动安装版。点击同一回答的两处引用，分别定位到《中华人民共和国合成资料查阅条例》第七条第一款和第二款。第二款显示三句原文，唯一高亮的是“承办人应当记录查阅时间。”，打开原网页再返回仍定位同款同句。合成窗口和后台已退出。U 已核对该安装版回执，截图与记录保留供 M 复核。[安装版点击实测](../../../.local/installed-law-20261130/installed-click.json) · [高亮截图](../../../.local/installed-law-20261130/installed-citation.png) · [原网页截图](../../../.local/installed-law-20261130/installed-original.png)

**已接收清单。** 工作区 `C:\律师项目\AI-Shixiong-personal-launch`，分支 `codex/personal-launch`，起点 `e2f9b0bf9d272d340c9b395c7ed56f2221cc4d37`。本次复用当时的 `sessionId/turn/seq/callId`、读取快照和完整 KB 引用。点击位置、法规、条款和原句的对应关系在阅读时计算。P 无新增公共字段需求。下列指纹对应 M 已接收的文件。

| 冻结文件（仓库相对路径） | 工作区文件 SHA-256 |
| --- | --- |
| `harness/DESIGN.md` | `29424da4e5d71d6a23999a3dd961794a0968ffa63c2b3055aeed6328c551dcbe` |
| `harness/desktop/integration/evidence-client.js` | `41848a2c45ddd20b30da035dafe8511c212bf073b0b0ab0cb6f0265875b9d53b` |
| `harness/desktop/integration/evidence-client.test.mjs` | `fbe8ec397e36957ba8ca53feb720a301bd6ea6835a8ab818e7ffa8ea89f0518f` |
| `harness/desktop/integration/evidence-model.js` | `01a30942c5e445919659584faa0e4a8e1083cf684004fba2a28d1baf6a818d5e` |
| `harness/desktop/integration/evidence-model.test.mjs` | `d48b1b481d417a83043405b09fa0daaf2b1ac3645b606145a4f19ce5db67b875` |
| `harness/desktop/integration/evidence.css` | `0608f44d7824194a50dd10d167588bc27efb86a116b7c7cd35a891f28fd228bb` |

在仓库根目录运行 `node --test harness/desktop/integration/evidence-model.test.mjs harness/desktop/integration/evidence-client.test.mjs`，改前 50/50，冻结版 61/61。开发应用入口为 `harness/desktop/main.cjs`，原生验收使用既有 Electron 与本机载荷。`node harness/.local/law-provision-qa/verify.cjs final` 可复测合成会话。9 个场景通过，含同一网址两款、仅能确定条、重复句、仅摘要、晚读快照、键盘打开原网页和窄屏回跳。1267×691 与 787×659 内容区域回答无遮挡，720×720 的渲染视口按宿主全屏阅读。零付费模型调用。实际服务脚本 SHA-256 `cffbdbe60dd911c5b17c787f91607b567cdb15004de10ead84522a9ecd67dae6`。[原生结果](../../.local/law-provision-qa/final.json) · [已装版对照](../../.local/law-provision-qa/baseline.json) · [桌面](../../.local/law-provision-qa/desktop.png) · [深色窄屏](../../.local/law-provision-qa/narrow.png)

**全量回归。** 从 `harness/` 执行 `node scripts/test-suite.cjs offline`，使用仓库已有 QA Node、Python、pytest 与 Scrapling 环境。改前 Node 885 通过、4 失败、19 跳过。集成运行 Node 898 通过、1 失败、19 跳过。Python 两轮均为 630 通过、6 跳过，另有 63 个子测试通过。冻结后按同一入口 `plan('offline').node` 复跑全部 186 个 Node 文件，含最后一项多版本点击用例，共 919 项，898 通过、2 失败、19 跳过。其一为基线已有的 Promptfoo 链接依赖探测超时，按 `node --test --test-name-pattern Promptfoo evals/quality-baseline/network.test.cjs` 复跑为 3 通过、1 超时。另一项为微信扩展测试临时端口 `127.0.0.1:24830` 被占用，原命令 `node --test plugins/wechat/test/extension.test.mjs` 单独复跑，内部 15/15 通过。此前两个个人平台启动超时及另一项 Promptfoo 超时均通过冻结版复测。本轮未执行完整打包、安装升级或付费模型验收。[基线](../../.local/law-provision-qa/BASE.log) · [离线套件](../../.local/law-provision-qa/offline.log) · [冻结版 Node](../../.local/law-provision-qa/node-frozen.log) · [依据专项](../../.local/law-provision-qa/focused.log) · [Promptfoo 单测](../../.local/law-provision-qa/promptfoo-recheck.log) · [微信单测](../../.local/law-provision-qa/wechat-recheck.log)

**本轮资源。** 本次启动的 QA Electron 与后台均以退出码 0 结束，宿主确认已停止。已清理 5 个调试或重复会话文件及 1 个指向共享依赖的目录链接。剩余 `harness/.local/law-provision-qa/profile/` 为本次合成测试目录，约 79.4 MB，U 已释放占用。自动审批拦截了对此目录的递归删除，留 M 统一处理。复现脚本、截图、验收 JSON 与回归日志供下游使用。

## 上轮交接记录

**ACK M-20261128-01/r2 · RELEASED**。M 已接收三批产品改动。U 已结束该阶段验收，释放产品文件写入权及自己的运行占用。当时跳过了律师审核，交接时本机正式安装为 0.2.20。

**工作区** `C:\律师项目\AI-Shixiong-personal-launch`，分支 `codex/personal-launch`，起点 `48586eb1ab443fd9c235f0079458760af436d1c3`。**COORD_ROOT** 为 `C:\律师项目\AI-Shixiong-personal-launch\harness\docs\personal-launch`。本 checkout 的 Git 写入均由 M 执行。U 当前拟改文件为零。

| 已接收批次 | 可复原差异 | 状态 |
| --- | --- | --- |
| 依据栏与业务界面 | `65ee58e8be0e846c1bdb2fa3aff5294fa6849143`，18 修改、9 新增，按原 27 行清单计算的 SHA-256 为 `b8dd74a79127660ea64b98c99ea4aaab7d2da6d4c5835337411e66dea71be343`。含宿主注册、两项 package、两项 cordis、三个原验收注入点。 | RELEASED |
| 合同归档入口 | `e7fba9612a29871ffad2071c7efb7236c803d923`。前缀 `harness/desktop/integration/`，`contract-compare-client.js` 为 `4e4db87892752df7ee1a4c65ff52faa21819ffcfe4e71ec02b4c4f7100aa98d4`；`contract-compare-client.test.mjs` 为 `89762e0ac5c80b6c9c59a340d86927890f9e60210c2791252e7add6bbfc3fe6c`。 | RELEASED |
| 键盘与焦点 | `db85bf9bff0a893da209bfc551e991e0361489db`。同前缀，`evidence-client.js` 为 `9eb7fc5f25936230bec21cbd24d846dd252a47df9d31c0619552833ddce3f00f`；`evidence-client.test.mjs` 为 `a5dd2149c84fea35a07c611f8be7b470628adad40d46ee545c37dcbb2e6c3426`。 | RELEASED |

每批的完整路径及补丁可以用 `git show --name-status <提交>` 与 `git show <提交>` 复查。U 未改 main、preload、锁文件、存储或导出。

## 验证

- 既有 27 项集成的本机全量基线、旧失败和跳过见[原验收报告](../2026-11-28-harness-evidence-ui.md)。补充版依据专项 `node --test harness/desktop/integration/evidence-model.test.mjs harness/desktop/integration/evidence-client.test.mjs` 为 50/50。两批前端连同公共归档 API 共六个测试文件 73/73，零失败、零跳过。[联合测试日志](../../../.local/evidence-ui-integration/u-followup/combined.log)
- 实际原生窗口内容宽 1267 / 787px、渲染模拟 767 / 390px。引用按 Enter 后，到“打开原网页”分别从 135 / 144 / 137 / 139 次 Tab 降为 **1 次**。原网页签用方向键、Enter 切回依据后，“返回引用”直接获焦。滚动聊天 13,958px 后仍能找回同一回答。原生窗口回答与侧栏重叠 0px；窄屏主动全屏阅读后返回，原链接可见可点。鼠标完整往返 4 次点击，四尺寸均无重复输入。本机 HTTP 原文共命中 8 次。[四宽度结果](../../../.local/evidence-ui-integration/u-followup/result.json) · [原生最小窗口截图](../../../.local/evidence-ui-integration/u-followup/windows-minimum-keyboard.png)
- 四宽度比较在现有 0.2.21 Electron 中仅以工作树依据脚本替换该插件响应。另用开发入口 `harness/desktop/main.cjs`、真实 checkout 插件和全新会话做了**零请求覆写**的键盘往返，HTTP 返回客户脚本与源码逐字节一致。新会话一度因右栏较晚挂载而丢失键盘监听，已与有历史页签的情况分别验过。首次自动展开、手动关闭、正在阅读其他资源、窄屏也用最终源码和实际工具回包重跑，输入焦点均保持。[直接源码宿主](../../../.local/evidence-ui-integration/source-keyboard-proof/result.json) · [四种自动展开场景](../../../.local/evidence-ui-integration/auto-qa/live-current/result.json)
- 合同来源沿用 P 的 `POST /api/qx-compare/note-source`。M 接收最新读回执核验 `a58a8d7e0e57ac6a15e93776266e52ea16d55457` 后，已再用真实开发 Electron 联调，P 服务文件 SHA-256 为 `3774a05ab6270cac680115a47a4c35cbd198f5e1ab963a00ce928ee54c938e19`。原文件被新稿替换后，仍能打开旧 PDF 第 2 页、TXT 第 1–30 个字符和 Word 原始/接受修订稿第 2 段（4 项 HTTP 200）。错版本返回 409，原文框和高亮均为 0。上下文只标记逐字匹配的位置。[原生合同记录](../../../.local/evidence-ui-integration/u-followup/contract-native-result.json) · [PDF](../../../.local/evidence-ui-integration/u-followup/contract-PDF.png) · [TXT](../../../.local/evidence-ui-integration/u-followup/contract-TXT.png) · [换版错误](../../../.local/evidence-ui-integration/u-followup/contract-version-error.png)

**接口交接给 P。** 工作流 `runScope={runId,profileId,contextGeneration,sessionId}` 的归属、持久化和导出由 P 维护。U 只读会话及回答 `id/turn/seq`、工具调用 `callId/seq`，按回答时点 `asOfSeq` 展示证据。知识库使用 `document_id/sha256/citation/ordinal`；案件归档使用 `path/link_id/version/sha256/chunk/quote`，按回执获取 `read_id/page/location/revision_mode/start/end`。独立 URL、摘要、已读片段、已读正文和即时核验失败分别呈现。U 的显示键不用于公共 SourceRef。本轮无需新增公共字段。

## 资源交接

以下 stage 路径均在本 checkout 的 `.local/evidence-ui-integration/stage/`。四处 RELEASED 表示 U 没有后续消费者，均留给 M 在整体验证后决定清理；U 未删除这些目录。7 份原安装器仍在 `.local/verified-downloads/`，本轮按 `bootstrap.lock.json` 逐项复算，7/7 散列相符。

| 资源 | U 状态 / 消费者 |
| --- | --- |
| `stage/container` | RELEASED。仅在解开 0.2.14 基线时使用，其中 1 份 app-64.7z。 |
| `stage/upgrade-containers` | RELEASED。0.2.15–0.2.20 的 6 份中间 app-64.7z。两个 container 目录内层载荷合计 4,121,019,275 字节。 |
| `stage/base` | RELEASED。上次 `verifySources` 已完成，U 不再使用已解包的 .14 基线；若 M 决定再次核验构建树，由 M 在其核验结束后处理。 |
| `stage/upgrade-bases` | RELEASED。上次 `verifyUpgradeBases` 已完成，U 无计划再做包升级或复验已解包的 .15–.20 基线。 |
| `stage/win-unpacked`、`harness/.local/evidence-packaged-electron-demo-iHzTT5` | U 释放进程占用，**M/用户继续保留**原演示和合成工作区。演示 EXE 为先前批次；本轮新增两批已在源码宿主验证，未写入这个 EXE 或正式安装。 |
| QA 运行时、原始安装器、验收证据 | 保留，由 M 持有或用于回看。原有报告的 27 个文件链接在清理后均可打开。 |
| U 运行服务 | 全部已停。核查了最终合成 Electron/后台的停止回执及本任务进程；最终长历史 Electron 已正常退出。未操作其他会话进程、真实资料、SQLite/WAL/SHM 或密钥。 |

## 已执行的清理清单

实际删除 **560 个文件**。其中 558 个文件合计 **12,687,117 字节**，另 2 个合同失败预览删除前未计字节。只涉及 U 创建的测试临时文件。四个交由 M 决定的目录不计入删除数量。系统自动审批阻止了移除空 QA 目录的操作，空目录保留。

<details><summary>按目录复核删除范围（默认前缀为工作树的 .local/evidence-ui-integration/）</summary>

| 范围 | 文件数 | 字节 / 内容 |
| --- | ---: | --- |
| `visual-source-electron/`、`visual-pending/`、`contract-electron/`、`surfaces-electron/`、`memory-guidance-electron/`、QA 根的重复运行日志 | 22 | 842,237。旧视觉试跑 9 项，临时源文件 3 项；三个场景旧 failure.png / failure.txt 及半成品 .crdownload；重复的 contract-native.log / surfaces.log / memory-guidance.log。 |
| `accept-shell/`、`auto-qa/{dock,kb,live}/`、`packaged-electron/cold-observation.txt` | 15 | 2,519,530。开发壳旧场景图 02、03、03a、03b、04、05；四组 failure.png / failure.txt；已被成功冷启动替代的观察快照。 |
| `generated-python-cache/` | 508 | 8,930,883。只移除该目录中核对过的 `__pycache__` 字节码。 |
| `client-review/`、`model/` | 7 | 104,712。前者 evidence-client.js、evidence-client.test.mjs、evidence.css、index.mjs、package.json；后者 evidence-model.js、evidence-model.test.mjs。当前维护源码、原附件与回归记录均保留。 |
| `source-keyboard-proof/failure.{png,txt}`、`u-followup/source-diagnostic.log` | 3 | 145,402。被最终通过结果替代。 |
| `u-visual-keyboard-probe/failure.{png,txt}`、同目录 shell-run.log | 3 | 144,353。保留该次成功运行的 JSON。 |
| `u-followup/contract-failure.{png,txt}` | 2 | 未计字节。保留四项成功截图和正式错版本截图。 |

</details>
