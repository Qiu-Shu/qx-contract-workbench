# P 平台交接 · r3 RELEASED

ACK M-20261128-01/r3。共享分支 codex/personal-launch，父提交 7a1909632e3935f84f3fb5a7b6fe734438a92638，S 提交 0f7e8f856719489de38ef82c4982af742bb21c5e。P 已完成四处内容冲突、公共接线九条及 README 的核对，M 已接收，交付路径和资源现已 RELEASED。Git 和总表由 M 写入。COORD_ROOT 为 C:\律师项目\AI-Shixiong-personal-launch\harness\docs\personal-launch。

| 工作树路径 | 冻结 Git blob | 已完成的集成 |
|---|---|---|
| harness/bridge/business_server.py | `92f0ed94fa91693fa9362d68fc9c31b14854ee87` | M 已按冻结版本提交 |
| harness/config/skill-quality-upgrades.json | `fe704a80b47a0d99005d63594c19f60b95619020` | M 已按冻结版本提交 |
| harness/packaging/payload-config/skill-quality-upgrades.json | `8e927ad0a2e199ae317c4c8afc2257270bded9d2` | M 已按冻结版本提交 |
| harness/desktop/installed-migrations.cjs | `1de6c8695d18d37c286d6fbd72da0d9b45334364` | M 已按冻结版本提交 |
| harness/desktop/skill-quality-migration.test.cjs | `15f0a45a709f304e7ed5cf4d6888bc0c7b278ecf` | M 已按冻结版本提交 |
| harness/plugins/lazy-mcp/catalogs/qx_legal.json | `4ce61c9e5d747c8e0d06ff434dce03d18454d799` | M 已按冻结版本提交 |
| harness/bridge/test_source_bound_mcp.py | `fd018b53240e76ddb61446eb1fe400f4a19c655e` | M 已按冻结版本提交 |
| harness/config/workspace-AGENTS.md | `27ebd073dc2115f359b4749a9294c8325bfc62be` | 自动合入已提交 |
| harness/workspace-seed/AGENTS.md | `9e3397de41ef1b3a6d639870185c5e2503e4067e` | 自动合入已提交 |
| harness/README.md | `4a73be421d2ec83e6131f457bf1a5198e279e3cc` | 自动合入已提交 |

**T01–T02、T04、T09。** 两份迁移清单合至 v7/fileRevision 7，开发清单 193 个文件条目，包内 196 个。包内另有三条窄路由、独立 sourceBaseline，两侧既有条目和四段已知指纹均已核对。恢复 stock 提示时保留律师 Markdown 围栏内的示例、修改过的技能及 CRLF。三路真实父版源码、种子及清单先执行原版迁移，再升级至 v7/r7；第二次启动文件字节不变。实际 Python MCP 的 28 项工具与懒加载目录逐项核对，补回诉讼文书工具遗漏的保存与回执说明，并扩展原 stdio 回归至全部工具。五项专业方法继续使用 S 的交付。三份自动合入文档逐字匹配独立三方合并结果，保留 36 条停用记录。

| 复核入口 | 实际结果 |
|---|---|
| [三版实际升级脚本](../../../.local/p-platform-r3/parent-upgrade-replay.cjs) 和 [回执](../../../.local/p-platform-r3/parent-upgrade-replay.json) | 3/3，退出 0。P v6/r6、S v7/r5、共同基线 v6/r4 均升级成功；重启无二次改写。 |
| [业务 stdio](../../../.local/p-platform-r3/business-stdio.log) 和 [目录、归档、Word 回执](../../../.local/p-r3-stdio/stdio-results.jsonl) | 28/28 工具，双 Word 视图读到原稿 60% 与修订稿 50%；移走原件、进程重启后可回读；37,033 字节 DOCX，错选存档回执被拒。 |
| [专业链与导出](../../../.local/p-platform-r3/specialty-and-export.log) | 退出 0，41 通过、14 个子断言通过、1 跳过，缺旧原仓绝对路径。 |
| [路由与作用域](../../../.local/p-platform-r3/skill-discovery-and-scope.log) | 退出 0，23/23。 |
| [安装迁移](../../../.local/p-platform-r3/installed-upgrades.log) | 退出 0，35 通过、2 跳过，分别缺本机历史路由记录和基线样本。 |

[冻结清单、指纹、命令和退出码](../../../.local/p-platform-r3/ready.json) 的 SHA-256 为 7987ca97d86a3851b9c3189ac3c38396e94ce399a5a2d91fba372f176923fb85。M 接收的产品提交为 **7b4e19f3e248cd9c677f9041c9498316f60595df**。已实查两个亲本、10/10 个 Git blob 与九份证据 SHA，索引冲突为 0。[集成核对和资源移交](../../../.local/p-platform-r3/integrated.json)，SHA-256 为 01f4b2446d050c5ae81b73f4b0447cebc0b8d1da4ccb246277a2e3883eedb654。

P 测试进程已结束。正式安装仍为 0.2.20。M 在产品提交 7b4e19f 运行[离线回归](../../../.local/m-coord-20261128/r3-7b4e19f3-offline.json)与[Windows 回归](../../../.local/m-coord-20261128/r3-7b4e19f3-windows.json)，均退出 0。[Windows 原生合同记录](../../../.local/m-coord-20261128/r3-src-7b4e19f3e2-summary.json)绑定两次退出重开、归档双视图及 Word 失败重试后的文件摘要。

P 自清两个合成 pytest 目录，204 个文件、12,865,458 逻辑字节。[M 回收余下的 12 个文件](../../../.local/m-coord-20261128/r3-p-cleanup.json)，954,718 逻辑字节，已复核目录不存在。原登记 34.68 GiB 的 21 处打包和回放路径逐项核对为 21/21 不存在。M 随后清除[离线专项临时目录](../../../.local/m-coord-20261128/pytest-91-cleanup.json)和[失败合同夹具的三处重复种子](../../../.local/m-coord-20261128/r3-contract-final-cleanup.json)。本次协调累计可计 17,916,095,889 逻辑字节，历史清单未重复相加。

## r3 原生账号测试补项 · RELEASED

唯一测试路径 harness/cloud-api/test/electron.test.mjs。以产品 7b4e19f 为父提交，M 单独接收为 4ab2b670c00aef03d6709dfad313298d253ac9d0，复核仅一个文件。两处 deepEqual 保留账号和状态断言并补入 platformModel:null。原 blob 8c6f7af7159225587bce41a913b3581eef2385df，提交 blob 与冻结值 2491d1454b5f1a189748daaa6cbb3b5662b17b86 一致。P 的 node --check 和 git diff --check 均退出 0。M 用真实 Electron、独立 Chrome 和临时 PostgreSQL 复跑该入口，1/1 通过，退出 0。P 已释放该路径。[原生账号回执](../../../.local/m-coord-20261128/platform-4ab2b670c0/result.json)

## r2 历史交接 · RELEASED

ACK M-20261128-01/r2（已于 r1 首次接入）。COORD_ROOT 为 C:\律师项目\AI-Shixiong-personal-launch\harness\docs\personal-launch。工作区 C:\律师项目\AI-Shixiong-personal-launch，分支 codex/personal-launch。M 独写 Git 和总表。总表初次移交 blob 920c83c43f011e9e3e3329872431f22e771d7c2b，原内容由 M 保留。P 未暂存、提交、切分支或合并。独占交付文件和运行资源均已 RELEASED。

P 交付落在产品提交 **9202486d67184d382aeee4e5c26785f3dcffe08f**。本机复算了 46 条最终文件路径，每条源码/测试 blob 都与对应冻结清单及该提交一致。M 正在此版本开展综合验收。P 的证据可从 [集成文件指纹](../../../.local/p-platform-r2/integrated.json)、[平台测试与文件清单](../../../.local/p-platform-r2/platform-ready.json)、[作用域清单](../../../.local/p-platform-r2/scope-ready.json)、[Word 导出清单](../../../.local/p-platform-r2/export-ready.json) 复核。集成指纹文件 SHA-256 为 dc47995c6e4bdbf0d3dd7dd31f70172299f8f86122086c0b2afa48532c956b99。

| 任务 | M 接收的改动 | 本轮实际验证 |
|---|---|---|
| T00–T02 | 沿用已校验的 Windows 运行时、原更新身份和七份基线。现有内部 0.2.21 候选出自 05500d2。 | 正式注册和安装目录为 0.2.20。前批 Windows 安装升级与整包比对保留在总表。本批未打包、安装或发布。 |
| T03、T09-A | 2c0e221。带个人账号的 Mac 构建声明登录回调并复核构建后 Info.plist。Windows 候选 CI 实解安装器、逐文件比对并留报告。 | mac.test 5/5；Windows 运行锁定 builder 对官方 plist 生成字段。真实 Mac 安装、Keychain、签名、公证及远端 Actions 待验。 |
| T04-A/C | 4d12d46、a58a8d7。Word、PDF、TXT 能按原始版本、链接、摘要、片段与回执定位，原件替换或删除后仍能打开归档。U 接收显示与交互。 | 来源检查 3/3；U/M 已在开发 Electron 联验。缺失回执或版本不符返回明确原因，保留自然语言成果。 |
| T04-B | 48f026e。合同、接待、办案、庭审及已绑定普通会话在请求发出前固定案件和材料版本。未绑定普通聊天不会建项目，晚到工具结果不能写入另一案件。 | 54/54。实际 Harness、Python 和 SQLite 两次冷启动；同案更换至 v2 后仍读 v1。3项待核来源保留正文，拒绝1笔错案写入，冷启自动补发0，A、B各1条已存笔记。[原生烟测](../../../.local/p-platform-r2/business-scope-smoke.log) |
| T04-D、T08 本地 | 9202486。修复同一时间保存多条客户意见时，默认 Word 偶发导出旧回复。分页、搜索、导出沿同一入库次序，律师仍可指定历史记录。 | 固定时间和反序 UUID 复现原故障。实际生成并回读 Word，导出与 SQLite 迁移/恢复 15/15，0跳过。[修前](../../../.local/p-platform-r2/export-tied-red.log) · [修后](../../../.local/p-platform-r2/business-export-recovery.log) |
| T05–T07 | 2affcfa。复用个人账号和现有 Harness provider。用户在原生账号入口查看额度、选择平台或切回 BYOK。单步 UUID、持久发送意图、主进程中继、服务端预占和幂等结算接通。断网或云端缺行可在本机查原请求。 | 桌面41/41、provider 7/7、账号6/6、平台2/2、端到端1/1，各自0跳过。真实 Harness 加载 qx-contract-review，测试供应商收到实际工具回执。3笔模拟结算合计57 microcredit，另1笔收单后首响应前中断，冷启显示待核对，仅发一次。第二账号看到0条旧记录。真实外费0。[端到端记录](../../../.local/p-platform-r2/desktop-cloud-skill.log) |
| T08 云端、T09、T10 | 2affcfa。受控额度/停用/人工核对命令、105笔待核对的稳定分页；增量维护恢复与部署检查。 | 临时 PG 17.12 间实际 pg_dump/pg_restore，账号与账本恢复各1/1。旧快照缺行时默认关闭，重发503、上游总计1次。TS、构建、3个CI配置解析退出0；编译后部署入口使用受限数据库角色，1/1。生产域名、TLS、邮件、备份告警、WAL与可信供应商对账、真实收费均待验。若人为误启旧恢复库，程序无法自行识别。 |
| T11 | 小程序本轮后置。 | 未执行。 |

## 外部依赖与清理

- 正式 0.2.20 与旧内部候选均未包含本批。律师审核按用户指定跳过，未记认可。第二台干净 Windows、Apple Silicon 原生验收以及最终安装器归 M 统一安排。
- S 未给冻结交接。五项专业 skill、S 工作树和 8 条跨分支公共文件由 S/M 继续持有。以共同基线按 files.path 比较升级清单，P 有5条变化、S 有6条，路径交集为0；迁移版本、命令与用户自改仍需合并后实测。
- P 已释放 .local/evidence-ui-integration/stage 下的 base、upgrade-bases、container、upgrade-containers 四处。历史清理表21项目录已由 M 查实，集中七份原始升级基线、当前候选、U 演示及 QA 输入仍由 M 保管。P 已停止测试进程，释放对 .local/qa-payload、.local/ci-py、PG 客户端、已有 cloud-api/dist 的占用，仅保留小型合成日志与冻结证据。
- 两个早期合成探针共 209,182,837 字节。路径为 C:\Users\admin\AppData\Local\Temp\qx-t04-real-ce0d159950854232915ad2a010b1ae3a 和 C:\Users\admin\AppData\Local\Temp\qx-flow-z5zs0l。进程已退出且无残留接点。对两处精确路径的 PowerShell 递归删除被自动审批拒绝，原因为 rejected: blocked by policy，已登记保留给 M。本轮不计入释放量。
