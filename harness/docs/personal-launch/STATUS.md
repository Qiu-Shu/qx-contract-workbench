# 个人律师版实施记录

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
