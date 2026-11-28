# 群兴法律工作台（历史版本）

律所现用 [AI 师兄 Harness](harness/README.md)。复现旧版构建器、启动器或手工浏览器验收程序时，请使用其所属历史提交。下文保留当时的交付记录。

2026-11-01 法律方法第一批 B 已完成源码与隔离验证：现有合同引擎加入正文分流、NDA/供应商方法及同任务组合成果，逐条原文/立场/风险/修订候选保存；无批准标准不绿，SaaS/DPA、URL和零正文附件明确未覆盖。旧C4与排队历史兼容，补件保持任务及旧成果。208个不同后端用例最终分批通过（新增30），桌面454及四开发门通过；两项独审缺陷已关闭，首次失败及修复保留。未提交、推送、安装或调用真实模型；律师质量A/B、批准政策桥接、全仓长路径问题与伙伴模型仍待办。[结果与限制](docs/testing/unified-plan/20261101/legal-method-phase-b.md)。下一批为刑事专项方法。

2026-11-01 法律方法第一批 A 已完成源码与关联验证：版本化引用校验、时间线候选、待核陈述、保存/回读/Word/恢复同源校验已接入明确请求；既有人工审核底稿保持。35 项新增含于 257 个关联用例最终分批通过，桌面 439 项及四开发门通过，独立复核发现已关闭。首次回归内存/授权异常与复验记录保留；全仓运行中断后，深目录 SQLite 备份恢复失败已复现并单列待办，未宣称全仓通过。未提交、推送或更新安装版，真实模型 A/B 与律师验收待办。[结果与限制](docs/testing/unified-plan/20261101/legal-method-phase-a.md)。下一批为合同专项分流；伙伴模型接口继续待办。

2026-11-01 律师客户接待与四能力已接入桌面及服务台微信，并原位升级 0.6.0：客户接待、案件整理、合同审查和庭审准备按指令自动分流；共享接待提示词版本化，每批一次授权执行，后续批次持续推进。独立复审发现的 Jev/显式 workflow/旧事项否定绕过及微信多事件旧肯定回取均已修复；受影响后端874项、前端全套、桌面419项及独立复审通过。打包服务台11组、Jev重启4组通过；安装613文件一致，备份94资料文件，7个重要文件、旧90表652行保留，2条模型未知和1条微信未知未重发。真实微信全链路、真实模型中文质量和律师法律质量仍待。[实测与交接](docs/testing/legal-reception/20261101/README.md)。

2026-10-31 已接续完成服务台微信、共享 Jev 与不限额度 DeepSeek 设置，并原位升级 0.5.8：微信连接属于整个工作区，连续消息归集约5秒，明确等待/开始后再执行；Jev 保存后完全退出再启动的设置白名单问题已修复。桌面419/419、受影响后端731项、真实 Electron 9组、打包版11+4组检查通过；安装613文件一致，备份91资料文件，旧81表564行和6个重要文件保留，2条模型未知及1条微信未知未重发。当前仅完成合成业务与安装验收，手机实际多附件业务、Jev 中文质量和律师法律质量仍待。[实测与交接](docs/testing/service-weixin/20261031/README.md)。

2026-10-30 已原地安装并打开 0.5.5：修复空白聊天本人微信连接，增加事项记录对话删除，取消逐次发送弹窗和附件勾选/用途，选择文件后回车上传；上传期间新写文字不会误发。复用同伴前端、现有归档和后台权限。三项改造独立 Spec/Quality 通过，实际冻结包虚构合同生成/Word 导出、当前与其他聊天删除/历史保留、二维码显示/断开补验通过；首轮删除等待不足未伪称整体通过。安装前后90资料文件保留，656程序文件一致，启动后旧81表159行及5受保护文件保留。原用户合同无效响应的具体原因未证实，不自动重发；升级后本人扫码/收件及法律质量仍待。[实测与边界](docs/testing/interaction-repair/20261030/README.md)。

2026-10-30 已原地升级并打开 0.5.4：修复冻结包漏带 SSL 策略文件导致的微信暂停/模型未知结果，以及微信普通消息新增字段被拒绝的问题。沿用同伴前端；513 项关联回归及最终 63 项重叠定向检查通过，独立 Spec/Quality 双通过。实际冻结包 5 项连接/格式检查及真实模型历史成果回读通过（回读 0 新请求）；此前仅新增 1 次虚构 DeepSeek 请求并成功保存。89 份资料文件安装前后未改，656 程序文件匹配，首次启动保留旧 81 表105行及4份受保护文件。原未知请求不重发。当前已打开登录页，升级后本人扫码和真实测试口令收件仍待；真实附件业务、法律质量未由本轮验收。[实测与边界](docs/testing/personal-weixin-m6/20261030/desktop-054.md)。

2026-10-28 本人微信 M6 桌面源码已接续收尾：现有聊天内可发起本人微信连接，本机二维码、验证码、固定当前聊天、断开及状态刷新已接线；保留未发送草稿和未保存主合同选择，二维码失败后可明确手动恢复。完整桌面409/409、助手前端416/416、Python全仓7381通过/3跳过/1警告、四开发门和三档窗口组件验收通过；首轮失败及修复见[阶段证据](docs/testing/personal-weixin-m6/20261028/README.md)。当前安装版0.5.1尚未包含 M6，未重新打包；产品内本人扫码、真实模型业务及律师法律质量仍未验收。[白话交接](docs/plans/2026-10-28-personal-weixin-m6-handoff.md)。

2026-10-28 统一聊天已接真实模型：首次原生设置材料范围后，一次发送得到合同意见；同任务可追问，客户回复、案件时间线与起诉状、有限庭审推演均以独立虚构材料完成真实 DeepSeek 源码 Electron 验收。接待补充、更正与成果保留来源及待核状态，可下载 Word；停止、归属歧义及人工档案保护通过回归。已原地升级本机 0.5.1，651 个安装文件一致，现有资料保留，安装程序历史成果回读与新建虚构场景通过。WorkBuddy 用于工程复核。随后本人微信扫码、文字、虚构附件下载解密和固定回复实际收到均完成；仍待接入业务任务，律师法律质量未验收。[模型及安装验证](docs/testing/direct-model-mvp/20261028/README.md)、[真实微信通道记录](docs/testing/personal-weixin-live/20261028/README.md)。以下旧版本说明为历史记录。

2026-10-26 恢复发布故障新增诊断证据：已捕获6次首次rename自然拒绝，76项关联测试通过但不能关闭间歇故障；产品代码未改，WIN-PATH-02及原生AV仍OPEN。[诊断记录](docs/testing/restore-publication/20261026/README.md)。待收件UI完成状态及安装版0.4.1保持如下。

2026-10-26 D2g5h待收件界面完成：明确原目标、20条分页、首条顺序分发，未知结果只查回执，跨操作及离开保护已接入。85项不同Python、444项Node（前端443+几何脚本1）、7项独立探针、四开发门与本机合成浏览器通过；独审2项校验问题已修复，最终双轴0遗留。[实测证据](docs/testing/weixin-pending-ui/20261026/README.md)。安装版0.4.1未更新；可信微信、下载解密、E模型许可、WIN-PATH-02与原生AV仍待。远端状态见[同步回执](docs/testing/weixin-pending-ui/20261026/github-sync.md)。下方为历史阶段快照。

2026-10-26 D2g5g待收件列表服务与HTTP已完成：明确根/历史目标、严格分页、已分发游标续页、元数据脱敏及恢复阻断；独审发现的目标归属缺口已RED→GREEN修复。198项不同Python、4项独立探针与四开发门通过，双轴0遗留。[实际证据](docs/testing/weixin-pending-list/20261026/README.md)。本片未接UI、未更新0.4.1；WIN-PATH-02/原生AV、可信微信及模型许可仍待。同步状态见[回执](docs/testing/weixin-pending-list/20261026/github-sync.md)。

`dhb_law`已整合至主分支并同步GitHub，源码`042b9d3`提交/树回读一致；原待收件WIP已恢复，主目录57项补验通过。[合并同步回执](docs/testing/dhb-law-integration/20261026/github-sync.md)。

2026-10-26 `dhb_law` 集成验证通过：接待/历史/Word导出、事实证据及待补跟进三提交纳入候选；修复13项历史升级夹具回归、1项Windows编码问题，并补正1项共同基线旧断言。572项不同Python、388前端、369桌面逻辑与四项开发检查通过，双轴独审无确认问题。[本轮证据](docs/testing/dhb-law-integration/20261026/README.md)。原聊天待收件WIP保全并保持未提交；安装版0.4.1、WIN-PATH-02及原生崩溃状态不变，合并与远端同步以后续回执为准。

2026-10-25 D2g5f已接待收件附件明确选择本对话已上传DOCX/PDF，沿原resolution保存、原收件不覆盖，丢ACK只GET；材料旧通知回退缺陷经独立RED→GREEN修复。根4短组237不同Python：236PASS/1既有WIN-PATH-02 FAIL（含22新），293Node（60新）/四门/真实本机合成浏览器通过，交叉独审0遗留，[实际证据](docs/testing/weixin-media-selection/20261025/README.md)。可信微信/下载解密/pending列表/E许可待，0.4.1未更新，全仓长进程/安装版/真实账号模型等NOT_RUN，WIN-PATH-02和原生AV仍OPEN。产品`958b8e6`已正常推送，远端SHA/tree及5,761条目一致，[同步回执](docs/testing/weixin-media-selection/20261025/github-sync.md)。

2026-10-25 D2g5e已接根CID固定descriptor明确分发/精确找回HTTP：最终事务核root归属，固定目标当前ACL、9字段脱敏回执、精确恢复GET与丢ACK只查；旧guard/schema19保留。7短组23模块701不同Python（含64新）/四门通过，整体独审0确认及5独立HTTP探针通过；[实际证据](docs/testing/weixin-dispatch-http/20261025/README.md)保留首次不稳定61/3、夹具修正及64整组重跑、未用HTTP测试模块的摘要差异。无新UI/列表/真实微信；可信绑定、下载解密、pending附件选择/E许可仍待。0.4.1未更新，全仓/Node/浏览器/安装版等NOT_RUN，WIN-PATH-02/原生AV仍OPEN。产品`dd46b6a`已正常推送，远端SHA/tree及5,688条目一致，[同步回执](docs/testing/weixin-dispatch-http/20261025/github-sync.md)。

2026-10-25 D2g5d已实施v19固定历史代际合成分发：复用receipt/TaskInbox/TaskDraft、逐固定binding顺序/当前ACL及完整父链，旧pending不阻新代，恢复只查。13关联短组1329不同Python（含100新）/四门通过，交叉独审0遗留，额外精确v18拒绝升级探针PASS；[实际证据](docs/testing/weixin-generation-dispatch/20261025/README.md)明确5项旧fixture/oracle失败及受影响组完整重跑、两文件test-body快照例外。36前驱指纹不变，真实可信微信/下载解密/外发/E许可待；0.4.1未更新，全仓/Node/浏览器/安装版等NOT_RUN，WIN-PATH-02/原生AV开放。产品`2a4cca8`已正常推送，远端SHA/tree及5,630条目一致，[同步回执](docs/testing/weixin-generation-dispatch/20261025/github-sync.md)。

2026-10-25 已补齐原生升级前历史语义校验：只读复用现有完整来源校验，在升级写入前和DDL写锁内按原版本核验，pending恢复同时核旧备份与current；真实v17→v18非法poll洗白反例已RED→GREEN。15模块427不同Python（含9新）/四开发门通过，两名独立审查0遗留及2独立快照/释放探针通过，[实际证据](docs/testing/upgrade-preflight/20261025/README.md)。schema18/旧guard保留，v19代际分发为下一片；真实微信/模型关闭，0.4.1未更新，全仓/Node/浏览器/安装版等NOT_RUN，WIN-PATH-02/原生AV开放。产品`619c898`已正常推送，SHA/tree及5,538条目一致，[同步回执](docs/testing/upgrade-preflight/20261025/github-sync.md)。

D2g5c产品`71802a6`已正常同步GitHub，远端SHA/tree及5,496条目一致；[同步回执](docs/testing/weixin-generation-ingress/20261025/github-sync.md)。

2026-10-25 D2g5c专用schema18合成代际收件已实施：原逐条去重/回执/游标CAS与固定目标sidecar原子提交，正反跨代reply整批回滚，丢ACK按固定目标权限只查；恢复继续只读。34模块886不同关联Python全部PASS（含52新增，非历史累计），233Node/四开发门通过，两名独立代理分别Spec/Standards0遗留，[实际证据](docs/testing/weixin-generation-ingress/20261025/README.md)。旧收件/绑定刷新/实际分发guard保持；下一片按代际分发及版本化来源校验，可信微信/E许可仍待。无新HTTP/UI/真实微信模型；0.4.1未更新，全仓/浏览器/安装版等NOT_RUN，WIN-PATH-02/原生AV开放。

SQLite路径修复产品`7f27f4b`已正常同步GitHub，远端SHA/tree及5,444条目一致；[同步回执](docs/testing/long-sqlite/20261025/github-sync.md)。

2026-10-25 已修复SQLite精确只读路径与长路径恢复后再次备份：共享8处URI入口、局部快照DBAPI文件名，保留原件/引用/权限/结构守卫。新25已含于20模块289不同Python全部PASS，233 Node/四开发门通过；旧升级夹具漏表先基线复现再单处修正，58独立/88根回归通过。同一独立审查者双轴0遗留，[实际证据](docs/testing/long-sqlite/20261025/README.md)。原A—C和D离线底座保留；按代际实际收件分发/可信微信/E许可仍待。0.4.1未更新，全仓/浏览器/安装版/真实微信模型等NOT_RUN，原生崩溃及WIN-PATH-02保持OPEN。GitHub按后附实际回执核对。

D2g5b 产品 `0738989` 已正常同步GitHub，远端SHA/tree及5,385条目一致；[同步回执](docs/testing/weixin-provenance/20261025/github-sync.md)。

2026-10-25 D2g5b 已完成消息代际来源存档：schema18追加7字段不可变来源，按完整poll前缀和UTC固定历史目标；34前驱冻结、公共完整父链及两代真实qxbak/原件/恢复隔离已验。根33模块1094不同Python：1093PASS/1基线长路径FAIL（142新增全PASS），233 Node和四开发门通过，独审同人双轴本片0遗留、范围外故障OPEN；[实测](docs/testing/weixin-provenance/20261025/README.md)。旧收件/分发guard仍暂停，下一片实际按代际接收/分发及可信微信/E许可；0.4.1未更新，全仓/浏览器/安装版/真实微信模型等NOT_RUN，原生崩溃/WIN-PATH-02保持OPEN。

D2g5a 产品 `6c0b26a` 已正常同步GitHub，远端SHA/tree及5,297条目一致；[同步回执](docs/testing/weixin-generation-preview/20261025/github-sync.md)。

2026-10-25 D2g5a 已完成按持久代际的合成离线预览：同一事务核当前身份/root/latest权限、完整head/scope及当前两类cursor，预览不推进游标或写业务；安全拒绝保留原审计。根14模块361不同Python（50新＋135协议＋100服务＋76head/guard）、233 Node及四门通过，独立7例含真实锁竞争和权限审计；真实qxbak核旧session401/重新登录409，[实测](docs/testing/weixin-generation-preview/20261025/README.md)。旧收件/分发guard仍暂停；下一片持久消息代际来源/完整性与实际合成接收分发，可信微信/E许可仍待。0.4.1未更新，浏览器/全仓/安装版/真实微信模型等NOT_RUN，原生崩溃/WIN-PATH-02保持OPEN。

D2g4 产品 `b3f204d` 已正常同步GitHub，远端SHA/tree及5,244条目一致；[同步回执](docs/testing/weixin-generation-ui/20261025/github-sync.md)。

2026-10-25 D2g4 已将明确目标历史登记接入原对话页：预览零写、缺绑定才在明确保存时创建、两阶段丢回执只查、版本变化/迟到响应/撤权及导航守卫已验；真实qxbak恢复继续只读。根12模块229不同Python、15脚本233 Node、两组本机浏览器、四开发门均通过；同一独立审查者Spec/Standards两轴0遗留（非两名代理），[实测](docs/testing/weixin-generation-ui/20261025/README.md)。D2g3欠缺的独立Standards已在本轮补完0确认违规，旧阶段记录保留。当前账号仍暂停，按代际接收/分发、可信微信及E许可待接；安装版0.4.1未更新，全仓/安装版/真实微信模型等NOT_RUN，原生崩溃和WIN-PATH-02保持OPEN。

D2g3 产品 `d6627de` 已正常同步GitHub，远端SHA/tree及5,197条目一致；[同步回执](docs/testing/weixin-generation-head/20261025/github-sync.md)。

2026-10-25 D2g3 已补齐最新代际只读head：调用方可仅用HTTP元数据构造下一次明确追加，root/latest权限、历史scope来源与同事务checkpoint已验；14模块298不同Python、192 Node及四开发门通过，独立Spec复核完成，[实测](docs/testing/weixin-generation-head/20261025/README.md)。账号收件仍暂停，页面与按代际运行待接；独立Standards代理未完成，原生崩溃和WIN-PATH-02继续开放。

D2g2 产品 `00f17bb` 已正常同步GitHub，远端SHA/tree及5,152条目一致；[同步回执](docs/testing/weixin-generation-http/20261025/github-sync.md)。

2026-10-25 D2g2 已接通根会话下的代际历史追加与固定回执查询HTTP：当前身份/CSRF/同源、解析前后权限复核、11字段脱敏投影和恢复精确只读入口均已验证。10模块241不同Python、192 Node及四开发门通过，独立双轴审阅完成；[实际证据](docs/testing/weixin-generation-http/20261025/README.md)。尚无代际页面或运行时切换，账号收件仍暂停；真实微信/模型关闭，原生崩溃和WIN-PATH-02保持OPEN。

恢复诊断工具提交 `9c2acd2` 已正常同步GitHub，远端SHA/tree与5,117条目一致；[同步回执](docs/testing/restore-publication/20261025/github-sync.md)。

2026-10-25 已补齐恢复发布诊断工具：显式开关采集阶段/自身句柄与发布结果，默认流程保持；根70不同Python、默认/诊断浏览器及四开发门通过，[实际证据](docs/testing/restore-publication/20261025/README.md)。本片未修产品恢复代码，WIN-PATH-02与原生崩溃继续开放；按代际运行、真实微信身份与E许可仍待。

D2g1 产品 `40be816` 已同步 GitHub，远端SHA/tree及5,082条目一致；[同步回执](docs/testing/weixin-generation-service/20261025/github-sync.md)。

2026-10-25 D2g1 已完成当前身份下的显式代际追加、完整CAS与固定结果查询；310不同Python、192 Node和四开发检查通过，独立复核完成，[实测](docs/testing/weixin-generation-service/20261025/README.md)。服务保存记录后仍暂停微信收件，尚无HTTP/页面或运行时切换；真实微信/模型关闭，WIN-PATH-02与原生崩溃仍开放。

D2f 产品 `6e36cb5` 已同步 GitHub，远端 SHA、tree 及5,073个受控条目一致；[同步回执](docs/testing/weixin-generations/20261024/github-sync.md)。

2026-10-24 UTC D2f 已完成跨对话收件代际的存储、升级与恢复底座：schema17仅追加不可变记录，保留旧映射/回执，真实来源版本和时间均校验。814不同Python、192 Node及四开发检查通过，独立复核完成；[实际证据](docs/testing/weixin-generations/20261024/README.md)。显式切换服务仍待，带代际账号暂不执行微信收件，普通任务可继续。额外浏览器恢复目录发布遇WinError5，本轮该组FAIL，WIN-PATH-02和原生崩溃继续开放；真实微信/模型与安装版状态不变。

D2e 产品 `a42c415` 已同步 GitHub，远端 SHA、tree 及 5,061 个受控条目一致；[同步回执](docs/testing/weixin-desktop/20261024/github-sync.md)。

2026-10-24 D2e 已把本机合成收件授权接入现有对话页：可读当前状态、明确更新同目标授权、丢回执只查询，恢复与撤权保持阻断。255不同Python、192个Node及3组浏览器验收通过，四开发门exit0；[实际证据](docs/testing/weixin-desktop/20261024/README.md)。真实微信仍未接通，跨目标generation与E模型许可待接，安装版与稳定性开放项不变。

D2d 产品 `ba03b02` 已同步 GitHub，远端 SHA、tree 及 5,051 个受控条目一致；[同步回执](docs/testing/weixin-reauthorization/20261024/github-sync.md)。

2026-10-24 D2d 同目标显式重新授权已实施：输入/材料版本变化可在当前桌面权限下追加不可变grant，旧mapping与历史回执不改，撤权/归档/跨目标保持阻断。26模块925个不同关联Python用例最终通过，四开发门exit0；[实测](docs/testing/weixin-reauthorization/20261024/README.md)。下一片跨目标generation/可信入口仍待；真实微信、模型和安装版状态不变。

D2c 产品 `64a435e` 已同步 GitHub，远端 SHA、tree 及 5,040 个受控条目一致；[同步回执](docs/testing/weixin-dispatch/20261024/github-sync.md)。

2026-10-24 D2c 合成收件已受控分发至共享 TaskInbox/TaskDraft：固定来源回执与任务接收同事务，支持当前权限复核、幂等找回、歧义待分配和冻结后补充；679 个不同关联 Python 用例最终通过，四开发门退出0。[实际证据](docs/testing/weixin-dispatch/20261024/README.md)。真实微信及模型仍关闭；过期映射显式重新授权待接，安装版与稳定性开放项不变。

D2b 产品 `f161660` 已同步 GitHub，远端 SHA、tree 及 5,029 个受控条目一致；[同步回执](docs/testing/weixin-ingress/20261024/github-sync.md)。

2026-10-24 D2b 合成账号与原子收件已实施：当前桌面身份下创建精确映射，完整逐条结果与账号游标同事务提交，固定回执支持幂等和新进程找回；444 个不同关联 Python 用例及四开发门通过。[实际证据](docs/testing/weixin-ingress/20261024/README.md)。仍无真实微信认证/轮询，待 D2c 接共享 TaskDraft 分发；安装版、真实模型和稳定性开放项不变。

D2a 产品 `41874db` 已同步 GitHub，远端 SHA、tree 及 5,020 个受控条目一致；[同步回执](docs/testing/weixin-inbox/20261024/github-sync.md)。

2026-10-24 D2a 合成微信收件存储底座已实施：追加账号/精确 peer 映射、不可变完整回执和历史完整性校验，闭合升级及两代 qxbak 恢复；587 个不同关联 Python 用例最终通过、四开发门退出 0，保留首轮环境错误和独立复核修复记录。[D2a 实测](docs/testing/weixin-inbox/20261024/README.md)。运行收件 API、游标事务提交及任务分发待 D2b/D2c；真实微信、产品真实模型和新安装包未启用。

D1 产品 `8c7db52` 已同步 GitHub，本地/远端 SHA、tree 及 5,009 个受控条目一致；[D1 同步回执](docs/testing/weixin-offline/20261024/github-sync.md)。

2026-10-24 D1 已完成官方微信协议的离线预览适配：精确账号/发送者范围、无损消息 ID、独立游标及 pending 文件已验证；290 个关联 Python 用例及四开发检查通过。[D1 实测](docs/testing/weixin-offline/20261024/README.md)。这是源码离线能力，未连接真实微信或启用轮询。

C 产品提交 `4b62f06` 已同步 GitHub，本地/远端 SHA、tree 及 5,002 个受控条目一致；[C 同步回执](docs/testing/task-pdf/20261024/github-sync.md)。

2026-10-24 已落地持久合同任务 A＋B：对话页“审查合同 · 模拟”可分次收集指令与附件，冻结后进入原有事实确认及 Mock 内部审查，工作区共享任务状态。C 的合成 PDF 桥接也已完成：原生文字 PDF 可从对话进入同一任务，人工确认事实后生成 Mock 结果；[PDF 实测](docs/testing/task-pdf/20261024/README.md)。真实微信与真实合同模型留待 D—E；安装版仍为 0.4.1。本轮源码与合成验收详见 [实现和实际证据](docs/testing/task-drafts/20261024/README.md)，不据此认定生产或法律质量完成。

A＋B 产品提交 `0178859` 已同步 GitHub，远端 SHA、tree 及递归 4,992 个受控条目与本地一致；[同步回执](docs/testing/task-drafts/20261024/github-sync.md)。原生长进程访问冲突仍待根因定位，两个紧密合成探针未复现；[诊断记录](docs/testing/task-drafts/20261024/native-crash.md)。

2026-10-24：连续文字对话与档案人工维护已完成本次源码范围。默认桌面profile发送最多带入当前绑定最近8轮/32KiB已完成文字问答，原生确认展示实际历史；档案12字段可编辑、明确清空并保护人工值，保留旧版本与只读限制。932项关联Python、10项前端HTTP/包装、桌面369项、前端165项通过；真实DeepSeek一次独立虚构请求成功（548 tokens，配置单价估算USD 0.0001797），临时密钥已删除。旧/新对话备份恢复及独立篡改、竞争测试通过。开发检查3项通过；运行依赖检查因本机缺少历史.audit-local证据阻断。Windows WIN-PATH-02仍开放；未更新服务器或安装版0.4.1。 [本次结果与边界](docs/testing/conversation-maintenance/20261024/README.md)。

CH-07C3a源码与合成证据 `1a03d89` 已同步GitHub，远端SHA及4,949项文件树一致；[同步回执](docs/testing/GITHUB-PROFILE-UI-20261023.md)。

CH-07C2d源码及合成证据 `2dd5392` 已同步GitHub，远端SHA与4,832项文件树一致；[同步回执](docs/testing/GITHUB-PROFILE-DESKTOP-20261023.md)。

CH-07C2c源码与合成证据 `63f48c6` 已同步，远端SHA及4,758文件树一致；[同步回执](docs/testing/GITHUB-PROFILE-APPLICATION-20261023.md)。

面向宋萌律师及约 10 名受邀试用者的 Windows 法律工作台。复用现有合同审查、接待、法律资料库及持衡工程，逐步贯通“对话或上传材料 → 辅助处理 → 原文核对 → 档案草稿 → 工作成果”。暂不建设收费、订阅或交易系统。

**此前状态（2026-10-23）：开发分支已贯通普通文字对话的同次回答、待核档案与接待草稿保存，并提供只读档案侧栏及历史来源回查；安装版仍是0.4.1。** 本机检索与选片资料回答保持独立授权范围。每次发送经原生确认，未知请求只查询找回；人工修改/联系方式、附件自动建档、成果导出及新安装候选继续实施。真实供应商完整使用与法律质量未据合成验证认定完成。

CH-07C3a已贯通桌面普通文字的统一发送、同次待核档案/接待保存及只读档案侧栏；既有请求和丢失回执只查询找回，不重复调用。保存状态依据真实回执，来源、版本、冲突及律师保护值可回查。相关Python去重265、桌面366、前端141及四门通过；Windows合成6组通过，恰好一次回环调用、档案与接待各保存一次，627份输入稳定。人工修改/联系方式、附件自动建档与导出仍待，安装版0.4.1和WIN-PATH-02状态未变。 [最新实测](docs/testing/profile-ui/20261023/README.md)。

以下为各阶段记录，待接线描述以其当时范围为准；当前范围见上文及TODO。

开发分支已修复 Windows 深中文目录下旧合同原件的保存、读取和回滚清理；424项关联测试及实际HTTP备份恢复链通过。该修复尚未进入新的安装包；[实测与范围](docs/testing/contract-long-path/20261020/README.md)。

资料辅助回答沿用独立输入格式和共享模型连接，绑定完整来源摘要、版本、待核状态与预览字节。其后续发送、恢复与选片界面已接通，详见下表；[最初适配层的542项测试](docs/testing/context-provider/20261021/README.md)属于历史阶段，不代表当前全套测试数量。

CH-07B 已实现本地档案与接待的原子保存、版本回查及恢复校验；自动提炼钩子和档案侧栏继续由 CH-07C 接线。完整回归为 **3,816通过、3失败**，其中两项旧测试夹具已修正并定向通过；长路径恢复发布目录偶发拒绝访问仍待定位，未标记整体验收完成。[实际结果与边界](docs/testing/profile-persistence/20261023/README.md)。源码及证据已同步至GitHub，见[同步回执](docs/testing/GITHUB-PROFILE-PERSISTENCE-20261023.md)。

CH-07C1新增了同次回答与当前文字档案提案的独立协议；577项关联检查及独立复核通过。它保留来源和待核状态，默认关闭，自动保存钩子与档案面板尚待接线。[协议实测与后续边界](docs/testing/profile-output/20261023/README.md)。提交`bcc5013`已同步，[回执](docs/testing/GITHUB-PROFILE-OUTPUT-20261023.md)。

CH-07C2a已补上离线发送准备：完整发送内容与档案/接待保存计划分别绑定，防止相同文字沿用不同用途或目标的记录；380项关联检查及两份独立复核通过。应用自动保存仍待C2b的许可、账本、迁移和固定保存流程闭合后启用。[本轮实测](docs/testing/profile-basis/20261023/README.md)。提交`a84a156`已同步，[回执](docs/testing/GITHUB-PROFILE-BASIS-20261023.md)。

CH-07C2b1已补齐自动建档的数据库结构及升级/恢复防护；首轮632项检查中630通过，两处旧测试预期修正后两个文件54项通过；四开发门和双轴独立复核通过，旧11版结构保持兼容。应用自动归档入口继续关闭，下一步接通许可、费用与原子保存。[实测与限制](docs/testing/profile-model-schema/20261023/README.md)。

CH-07C2b2a已完成可信数据库装配：读取实际消息、原请求摘要及档案/接待基线，拒绝跨会话、旧绑定和版本变化，同时隔离发送后新草稿；共用附件选择校验拒绝损坏快照。单次13文件源码回归393项通过（可信装配49项、附件解码22项已包含），四开发门通过、545份输入稳定，独立复核见证据。发送、费用与原子保存仍由C2b2b闭合，自动归档入口继续关闭；安装版0.4.1及WIN-PATH-02状态未变。 [实测与限制](docs/testing/profile-trusted-preparation/20261023/README.md)。

CH-07C2b2b-A完成档案用途许可内核：完整保存计划绑定许可，普通聊天/资料回答/档案用途互相隔离，发送前后检查到期、撤权及配置变化，晚到候选丢弃而保留已收到用量。一次13文件379项关联通过（新增文件58项已包含），四开发门通过，546份工作区输入稳定。只修改现有registry，应用自动归档仍关闭；持久调用消费、费用和原子保存/历史恢复继续接线。 [实测与限制](docs/testing/profile-authorization/20261023/README.md)。

CH-07C2b2b-B完成内部档案执行与历史恢复闭合：复用单次调用账本和预算，同次回答、费用、待核档案/接待及固定保存回执原子提交；撤权弃候选保费用，恢复不重发。23文件首轮667/668通过，1项旧断言更正后原文件53项通过；产品源码未变，四开发门通过。原生许可窗口、HTTP/任务调度和档案面板仍待接入；安装版0.4.1及WIN-PATH-02开放状态不变。 [本片实测](docs/testing/profile-execution/20261023/README.md)。

CH-07C2c已完成档案用途的后端应用入口：预览重建当前草稿及保存计划，私有管道许可固定一次调用，HTTP登记与原任务队列复用；已登记请求只找回，许可失效后用GET读取，不重发。完整Python回归4,393项通过、0失败/错误/跳过，四开发门通过，558份输入稳定；独立Spec9项、Standards10项通过。实际本机子进程/管道/HTTP合成链验证恰好一次回环调用。桌面用途确认与档案侧栏待接，安装版0.4.1及WIN-PATH-02开放状态不变。 [本片实测](docs/testing/profile-application/20261023/README.md)。

CH-07C2d完成可信桌面档案用途确认入口：复用原生窗口和私有管道，展示完整文字、本机保存目标及接待同步意图；保留authorized/existing区别，不把确认当成已保存。实机发现并修复既有聊天模块静态白名单遗漏。桌面366、前端68、相关Python19通过，四门通过；Windows原生5组、621份输入稳定，模型调用与业务记录均0。统一对话自动归档及档案侧栏仍待CH-07C3，安装版0.4.1和WIN-PATH-02开放状态不变。 [本片实测](docs/testing/profile-desktop/20261023/README.md)。

2026-10-22新增法律服务接待助手：在“工作区与接待”打开接待记录，可查阅私有律师资料、整理首次回复/补材料/跟进模板、核对后追加并保存，以及建立关联对话草稿。原包9份Word去重为8份；原件不入Git，事实与资料仍待核。服务器试运行保持SSH访问和模型未配置状态。[本轮范围与证据](docs/testing/reception-plugin/20261022/README.md)。

## 协作者从这里开始

- [TODO：当前任务、依赖和认领入口](TODO.md)
- [协作约定：分支、验证和同步](CONTRIBUTING.md)
- [任务实际状态与逐阶段证据](docs/TASK_STATUS.md)
- [对话式前端、模块解耦与轻量化 v2.1](docs/plans/chat-first-architecture-v2.1.md)
- [下一步接线安排](docs/plans/2026-10-19-post-home-readiness.md)
- [Windows 安装版与开发版说明](desktop/README.md)
- [最近已核验的 GitHub 同步记录](docs/testing/weixin-offline/20261024/github-sync.md)

当前协作集成分支为 [`codex/contract-review-v2`](https://github.com/Qiu-Shu/qx-contract-workbench/tree/codex/contract-review-v2)。开始修改前先获取远端更新并查看 TODO；独立任务建议使用短分支和 PR，避免多人同时改动集成分支。每个完成阶段同步代码、实际验证记录、TODO 和 README。

## 已实现到哪里

| 模块 | 当前范围 | 证据 |
| --- | --- | --- |
| 文字对话自动档案（CH-07C3a） | 一次确认/一次回答，真实回执区分保存/未变/阻断；只读侧栏显示版本、来源与待核状态；人工修改和附件建档待补 | [当前实测](docs/testing/profile-ui/20261023/README.md) |
| Windows 0.4.1 安装版 | 合同人工工作稿、原文定位、接待、本地法律资料检索、口令加密备份及只读恢复 | [安装说明](desktop/README.md) |
| 对话首页 | 持久草稿、技能卡选择、历史记录、事件续读、取消、切换清屏；Enter 发送、Shift+Enter 换行及中文输入保护 | [首页验证](docs/testing/chat-home/20261017/README.md) |
| 建案前附件 | 对话归属的 DOCX 收件、版本/摘要与原文核对、受控恢复；无需暗建合同案件 | [当前状态](docs/TASK_STATUS.md) |
| 自动档案内核（CH-07A） | 精确出处、unknown/冲突、金额角色、人工清空保护和接待投影的纯运算；400项关联验证通过。未接自动保存/主模型输出，联系方式只接受受信人工值 | [实测与边界](docs/testing/profile-merge/20261023/README.md) |
| 档案保存与历史（CH-07B） | 复用既有来源和接待服务，短事务原子保存、人工更正保护、历史回查及恢复校验；保留待核状态。后端已实现，Windows恢复发布偶发失败待查，自动钩子未接 | [证据与开放项](docs/testing/profile-persistence/20261023/README.md) |
| 档案来源重建（CH-07B1） | 按提案引用从当前授权消息/选中附件读取来源，核对原件并在读取后重核权限/版本；186项关联与独立7/8探针通过。成功读取无业务写入，自动保存仍待接通 | [实测与边界](docs/testing/profile-sources/20261023/README.md) |
| 主模型开发链 | DeepSeek 普通文字、系统保护凭据、日常配置、独立窗口确认具体文本、一次授权、费用记录和未知不重发 | [确认发送验证](docs/testing/native-send-confirmation/20261019/README.md) |
| Jev 辅助基础 | 独立凭据、配置、账本和恢复；后端独立逐请求许可、同任务可选辅助及同窗独立确认已接通；生产辅助预算默认未配置 | [适配](docs/testing/jev-adapter/20261020/README.md) · [账本](docs/testing/jev-ledger/20261020/README.md) · [配置](docs/testing/jev-native/20261020/README.md) · [本片确认](docs/testing/jev-confirmation/20261020/README.md) |
| 对话法库检索 | 选择“检索法律资料”，最多200字关键词、5条候选；原文片段/来源版本/待核状态可保存和回查；已保存引用可勾选用于单轮资料辅助回答 | [本机检索与引用面板](docs/testing/library-chat/20261020/README.md) · [选片界面](docs/testing/selection-gui/20261021/README.md) |
| 资料辅助回答 | 从当前草稿和1—8条已保存引用由服务器重建完整清单与精确字节；原生窗口一次确认授权（服务端重建核对、单次有效），不可变输入格式与有序来源入不可变账本；执行/取消/费用/恢复与普通文字同一生命周期，恢复副本只读不重发 | [发送闭合证据](docs/testing/context-send/20261021/README.md) · [预览证据](docs/testing/context-preview/20261020/README.md) |
| 合同原件长路径（开发分支） | 复用既有路径工具，保存/读取/事务清理支持深中文原件目录；qxbak恢复下载、二次备份及只读限制已验，逻辑引用不变 | [Windows实测](docs/testing/contract-long-path/20261020/README.md) |
| 解耦与资源 | 公共存储/请求边界及对话模块抽离，PDF 按需加载，Electron 语言资源筛选；长文检索按命中区间定位，去掉整篇坐标表 | [模块证据](docs/testing/chat-first/20261017/README.md) · [构建资源](docs/testing/chat-first/20261016/README.md) · [检索内存](docs/testing/library-memory/20261020/README.md) |

资源首片在同后端的未压缩构建目录中减少 **48,880,941 字节（46.62 MiB）**；这不是安装器、整机启动或内存的综合结论。当前仍需持续测量核心包体、可输入时间和进程占用。

最新 UX-02（2026-10-23）：材料拖拽与多文件（所有者直接指令+GitHub 复用评估后不复用整包库）——拖文件到对话页任意位置直接入队（虚线高亮蒙层），支持 Word（DOCX/DOC）/PDF/表格（XLSX/CSV）/图片（PNG/JPG）多文件一次保存（待传 chips 可逐个 × 移除或清空，一次同意顺序上传、各自独立回执、失败保留剩余）；后端 mime 六值枚举+后缀映射+魔数/ZIP/UTF-8 内容嗅探，读取原文仍仅 DOCX；已上传原件不提供物理删除（完整性账本引用约束，另立片），「移出本次」不变。前端 146/146、Python 关联 109 过+2 基线复现环境失败、四开发门 exit 0、桌面零改动。[实际证据与限制](docs/testing/material-files/20261023/README.md)
最新解耦（2026-10-23）：接待服务直接使用应用层建案与记录编码，Word按需加载，旧Web入口和业务行为保持兼容。147项关联测试、四项工程检查及双轴独立复核通过。独立接待导入的模块数584→438，Python跟踪分配峰值约降14.49%；[测量口径及证据](docs/testing/intake-decoupling/20261023/README.md)。这不是整机启动/RSS或安装包收益；[自动档案接续设计](docs/plans/2026-10-23-profile-draft-readiness.md)中的纯内核、来源重建及原子保存/投影与迁移恢复代码已实现；Windows恢复可靠性仍有开放项，普通文字自动模型钩子与只读档案侧栏已由CH-07C3a接通，材料范围与维护入口待补。

最新 UX-01（2026-10-22）：对话页模型 UX 三件套（所有者直接指令）——排查修复"API 已配置但发送按钮灰色"（模型启用为进程内存态、capability 需已保存草稿触发）；取消每次手动「配置本次运行」：所选模型持久化、后端就绪自动用本机已存密钥恢复配置（显式停用才清除、恢复副本不自动配、Jev 不参与）；对话页「保存草稿」左侧新增「切换模型」按钮（Flash↔Pro 互切，仅对话页主 frame 可调的新 IPC 桥）；窗口焦点回来自动重拉生成条件。**每次发送的桌面原生确认窗逐次核对全文/接收方/预算上限不变**，密钥仍只存 OS 保护存储。桌面全套件 270/270、前端全套件 68/68、四开发门 exit 0，Python 后端零改动。[实际证据与限制](docs/testing/model-ux/20261022/README.md)

此前 CH-06B3：律师选片 GUI 三层落地——对话页勾选本会话已保存引用 1–8 条（保序、编辑/换对话即失效），服务器确定性预览在给出 request_id 时携带 send_basis（basis 的规范编码哈希 JS 无法自算，必须由服务器组装，DTO 逐字段一致性校验）；桌面新增 `authorize_context` 授权通道——桌面自行 CSRF POST 预览重建并全量比对，原生确认窗展示问题全文与片段清单，单次 lease 授权后发送一次资料辅助回答（v1 单轮锁定，max_rounds 锁 1），NETWORK_UNKNOWN 只经 by-request 找回不重发。前端全套件 66/66、桌面全套件 264/264、Python 关联回归 125 通过（2 个失败为基线同等复现的预存在环境家族）；端到端合成走通核验「预览→授权→发送→回环字节逐字节相等→历史呈现」全链；四开发门 exit 0。无 schema/依赖变更。[实际证据与限制](docs/testing/selection-gui/20261021/README.md)

此前 CH-06B2c2：同 run 受限串行循环 runner 与 `library-context-v2` 工具计划协议（≤4 轮模型 / ≤8 次工具），轮间授权 max_rounds 显式形状，结构版本 `assistant-rounds-v2` CHECK 加宽，完整性开放 v2 多轮语义，v1 字节与行为完全不变。[B2c2 证据](docs/testing/bounded-rounds/20261021/README.md)

此前长文检索在同合成样本上的 Python 跟踪分配峰值下降约87.7%，小样本耗时增加约6–8%；这项取舍和185项分批验证仍以[原阶段证据](docs/testing/library-memory/20261020/README.md)为准，不冒充本轮资源测量。

后续排期为 CH-07 自动档案、CH-08 产物导出及新安装候选验证；真实供应商完整冒烟仍需按既有账号、数据与费用条件单独记录，持有密钥不等于完成验收。[选片 GUI 执行合同](docs/plans/2026-10-21-selection-gui.md)含三层设计定稿；[有界多轮执行合同](docs/plans/2026-10-21-bounded-rounds.md)含 B2c1/B2c2 全部定稿。

## 架构与边界

沿用 **Electron + FastAPI + Jinja2/静态 JavaScript + Python 业务引擎**，不为首页重写全部框架。采用模块化单体和现有隔离 worker；业务 DTO 统一放在 `src/cn_contract/domain.py`，权限、费用、版本、锚点和批准由后端核验。合同与持衡保留独立环境，经受控材料及动作接口衔接。

DeepSeek Harness 提供交互组织参考，Impeccable 主导工作界面，Taste 辅助视觉表达。主模型负责生成，Jev 只辅助小判断；点选技能优先，辅助未配置、未获许可或失败时不能扩大主模型权限。当前Jev已接通后端独立逐请求许可与可选前置，日常发送确认已区分独立辅助选择；真实账户、价目与预算前提未落实时不启用真实辅助发送。

原件、来源、版本和审核状态必须保留。自动档案将保存可回查的草稿，不自动确认事实、覆盖律师更正或合并客户。客户回复与内部意见分别呈现和导出。真实资料外发、费用、QCC、正式签发及云端部署仍受独立条件约束。

## 开发与验证

Windows AMD64 / Python 3.12 的已有锁定环境可按下列方式重建；桌面构建另见 [desktop/README.md](desktop/README.md)。不要从本机复制虚拟环境、凭据或客户数据库给协作者。

```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install --require-hashes -r requirements.lock -r requirements-build.lock
.\.venv\Scripts\python.exe -m pip install --no-build-isolation --no-deps -e .
```

先运行与改动相关的测试，再执行开发检查；记录实际命令、退出码和数量：

```powershell
.\.venv\Scripts\python.exe -X utf8 -m cn_contract.cli schema --check
.\.venv\Scripts\python.exe -X utf8 scripts/verify_defaults.py
.\.venv\Scripts\python.exe -X utf8 scripts/verify_sources.py --mode development
.\.venv\Scripts\python.exe -X utf8 scripts/verify_runtime_dependencies.py --mode development
```

运行包含 `tests/integration/test_library_pilot.py` 的测试时，须为当前命令设置 `QX_PILOT_PYTHON`，指向已安装 DuckDB 的独立 Python 解释器；未设置会明确跳过2项。当前本机可复用 `D:/Documents/裁判文书数据库试点2025/.venv/Scripts/python.exe`（DuckDB 1.5.6），协作者使用自己的绝对路径。测试只在临时目录新建虚构CSV及DuckDB，不读取既有试点数据。DuckDB是旧试点迁移测试的独立依赖，无需加入桌面核心运行包；若本机确实缺少，先建立隔离环境并安装与既有试点兼容的版本，再执行用例。用户已授权缺失依赖直接安装，优先复用现有可用环境。

法库测试临时目录所在盘须满足既有40 GiB可用空间保护。C盘不足时，用空间充足盘上的全新专属 `--basetemp` 目录运行；pytest会管理该目录，不得指向真实资料或已有共享目录。不得降低产品阈值来使测试通过。

开发和普通 CI 只用独立虚构材料。开发检查通过不解除发布审批；`release` / `production` 检查仍可能按既有条件阻断，不能改门禁以得到绿色结果。测试、构建、原生 Windows 验证和法律验收分别记录；不用历史数量冒充本轮执行。

## 仓库与本地资料

- 本仓库保存可共享源码、锁文件、合成测试和已筛选工程证据。安装器、真实案件、密钥、运行数据库、完整法律资料库不进入 Git。
- 持衡接续仓库：[`Qiu-Shu/chiheng-legal-workbench`](https://github.com/Qiu-Shu/chiheng-legal-workbench/tree/codex/windows-native-continuation)。仓库存在不代表统一桌面接入已完成。
- 本地法库已具备索引与检索基础；1985—2024 年网盘数据尚未下载，阿里云在线资料库尚未部署。克隆本仓库不会自动获得这些数据。
- 原始合同规格见 [specification-v2.0.md](sources/specification-v2.0.md)，复用及许可见 [upstream.lock.json](sources/upstream.lock.json)。历史阶段记录保留在 [TASK_STATUS](docs/TASK_STATUS.md) 和 [docs/testing](docs/testing/)。
