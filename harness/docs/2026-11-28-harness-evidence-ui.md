# Harness 回答依据与业务界面本机验收 · 2026-11-28

维护仓库为 `C:\律师项目\AI-Shixiong-personal-launch`，分支 `codex/personal-launch`，集成前 HEAD 为 `48586eb1`。该分支已有 0.2.21 的个人工作区、合同修订、合同交付与卷宗功能，开始时工作树干净。其他工作树中的未提交功能保留在原处。附件 19 个文本文件和补丁已按 manifest 校验。候选基线为 `33ca4938`，候选提交为 `5e16b380`。未从远端取候选提交。

## 集成决定

- 依据取自 Harness 持久化的工具调用与结果，绑定到具体回答序号。支持法律检索、网页检索与读取、知识库 MCP、现有合同材料的已验证引文。仅有相似标题、裸法规名称、游离编号，或只出现在代码中的引用，均不足以绑定。未取得工具结果的回答链接标为“链接待核对”。法规效力须有独立证据。
- 同一地址的多次读取保留不同原文。先前回答的阅读状态取自生成时已经返回的结果。同轮存在不同版本时，依据紧邻引用的准确引句消歧。明确的版本化知识库编号可追溯到之前的真实取得记录。私有案件材料的绑定要求本轮匹配的读取凭据。文件版本、解析摘要或分段标记有歧义时不借用其他片段。
- 知识库逐段引用使用宿主可渲染的同源 citation 链接。即时核对走现有版本校验 API；原件换版时撤回上一次的即时核对标记。选区高亮须在对应原文逐字命中。来源文本里的文件路径不作为本地打开入口。
- 复用右侧原生页签、拖宽、全屏、网站浏览及聊天列表加载旧消息的能力。当前 Windows 壳实际采用 web profile，额外将既有浏览页签接入打包配置，并保留用户主动停用浏览页签的优先级。普通点击定位依据，修饰键和中键保留原行为。
- 三个冲突点位于业务指导、合同对比和桌面集成入口，依据当前调用链合入。共享主题覆盖知识、记忆、合同、卷宗、接待、脱敏、媒体、拓客及相关二维码界面。[共享设计说明](../DESIGN.md) 记录了主题、焦点、回跳、长内容和业务语义颜色的约定。

## 测试入口与结果

下列套件使用项目随附的 Node、隔离 pytest 及已经安装的 Scrapling 依赖。基线和整合后的运行均使用合成材料。

| 本机执行 | 通过 | 失败 | 跳过 |
| --- | ---: | ---: | ---: |
| 改前 offline，Node 834 项 | 814 | 1 | 19 |
| 改前 offline，Python（54 文件） | 598 | 4 | 6 |
| 依据模型、客户端和 profile 回归 | 47 | 0 | 0 |
| 最终 offline，Node 881 项 | 862 | 0 | 19 |
| 最终 offline，Python（54 文件） | 601 | 1 | 6 |
| Windows 专项 Node | 57 | 0 | 0 |
| Windows 专项 Python | 57 | 0 | 0 |

两次全量 Python 另各有 68 个子测试通过。未新增失败或跳过。最终 offline 总退出码为 1。改前 Promptfoo 链接依赖的 10 秒超时曾在中间运行重现，单项复测及最终两轮全量均通过。改前另有三个法律检索降级路径测试因 Scrapling 不在测试解释器的导入路径而失败，接入载荷自带的 site-packages 后，三个原测试均通过。最初的环境探测存在 Python 收集错误，计数表采用能完整收集 54 个 Python 文件的基线。

剩余失败是 `bridge/test_source_bound_litigation.py::test_sparse_chunk_ordinal_is_not_a_page_offset`。其诉状生成路径拒绝稀疏序号样本的已有引文，返回“引文不匹配、失效或不是本案当前关联版本”。改前和单独复跑均重现。此问题与依据侧栏跨分段的知识库 API 定位分开测试。Python 的六个跳过分别来自四个需显式启用的 Windows OCR 场景、一个缺少 Windows 符号链接权限的场景，以及一个需要历史源仓库的场景。19 项 Node 跳过的逐项名称见运行对照。未运行付费模型、公网法律内容效力判定、增强记忆引擎及正式安装升级。

从仓库根目录运行：

```powershell
node --test harness/desktop/integration/evidence-model.test.mjs harness/desktop/integration/evidence-client.test.mjs
Set-Location harness
$env:QX_TEST_APP = (Resolve-Path '../.local/qa-payload').Path
$env:QX_TEST_PYTHON = (Resolve-Path '../.local/qa-payload/runtime/python/python.exe').Path
$env:QX_HDIFFPATCH_DIR = (Resolve-Path '../.local/hdiff/windows64').Path
$env:PYTHONPATH = (Resolve-Path '../.local/ci-py/Lib/site-packages').Path + ';' + (Resolve-Path '../.local/qa-payload/runtime/scrapling/Lib/site-packages').Path
& '../.local/qa-payload/runtime/node.exe' scripts/test-suite.cjs offline
& '../.local/qa-payload/runtime/node.exe' scripts/test-suite.cjs windows
```

[新旧测试逐项对照](../../.local/evidence-ui-integration/suite-comparison.json) · [最终离线日志](../../.local/evidence-ui-integration/accepted-offline.log) · [Windows 日志](../../.local/evidence-ui-integration/final-windows.log) · [专项日志](../../.local/evidence-ui-integration/target.log)

## 界面实测

| 入口 | 本次操作与观察 |
| --- | --- |
| 回答与依据 | 在 Windows Electron 44.8 的 1267×691 CSS 像素窗口点击回答中的网站、法规、案例及完整 KB 标记。正文逐字高亮，超长正文可展开至最后一行。20 条后续回答使目标移出视口后，从依据返回，原回答进入视口并获得焦点。[打包版记录](../../.local/evidence-ui-integration/packaged-electron/result.json) |
| 版本与异步 | 较早的回答继续显示摘要；同一回答、同一 URL 的“五日”“十日”分别绑定到两份原文。跨段引用定位第 2 段，真实 API 拒绝已改变的合成原件。切换会话前延迟 API 回包，回包后新会话未出现旧正文。[双版本记录](../../.local/evidence-ui-integration/auto-qa/versions/result.json) · [七种工具真实返回](../../.local/evidence-ui-integration/model/actual-tools.json) |
| 停靠与浏览 | 点击打开原网页后，宿主浏览页实际加载本机 HTTP 原文。侧栏可从 570 拖至 484 像素、全屏并还原，重开保留宽度。Ctrl 与中键到达 Electron 系统浏览器调用边界，验证在操作系统派发前截取。[停靠记录](../../.local/evidence-ui-integration/auto-qa/dock/result.json) |
| 自动展开 | 真实聊天提交、本地回环模型夹具与实际法律工具驱动四个会话。首次展开保留输入焦点；手动关闭、正在阅读其他资源、767 像素窗口均未抢占。窄窗可主动打开并操作依据。[四种场景](../../.local/evidence-ui-integration/auto-qa/live/result.json) |
| 合同、卷宗 | 原始稿和接受修订稿只高亮对应的 60% / 50%，返回意见恢复焦点，Word 下载 37,092 字节。卷宗三种判断状态与原文均可打开，实名副本下载、歧义映射、未知占位符保留、原件与底稿散列均通过。[Electron 合同](../../.local/evidence-ui-integration/contract-electron/result.json) · [800×740 原稿与修订验收](../.local/word-revision-ui-5mqXJi/report.json) · [卷宗交付](../.local/case-delivery-ui-aAkbib/report.json) |
| 业务操作 | 原生复制和接待专用复制均只给出客户文案。图谱深浅切换保留节点位置、选择、平移与缩放。律师账号运营和拓客入口可打开。案件记忆实际保存、检索、展开原文；接待完成阶段调整和交接建案。[业务记录](../../.local/evidence-ui-integration/business-electron/result.json) · [记忆与业务指导](../../.local/evidence-ui-integration/memory-guidance-electron/result.json) |
| 深浅主题 | 上传前脱敏中选择、恢复、撤销和取消的目标文字准确，取消后附件为零。合同 100→300 仅标记变化字符，红色删除线与绿色下划线在两种主题可见。合成二维码在两种主题保持可解码白底。[最终载荷验收](../../.local/evidence-ui-integration/surfaces-electron/result.json) |

截图均为本次运行：[浅色网页定位](../../.local/evidence-ui-integration/packaged-electron/01-网页定位-浅色.png) · [深色网页定位](../../.local/evidence-ui-integration/packaged-electron/02-网页定位-深色.png) · [知识库第二段](../../.local/evidence-ui-integration/packaged-electron/03-知识库第二段.png) · [核对中](../../.local/evidence-ui-integration/packaged-electron/03a-加载中.png) · [原件已换版](../../.local/evidence-ui-integration/packaged-electron/03b-版本不一致.png) · [原生浏览页](../../.local/evidence-ui-integration/packaged-electron/04-原生浏览页.png) · [767 像素窄窗](../../.local/evidence-ui-integration/packaged-electron/05-窄窗主动打开.png) · [卷宗来源](../../.local/evidence-ui-integration/business-electron/dossier-source.png)。

## 本机运行

从 `harness` 使用现有 `node packaging/stage.cjs ../.local/evidence-ui-integration/stage` 构建，最终用相同入口的 `--refresh` 同步源码。Electron 主入口为 `resources/app.asar/installed.cjs`，后台为自带载荷中的 `desktop-runner/installed-host.cjs`。这次使用未安装的 Windows 构建产物，现有桌面快捷方式仍指向 `C:\ai师兄平台\QunxingWorkbench.exe`，安装登记版本为 0.2.20。没有生成安装器、推送或发布。

在 PowerShell 中运行以下两行，可从本次验收使用的合成工作区打开现有应用入口。打开左侧「引用验证」工作区里的「依据往返验收」，点击回答中的「网页原文」或完整知识库编号。样例会话、已保存原文和知识库均已保留。演示用原网页来自仅在测试期间运行的回环 HTTP 服务。工作区内配置的是合成凭据。

```powershell
$env:QX_INSTALL_DATA = 'C:\律师项目\AI-Shixiong-personal-launch\harness\.local\evidence-packaged-electron-demo-iHzTT5'
& 'C:\律师项目\AI-Shixiong-personal-launch\.local\evidence-ui-integration\stage\win-unpacked\QunxingWorkbench.exe'
```

同一工作区已用普通桌面入口独立冷启动，未预启动测试宿主。桌面自行拉起后台，打开正确会话后高亮「证据定位的合成原句」，退出后记录了后台进程树正常结束。项目原有 `verifySources` 核对了 3,483 个源文件条目及整个 53,309 文件的 Windows 构建树；实际加载的扩展副本与维护源码散列一致。运行产生的 Python 字节码另存于 QA 缓存。用于验证的官方安装包解包基线仍在本次 stage 目录，自动审批阻止了递归清理。[普通入口冷启动](../../.local/evidence-ui-integration/packaged-electron/cold-start.json) · [本次冷启动截图](../../.local/evidence-ui-integration/packaged-electron/06-普通入口冷启动.png) · [构建核验](../../.local/evidence-ui-integration/built-runtime.json)

