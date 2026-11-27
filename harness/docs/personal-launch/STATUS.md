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
