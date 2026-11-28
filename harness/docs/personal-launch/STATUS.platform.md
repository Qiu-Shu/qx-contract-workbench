# P 平台交接 · RELEASED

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
