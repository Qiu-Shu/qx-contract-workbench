# 个人律师版实施记录

## 本机法规引用更新 · 2026-11-30

M-20261130-law-local/r1 已接收 U 的六项源码交付，本地产品提交 `a0c29b34d3ca0182c2ca022ddf9e79998ab2bbe2`。安装仍为 0.2.22。模型、客户端和样式按打包清单各部署到两个原有位置，本轮共写入六处一次。设计文档和两项测试随源码接收。专项 61/61 通过。三个运行文件的原始字节可从 `f795ee2` 恢复。当前本机补丁与此前的 0.2.22 候选安装器分开登记，未推送或发布。

日常资料目录 2,924 个文件（92,151,307 字节）和 1 个链接在停机更新前后摘要一致。从原桌面快捷方式正常重开，日常后台实际返回新版 JS 和 CSS，两个原会话文件的旧内容逐字节保留。合成验收也从同一快捷方式打开安装程序，使用独立资料目录。点击同一回答的两处引文分别命中第七条第一款、第二款；第二款正文三句，仅“承办人应当记录查阅时间。”高亮。打开原网页后返回仍为同款同句。合成窗口和宿主已退出。[安装指纹](../../../.local/installed-law-20261130/deployment.json) · [日常窗口](../../../.local/installed-law-20261130/daily-start.json) · [合成点击实测](../../../.local/installed-law-20261130/installed-click.json) · [高亮截图](../../../.local/installed-law-20261130/installed-citation.png) · [原网页截图](../../../.local/installed-law-20261130/installed-original.png)

本次安装版验收结束后，已清理独占的合成资料目录，2,878 个文件共 77,971,280 字节。先解除指向安装依赖的目录链接，再核对安装依赖仍在。截图、点击记录与冻结文件指纹集中保留。[清理明细](../../../.local/installed-law-20261130/cleanup.json)

## 本机升级至 0.2.22 · 2026-11-29

本机已用 11 月 28 日核验过的内部候选，在 `C:\ai师兄平台` 从 0.2.20 原位升级到 0.2.22。安装器退出码 0，注册表与 app.asar 版本一致，安装事务已结束。3,500 项源码、8 项生成物和 41 项包内抽查均与构建记录相符。通过新桌面快捷方式打开后窗口有响应，后台就绪，本机鉴权入口返回 303。

旧程序退出后与首次重开前，资料目录 2,890 个普通文件（88,972,712 字节）及 1 个链接的路径和内容指纹一致。重开后原会话的 210,376 字节逐字节保留，记录末尾追加了 82 字节，模型凭据文件摘要一致。

本轮清理 1 个退役 QA 安装器缓存和 10 个已释放的差分测试目录，共 131 个文件、29,876,566 个逻辑字节。12 个闲置合成测试宿主已关闭，对应的 12 个测试启动进程均已退出。保留正式更新器缓存、版本安装器、升级基线、验收证据和真实资料。此次只升级本机，GitHub 正式发布仍待两项签名通过。[本机安装与清理明细](../../../.local/release-0.2.22-record/local-upgrade-result.json)

## Windows x64 候选 0.2.22 · 2026-11-28

打包源码提交 [f795ee2](https://github.com/Qiu-Shu/qx-contract-workbench/commit/f795ee2df941ef7c56d2ace8c3d47581021ead09) 已快进同步到 GitHub 默认分支，包含远端原有的旧工作台退役记录。本次构建使用同一份干净源码和七个固定升级输入。

| 交付 | 实际结果 |
|---|---|
| 安装器 | `Qunxing-Workbench-0.2.22-Setup.exe`，646,181,412 字节，SHA-256 `107ccb0b00dd0b9635e54a1a4ab307349631da0fe0982a8b82fe5e9c4ceb3914`。一次完整构建，解包 53,325 项与输入一致。 |
| 包内核验 | 41 项源码与 Git blob 字节一致，24 项配置和结构断言通过。覆盖五项实务种子、依据栏两处部署、平台调用组件、28 个 MCP 工具及 v7/rev7 迁移清单。第二台 Windows 的新装、升级实测依用户决定跳过。 |
| GitHub | Release 草稿 `v0.2.22-rc.1`（ID 461588675），目标为上述打包提交。安装器、blockmap、latest.unsigned.yml、release-evidence.json、internal-verification.json、SHA256SUMS.txt 六份附件在上传后均已独立完整下载，字节数和 SHA-256 一致。 |
| 正式渠道 | 公开 Latest 为 v0.2.19，当前客户端公钥实核其公开更新清单签名通过。本机安装登记仍为 0.2.20。当前构建未配置原 Ed25519 私钥，本机个人证书库亦无可用代码签名证书。本次未生成正式自动更新清单、未覆盖安装。 |
| 清理 | 既有测试与备份夹具、旧 0.2.21 候选安装器及 blockmap 共 2,556,828,202 逻辑字节。本次生成的 staging、实解目录和差分中间文件共 23,257,101,249 逻辑字节。合计 25,813,929,451（24.04 GiB），115 条路径逐项复核消失。现用预览、用户数据与备份、集中升级基线、旧 QA 证据和新候选制品保留。 |

本地证据在 `.local/release-0.2.22-record/` 下的 github-source.json、github-assets-verified.json、package-features.json、prior-cleanup.json 和 build-cleanup.json。最终制品在 `.local/personal-release-0.2.22/`。下方旧记录中的 0.2.21 安装器链接用于追溯已退役的原位置，实物指纹和验收记录继续保留。

## M-20261128-01 / r3 · 本轮总表

共享目录 `C:\律师项目\AI-Shixiong-personal-launch\harness\docs\personal-launch`，主机 local。M 单独维护本表及此 checkout 的 Git。P 初次移交的总表 blob 为 `920c83c43f011e9e3e3329872431f22e771d7c2b`；“交付结论”起为保留的历史记录。本轮按用户决定跳过律师审核及第二台干净 Windows 的新装、升级测试。下一步确认 Windows 发布者主体并取得代码签名证书。

**产品提交** `7b4e19f3e248cd9c677f9041c9498316f60595df`，分支 `codex/personal-launch`，两亲本 `7a19096` 与 `0f7e8f8`。**后续验收提交** `4ab2b670c00aef03d6709dfad313298d253ac9d0` 仅更新两条原生账号测试期望。正式安装复查为 0.2.20，旧 0.2.21 候选来自 `05500d2`。本轮未打包、安装或发布。

| 会话 | 工作区、负责人及已收差异 |
|---|---|
| S · `01a216b0-8c1e-7da1-8316-17b0c9088f04` | 独立 `C:\律师项目\AI-Shixiong-five-skills`，`codex/five-practice-skills`，r2/r3 ACK，RELEASED。诉讼、劳动、公司、合规、知产及专用测试冻结于 `0f7e8f8`。126 条路径全部接收，116 项与 S 原 blob 相同。实际沙盒升级、provider、材料/Word 及旧入口已独立核验。[S 分表](STATUS.skills.md) |
| P · `01a21e4d-2da7-7812-9cfb-72b4ebac58a4` | 共享 personal-launch，r2/r3 ACK，RELEASED。r2 的 46 项平台变更含 T04 合同来源与任务绑定、IPC、账号、云、更新和 CI。r3 九条公共接线及 README 按十条指纹验收，另接两条原生账号测试期望。重复资源已核实释放。[P 分表](STATUS.platform.md) |
| U · `01a22091-4cde-7433-8534-64388a2a4ad7` | 共享 personal-launch，r2 ACK，RELEASED。依据栏及业务布局 `65ee58e`、原文归档入口 `e7fba96`、键盘焦点 `db85bf9`。其后入口的 materialWorkspace 已交 P，r3 无前端文件变更。[U 分表](STATUS.ui.md) |

**集成验收。** `node scripts/test-suite.cjs offline` 退出 0。Node 889 通过、19 跳过；Python 630 通过、6 跳过，另有 63 个通过的子测试。`node scripts/test-suite.cjs windows` 退出 0，Node 与 Python 各 57/57。相对个人版父提交的变更范围完全等于 S 的 126 路径；两份 v7/rev7 清单 193/196 项、四段旧指纹，包内专用三条保留；真实 stdio 28 个工具匹配。200 项可发现，164 项可自动调用，36 项历史停用。[离线](../../../.local/m-coord-20261128/r3-7b4e19f3-offline.json) · [Windows](../../../.local/m-coord-20261128/r3-7b4e19f3-windows.json) · [双亲及清单](../../../.local/m-coord-20261128/r3-7b4e19f3-integration-audit.json)

**五项与合同。** 五项在关闭再开 MCP 后回读 12 份归档、6 条笔记、7 份新 Word，54 条引文匹配，跨案 10/10 拒绝。合同在两次真实 Windows Electron 启动间恢复两条意见，v1 双视图命中 60%/50%，无法定位的来源保留正文；导出 409 后重试 200，Word 实物 37,086 字节，原件未变。首轮验收夹具残留旧工具目录，实测同案对照后换为本提交目录通过。[五项](../../../.local/m-coord-20261128/five-replay-7b4e19f3.json) · [合同](../../../.local/m-coord-20261128/r3-src-7b4e19f3e2-summary.json) · [目录对照](../../../.local/m-coord-20261128/r3-7b4e19f3e2-catalog-control.json)

**平台与历史模型。** 依据与键盘 73/73，作用域 54/54，账号/更新 48/48。真实 Harness、临时 PG、模拟上游及双库恢复通过。3 笔模拟结算共 57 microcredit，1 笔中断待核对，无重复发送。原生账号精确断言补充 BYOK 默认模型值后，Electron/Chrome/PG 1/1。S 已有 15 个合成案件、113 次历史 DeepSeek 请求，含断线预留估算 2.19739816 元/原合计 5 元，账单未核。本轮新增模型请求 0。第二台干净 Windows、原生 Mac、签名、公证、远端 CI、真实生产邮件/云部署/账单和试点未验，T11 后置。[平台](../../../.local/m-coord-20261128/platform-7b4e19f3e2/result.json) · [原生账号复验](../../../.local/m-coord-20261128/platform-4ab2b670c0/result.json) · [历史实测](../checks/practice-specialties-20261128.json)

**清理。** r1/r2 累计 17,757,267,656 逻辑字节，含四处共享 staging。r3 测试相关新增 158,828,233，计入 P 两次旧 pytest 12,865,458、P 移交 stdio 954,718、平台临时根 524,420、失败合同夹具三份重复种子 50,976,007、M 的离线 pytest-91 共 93,507,630。另删除已转成最终报告的 M 草稿 `.local/m-coord-20261128/r3-summary-draft.md`，8,065 字节。全轮合计 **17,916,103,954 逻辑字节**，另有 2 个早期文件未计量。历史 21 项未重复统计。原包、基线、演示、QA 运行时、合成原件/Word/证据、用户数据及工作树保留。pytest-89、90 无唯一起源，均保留。[旧阶段清单](../../../.local/m-coord-20261128/cleanup-result.json) · [P 两次 pytest](../../../.local/p-platform-r3/integrated.json) · [移交夹具](../../../.local/m-coord-20261128/r3-p-cleanup.json) · [平台临时根](../../../.local/m-coord-20261128/platform-7b4e19f3e2/cleanup.json) · [重复种子](../../../.local/m-coord-20261128/r3-contract-final-cleanup.json) · [离线 pytest](../../../.local/m-coord-20261128/pytest-91-cleanup.json)

## 交付结论

2026-11-28 已生成 Windows x64 **0.2.21 内部验收候选**。[安装器](../../../.local/personal-release-0.2.21/Qunxing-Workbench-0.2.21-Setup.exe) · [制品与源码摘要](../../../.local/personal-release-0.2.21/release-evidence.json) · [解包核验](../../../.local/personal-release-0.2.21/internal-verification.json) · [验收证据目录](../../../.local/personal-release-0.2.21/qa)。正式安装和卸载登记仍为 **0.2.20**，正式 ASAR 中 updater 仍为 6.8.11。此候选未安装到正式目录，未推送更新或对外发布。

安装器 645,438,947 字节，SHA-256 为 `95556423d1770a8a0f0c4a363b9ac09219b36b2598d3d1d85d616f89d1a8976b`。冻结源码 `05500d294c705ee3ccc9ba68c4cddebc2668e28f`，构建记录 clean=true。独立复核器和 EXE 解包核验均退出 0，53,299 个文件与差分输入一致。Authenticode 返回 NotSigned，更新清单为 latest.unsigned.yml。公开分发仍需 Windows 发布者证书及原更新签名授权、独立环境验证和律师业务验收。

## T00 · 2026-11-28 本机基线

Windows x64。注册表 HKCU 卸载项和安装目录卸载器均为 **0.2.20**。本机正式入口为 `C:\ai师兄平台\QunxingWorkbench.exe`，该文件产品版本 44.8.0 是 Electron 版本，Authenticode 返回 NotSigned。正式 ASAR 的 updater 为 6.8.11。仓库 README 的 0.2.19 是旧发布说明。开发工作使用隔离 Git 工作树，未覆盖正式安装、卷宗或密钥。

| 工作树 / 分支 | 开工时 HEAD | 开工时 git status --short 及处理 |
|---|---|---|
| AI-Shixiong / fix/review-implementation | cc8dfe0 | 干净。主工作树较早，原位保留 |
| AI-Shixiong-contract-evidence / integrate/contract-evidence-delivery | 81f1fc5d999dec65ca680837244fbf4dbbb4d804 | 干净。含庭序命名、合同来源与本机 0.2.20 验收，以此建立 codex/personal-launch |
| AI-Shixiong-word-revision / codex/word-revision-archive | f78a875 | 干净。以 df44c14 合入既有 Word 原稿/接受修订两视图、归档和前端修复。两分支独立用过文件迁移号 5，合并采用 6，保留双边已知摘要与律师自改文件 |
| AI-Shixiong-five-skills / codex/five-practice-skills | dc04825 | 盘点时 42 项已跟踪修改、29 项未跟踪。整棵工作树由技能会话持有。未将其未提交内容复制、检出、清理或合并 |
| codex/delivery-memory-review、feat/case-memory-review | a4219da、01dcfeb | 各自独立的案件记忆分支，本轮未改动 |

保护范围包括 `harness/config/skills/` 与 `harness/workspace-seed/.dsh/skills/` 的 qx-litigation-drafting、qx-employment-review、qx-corporate-records、qx-compliance-work、qx-ip-register，五个 chinese-legal-* 入口，以及该工作树改动的 Python 工具、目录、路由、迁移清单、评测和测试。由技能会话统一交接其改动。后续前端会话从本记录检查导出与引用的公共接线。

T00 实际读取仓库 AGENTS、交接说明、产品与构建 README、锁文件和指定并行会话。Git 查看工作树／分支／HEAD／未提交项，CodeGraph 查询 MaterialStore、CaseStore、凭证和事件日志调用链。两个 test-suite --list 命令退出 0，仅列出清单。Node v24.22.3。未发现已接入的 Mac 原生执行环境。隔离开发目录只检出源码。

## 已有工作及验收顺序

- T01/T02 已有摘要锁定的历史 Windows 安装包、NSIS、Ed25519、差分及完整包恢复。保留原应用身份、资料位置和升级路径。
- T04 选合同付款审查。复用 dc04825 内三组合成付款材料的真实模型、已保存引文和 Word 历史记录，以及 f78a875 的 Word 原稿/修订后视图。既有记录不计本轮新测试，律师尚未签认。来源字段复用 case_id、link_id、version、sha256、read_id、revision_mode 与段落定位。
- T05 独立个人账号包。T06 使用主进程确定的工作区归属。T07 平台模型默认关闭。T08 复用本地 SQLite 和备份/恢复。T09 分开保留源码、候选与原生验收状态。
- T10 生产试点需服务资源、域名、邮件和受邀律师。T11 按计划后置。各阶段单独记证，不把源码实现当作已更新正式产品。

下列实测仅使用隔离合成数据。此次会话真实模型调用次数为 0。所有列出的本轮提交均为本地源码。

## 本轮任务及证据

各项以本地开发分支为准。桌面候选版本 0.2.21，默认使用律师自己的模型密钥。云端账号作为独立服务运行，只有显式设置服务来源的桌面构建才带登录入口。正式 0.2.20 不含下表本轮新增内容。

| 任务 | 实际交付与主要文件 | 验证和边界 |
|---|---|---|
| T01 运行时来源 | `5c80eae`、`935d206`、`8694826`、`fa0dc6b`。见 `packaging/runtime-manifest.json`、`bootstrap.lock.json`、`stage.cjs`、`verify-runtime-manifest.cjs`。记录 Windows x64 构件的精确版本、来源、校验和、许可证、上游替换情况及补丁前置摘要。 | Windows staging 校验 0.2.14–0.2.20 七份基线、三项继承补丁和真实 ASAR 内容，成功生成 3,473 项源码记录。包内 Node 更换为经独立校验的上游输入。Astral Python 3.12.14 独立验证了 PDF、DOCX 读取和导出；当前 Windows 文档及共享 Python、Office 运行时沿用已校验的发行基线。 |
| T02 Windows 发布及升级 | `935d206`、`4502d2d`、`0df2028`、`5690e08`。更新至 electron-updater 6.8.12 / builder-util-runtime 9.7.1。安装身份、用户目录与 Ed25519 更新公钥沿用。发布构建须核验 Windows 代码签名及原更新密钥。 | 实际包内 Node 启动 Harness 0.2.2-alpha.2 和 Office 初始化均退出 0。合成 NSIS 安装器在隔离路径做新装、两条升级、升级中断和非空目标拒绝。更新及打包定向 Node 测试 67/67。测试前缀与正式目录独立。正式签名与另一台干净 Windows 未验。 |
| T03 Mac arm64 | `f8e4ff3` 及 `2ca5fb9` 增加 Keychain 接口、路径选择、进程组和关闭握手，Mac 构建位于 `packaging/mac/`。 | Windows 主机实核上游文件 SHA-256、许可证、Mach-O arm64 与目标 wheel 兼容性。macOS 原生首次启动、Keychain 授权、Word/PDF、签名、公证、Gatekeeper 与整包更新均待实机。 |
| T04 合同付款审查 | `df44c14`、`caa696a`。复用案件、资料版本、段落引用、两种 Word 修订视图和保存的审查意见。当前案件结果卡可直接生成 Word，再次导出读取已保存正文。 | 25 项定向 Node、34 项 pytest 另含 10 个子测通过。真实 Harness + Python MCP + Chromium 在合成合同验证原稿和接受修订视图、双窗口、段落高亮、原文件摘要、Word 失败后重试。见 [两视图与导出记录](../../.local/word-revision-ui-5KuOAr/report.json)。历史三组模型仅作既有依据，本轮律师业务签认待办。 |
| T05 个人云 API | `a00d7c7`。在 `cloud-api/` 独立使用 Fastify 5.12.8、Better Auth 1.7.28、PostgreSQL。服务端校验邀请，提供验证邮件、密码重置、个人信息、停用、注销申请与处理。 | `npm run typecheck`、`npm run build`、`npm test` 均退出 0；实际临时 PG 17.12、受限运行角色，6/6。独立 Chrome 用户目录的注册到重置 1/1。邮件由测试接收器处理。 |
| T06 账号与工作区 | `03a235b`、`359c3ae`、`2ca5fb9`。见 `desktop/personal-auth.cjs`、`personal-profiles.cjs`、`personal-session-storage.cjs`、`installed-stop.cjs` 和 `bridge/host_job.py`。旧工作区绑定需选择，按 profile 打开数据和 BYOK。切换前必须确认旧进程树退出，并使过期回调失效。 | 真实 Electron 44.8.0 和临时 PG 跑 PKCE 及 A/B 隔离，包含旧盘不可用、离线重启、密钥和文件归属、过期和重放。系统发起的协议分派由测试 IPC 替代。Windows 原生 Job Object 的父子孙进程、超时和中止场景 7/7；该组使用真实 Python 可执行文件。 |
| T07 平台代付模型 | 按本期 BYOK 和计划第 9.1 节，服务端平台模型入口关闭；未加入代付、余额与扣费。 | 云 API 测试验证关闭时 HTTP 503。启用此模式之前仍需完成代理、配额预占、幂等、流式中断、结算和独立费用验收。 |
| T08 诊断及恢复 | `54a4be3`、`54f5085`、`5625213`、`a00d7c7`。诊断使用白名单元数据，原始子进程输出不会写进导出包。SQLite 迁移前保存一致快照并限量，失败时保护原库，恢复默认写入新文件。账号生命周期与 PG 恢复见 [云服务说明](../../cloud-api/README.md)。 | 诊断/主程序定向 24/24。两个独立临时 PG 间真实 `pg_dump` / `pg_restore` 恢复登录和停用状态 1/1，未操作生产数据。仅记录在本机验证的恢复。 |
| T09 CI 与制品 | `cb5fa9a`、`5690e08`。PR 的桌面与云检查分开。候选工作流限默认分支手动触发，构建机保管旧版本输入。分组依赖更新。安装器、blockmap、清单与摘要一起归档，比较验收制品可用 `node packaging/verify-candidate.cjs <目录> <获批commit>`，正式签名检查另加 `--publisher <证书指纹>`。 | 4 个 YAML 在本机解析通过；制品复核测试 1/1，覆盖源码、清单、二进制不匹配和无签名提升拒绝。GitHub Actions、远端受保护环境及长期发布存储均未实际启用。 |
| T10 服务部署与试点 | `a00d7c7` 的 `cloud-api/Dockerfile`、迁移、角色授权及备份恢复说明可供测试部署使用。 | 本地 Node/PG 可运行。生产域名、TLS、邮件发件账号、托管 PG 与备份告警、部署授权和受邀律师尚缺；无采购、对外发信或公开部署。 |
| T11 小程序 | 依计划后置。 | 未实施、未测试。 |

本机复核可使用 `harness` 下的 `node scripts/test-suite.cjs offline`、`node scripts/test-suite.cjs windows`、`node evals/quality-baseline/run.cjs`；后者缺省为脚本模式。Promptfoo 本轮 24/24、0 错误；[网络核验](../../.local/quality-baseline/2026-11-27T19-06-50-362Z-6ecd7c31/network-summary.json) 显示模型请求 0，法律质量仍待律师审阅。云端还可在 `cloud-api` 下使用 `npm run test:browser`、`npm run test:electron` 和 `npm run test:restore`。

## 冻结后的复测与交接

Windows 候选源码为 `05500d294c705ee3ccc9ba68c4cddebc2668e28f`，冻结时 Git 工作树干净。T03 的 Mac 打包提交是 `05500d2`，T08 旧库迁移补充提交为 `a3c5aee`，T04 已保存版本和并发导出补充提交为 `1024d58`。

| 复核项目 | 运行入口及实测结果 |
|---|---|
| Windows 专项 | `node harness/scripts/test-suite.cjs windows` 退出 0。Node 57/57，Python 57/57。使用真实包内 Python、固定 hdiff 工具、独立合成路径。 |
| 全部离线测试 | `node harness/scripts/test-suite.cjs offline` 退出 1。Node 834 项，814 通过、19 跳过、1 失败。Python 601 通过、6 跳过、1 失败，另有 68 个子测通过。详见工作树根目录 [.local/frozen-offline.log](../../../.local/frozen-offline.log)。跳过项包括需要另行启动的加密备份容量/中断、外部 PG/Hindsight、固定 Harness 恢复载荷、历史证据等条件。跳过不计通过。 |
| 两项离线失败 | Node 的 `evals/quality-baseline/network.test.cjs` 在 Windows 创建测试子进程时返回 `EPERM`，该项覆盖的网络拦截分支未取得通过证据。Python 的 `test_sparse_chunk_ordinal_is_not_a_page_offset` 在开工基线 `81f1fc5` 单独运行同样失败。夹具在案件材料已归档后只改 live 索引的 ordinal，归档版本保持旧序号，引用核验拒绝生成草稿。这两个诉讼文件正在五项 skill 工作树中开发，交接时分别覆盖“归档前已是稀疏序号”和“归档后索引漂移”。 |
| 合同结果卡 | 修复后 71 项 Python、8 个子测通过，真实 stdio MCP 核对目录声明和服务工具 1/1，来源、目录和迁移定位 Node 18/18，退出均为 0。冻结后再次用真实 Harness、MCP 和 Chromium 操作严格键盘流程，核对四处 Word 原文。同一意见 ID 的旧卡片回查与导出都返回 409，未生成文件；新进程重读后导出成功。模拟磁盘失败得到 409 后重试返回 200，四个并发同名导出各有独立回执。最后的 Word SHA-256 为 `af80b8573966ed9aa3de31a51a07b3afd918e8deb14699cad7083512c0381acb`。[严格界面复测](../../.local/word-revision-ui-O6Yz7k/report.json) |
| SQLite 与资料迁移 | 实测包括旧数据库首次增加案件、知识和庭审表；迁移未提交前另一进程的操作；磁盘提交失败后保留原有三个快照；恢复目标并发出现新文件时保留该文件。精简 CI 依赖环境下，SQLite 专项 8/8。若恢复，应先恢复到新文件并核验，再决定是否允许重试现库迁移。 |
| Mac 来源及更新适配 | Windows 上 4 个固定上游归档、118 个 PyPI 实物、237 个原生成员校验通过；Darwin 目标 pnpm 安装 616 包，另核对七个原生 npm 包的 10 个 arm64 文件。Mac 配置和更新交接 Node 4/4，Python 校验 3/3；Windows 上调用原生构建入口按预期拒绝。最低目标为 macOS 14、Apple Silicon。未生成 DMG/ZIP。原生启动、Keychain、邮件登录的系统协议分派、完整更新、签名公证、Gatekeeper 和外置资料卷导出均待实机。[构建与原生验收入口](../../packaging/mac/README.md) |
| PR 检查 | 本机以锁定依赖运行更新后的桌面 PR 定向列表，71/71，0 跳过。相关触发路径覆盖前端补丁、插件和业务测试；独立云服务有自己的 PR 检查。工作流尚未在 GitHub 执行。开发打包工具的 npm 安装报告 7 个中等严重性依赖告警，未在冻结制品上自动升级。 |

**五项 skill 和前端交接。** 五项开发目录继续由原会话持有。本轮未在该工作树检出、合并、写入或提交。业务流程使用已有合同审查，三个历史真模型样例见 [11 月 26 日复核](../2026-11-26-contract-adversarial-review.md)。本轮真实模型费用为 0 元。律师质量评审与独立机器试点仍待办。

后续前端从本分支建立独立工作树即可复用已完成接线。保留 `desktop/integration/contract-compare-client.js` 的已保存结果卡和原文按钮，`contract-compare-api.mjs` 对当前会话、案件、正文版本及引文的核验，以及 `setup.html`、`setup-preload.cjs` 中的可选个人账号入口。与五项技能会话集成时须按工具逐项合并共享的 `bridge/business_server.py`、`bridge/server.py`、`plugins/lazy-mcp/catalogs/qx_legal.json`，并对照正式 MCP schema，不宜整文件互相覆盖。

## 最终制品复核

- 最终 staging 及构建均退出 0，分别用时约 3 分 45 秒、12 分 10 秒。解包复核后对包内真实 Node、Harness、Office 启动及版本进行检查；ASAR 读取到 0.2.21、electron-updater 6.8.12、builder-util-runtime 9.7.1。默认 R1 制品未设置个人云来源。
- 七份真实发布基线 0.2.14、.15、.16、.17、.18、.19、.20 在隔离副本中回放升级均退出 0，逐个结果在候选的 `qa/upgrade-0.2.xx.json`。以本机正式版本为例，0.2.20 差异 58 项，53,241 个未改文件的标识、修改时间和长度保持一致，另外添加的用户文件也保留。合成 NSIS 的原生安装和中断恢复另行测试；此处没有在用户真实系统执行发布安装器。[0.2.20 升级回放](../../../.local/personal-release-0.2.21/qa/upgrade-0.2.20.json)
- 打包及更新定向 68/68，0 跳过。独立解包载荷使用其自身 Python 验证 T04/T08 为 15/15，路由 1/1。实际 MCP stdio 的 12 次调用、原生 Electron 首开、Office 初始化成功。Chromium 在两个窗口尺寸验证付款原文和返回焦点。[包内测试](../../../.local/personal-release-0.2.21/qa/final-bridge.log) · [包内 MCP](../../../.local/personal-release-0.2.21/qa/installed-mcp.json)
- 出包后补充 CI 触发范围 `5d965d4` 和 UI 验收脚本 `e91f9a9`。原脚本按旧品牌弹窗名称等待，会提前进入历史侧栏检查。修订脚本等到实际按钮消失和会话挂载，再用一次 Enter 展开侧栏。仓库版已独立重跑通过，报告 SHA-256 为 `1a695b6be93a15494112f3c582e3df9acad76e801b6da6aef6355ff246e3b9bd`，对应 Word SHA-256 为 `76b5fa4a606411174491e909be09aa93093c69ad5ee451cfff7afa9507b59c50`。[结果卡验收](../../../.local/personal-release-0.2.21/qa/contract-saved-review.json) · [合成 Word 实物](../../.local/word-revision-ui-EsUxOo/合同审查意见.docx)。这两个交接提交及本记录晚于候选构建，产品源码仍取上述冻结提交。

本轮 R1 交付级别为 Windows 内部工程候选，R2 交付级别为本地个人账号工程验证。生产域名、真实邮件、云备份告警和生产部署/受邀律师试点未验。T07 平台代付功能保持关闭，T11 后置。

**本地空间。** 自动审批策略拒绝递归回收已核对路径的 21 个打包/回放临时目录及另一个独立 QA 载荷，未执行删除。21 个目录逻辑大小合计 34.68 GiB，升级树共享硬链接；单独的 `.local/qa-payload` 约 1.41 GiB。另保留一套 `.local/verified-downloads` 约 4.02 GiB 的校验下载缓存，含仍需作为升级输入的历史制品。目录未纳入 Git。[打包和回放目录明细](../../../.local/personal-release-0.2.21/qa/retained-intermediates.json)
