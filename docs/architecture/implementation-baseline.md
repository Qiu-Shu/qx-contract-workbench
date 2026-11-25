# AI师兄 0.2.19 审查修复交接

2026-11-22。源码来自安装任务保留的完整 Git 仓库，起点为 `fix/privacy-review-selection@3c5d1ba31c7c86876c83910706bd5a55c9408088`。该提交还含发布版之后的开发修复。本分支面向现有功能。视频生成另列下一版。

## 运行所有权（RuntimeOwnership）

| 入口 | 首次写入与退出 | 恢复边界 |
| --- | --- | --- |
| 安装版 `harness/desktop/installed.cjs` → `installed-host.cjs` → `installed-runtime.cjs` | 桌面入口按安装锚点互斥，后台按实际数据目录取得 `claimLauncher`。监督进程管理 DSH。 | `data-location.cjs` 解析活动目录。原有备份、停止和恢复仍经 `installed-stop.cjs`。 |
| 源码启动脚本 → `harness/scripts/start-host.cjs` | 写开发配置前取得相同的目录锁，子进程退出并停止增强记忆后关闭。 | 此历史入口另有原开发机路径依赖。本次运行检查使用项目现有的隔离测试宿主。 |
| `plugins/content-watch/index.mjs` | 插件按规范化后的采集目录取得独占权，涵盖连接设置、报告、暂停与选题。关闭时拒绝新请求，中止未读完的请求，等待已接纳操作和自有子进程退出。 | 操作级 `run.lock` 继续保护老版本互操作。已投递报告和按选题登记的消息继续去重。 |
| `plugins/media/index.mjs` → `bridge/media_service.py` | 每个 Python 子进程独立持有请求表、缓冲和关闭回执。Python 在打开身份与 SQLite 之前取得现有 runner.lock，直至执行线程全部退出。 | 重启后按 attempt、sent 和持久状态恢复。发送结果未知时不重发。 |

## 业务数据的写入者（StorageOwners）

| 数据 | 相对活动数据目录的位置 | 权威写入者与用途 |
| --- | --- | --- |
| 原生会话与正文、未发送附件 | `.local/dsh-home` 及 Harness 会话资源 | Harness 保存正文及附件回执。界面沿用原有附件 retain/release。 |
| 业务设置、未提交字段与转办目的会话 | `.local/business-flows/<sessionId>.json` | `WorkflowStore` 在同一文件内原子更新。正式 revision 和模型提示只使用已提交字段。草稿摘要匹配才清理。建案先保留目标会话编号，响应丢失时可继续同一次交接。 |
| 拓客设置、报告及选题 | `.local/content-watch/` | `core.mjs` 保存状态和来源，`connection.mjs` 管理连接，`session.mjs` 向专用会话投递。保存业务方向沿用当时的定时开关，新配置默认手动整理。 |
| 媒体版本、任务、本机导出 | `workspace/.qx-media/media.sqlite`、`workspace/.qx-media/exports` | `MediaStore`、`MediaJobs`、`exports.py`。重复保存相同内容及可见性时沿用原版本，仍检查权限、引用与预期版本。选题与项目在本机绑定。 |
| 材料、案件、来源引文 | `workspace/.qx-materials/index.sqlite`、登记的原件相对路径 | `bridge/store.py`、`business_store.py`。案件、材料哈希、历史文字和引文校验使用现有数据。历史文字快照与原件文件分别核对。 |
| 密钥及备份 | 桌面凭据目录的 `model-credentials` 与用户选择的备份位置 | 聊天凭据复用受保护存储。现有备份由 `local-backup.cjs` 调用备份工具及 `backup_snapshot.py`，恢复由 `restore-activation.cjs`、`restore-pending.cjs` 管理。 |

## 路径解析（ResolvedPaths）

| 位置 | 如何确定 |
| --- | --- |
| 安装资源 | 桌面入口传入 `QX_PAYLOAD_ROOT`。本次固定依赖取自 Windows 安装目录下的 `resources/workbench`。 |
| 活动数据目录 | 安装锚点的 `.local/data-location.json` 由 `data-location.cjs` 读取。首次安装以锚点为数据根。桌面将选中的根作为 `QX_INSTALL_DATA` 传给宿主。 |
| 采集与媒体 | 采集插件解析配置 `stateDir` 并以 `realpath` 确定写入锁。媒体 worker 使用配置的 `workspace`，按该工作区打开媒体数据库。 |
| 草稿与备份 | 业务会话编号生成 `business-flows/<sessionId>.json`。备份沿用 `inspectScope`，包含正式 JSON，忽略未完成的 `.json.tmp`，其他文件仍供人工检查。 |

## 调用关系（Callers）

| 用户入口 | 实际路径 | 决策 |
| --- | --- | --- |
| 合同审查、接待转办 | `business-client.js` → `/api/qx-business/state` → `WorkflowStore` | 只保存立场、审查程度、重点和交接摘要；恢复字段不会恢复批准。 |
| 从拓客报告选题 | 已保存的报告和条目 → 真实收件箱认领和工具调用 → 私有选题接口 → `MediaConversation` | 待核草稿权限绑定当前会话、轮次、消息、选题和项目。审定沿用后续真实用户确认。 |
| 会话导出 / 旧接口 | `media_export`、`media_job`、`/api/qx-media/download` 及已注册的 action | 旧 panel 会重定向。`/api/qx-media/action` 的 `submit` 仍供已有调用方提交显式授权任务，`media/service.py` 继续使用 `media/deepseek.py` 的 `generate` 和 `official_request`。会话草稿由当前模型起草，经现有工具本地保存。 |
| 合同意见与原文核对 | `business_store.py`、`evidence_analysis.py`、`docx_delivery.py`、`verified-delivery` | 沿用现有案件标识、哈希、原文引文和成果回执。本批没有引入新的解析器或重做 Word 编辑器。 |

## 验证入口（Commands）

开发环境在 `harness` 目录按 `pnpm-lock.yaml` 执行 `pnpm install --frozen-lockfile`。下列检查从仓库根目录运行，Node 使用 24.9 或更新版本。Windows 打包版 Python 可由环境变量 `QX_TEST_PYTHON` 指定。固定 Harness 的恢复测试可将 `QX_RESTORE_TEST_PAYLOAD` 指向测试用安装资源目录。所有回归使用合成材料，数据目录与律师工作区隔离。

| 检查 | 命令或入口 |
| --- | --- |
| 草稿、交接与附件保留 | `node --test harness/desktop/business-navigation.test.cjs harness/desktop/integration/business-workflows.test.mjs` |
| 选题与采集 | `node --test harness/plugins/content-watch/*.test.mjs harness/plugins/media/*.test.mjs` |
| 合同对照、附件与旧安装数据 | `node --test harness/desktop/integration/contract-compare*.test.mjs harness/desktop/integration/attachment-preview.test.mjs harness/desktop/attachment-preview-ui.test.cjs harness/desktop/content-watch-migration.test.cjs` |
| 任务、正式版本与选题 SQLite | `python -X utf8 -m unittest discover -s harness/bridge/tests -v` |
| 安装入口、恢复与构建覆盖 | `harness/desktop/{backup-preparation,installed-runtime,installed-startup,restore-pending,restore-flow}.test.cjs` 和 `harness/packaging/{stage,content-watch-stage}.test.cjs` |
| 正常产品入口的合成宿主 | `harness/desktop/check_business_host.cjs` 使用本机模拟模型和独立测试目录。界面构建及业务接口由固定 Harness 加载。 |

未引入新的运行时依赖。

## 本批验收

| 验收场景 | 实测结果 |
| --- | --- |
| 接待转办 | Windows 固定 Harness 加载本分支，在独立合成工作区输入 1,400 字中文摘要，切换合同会话，回到接待并刷新。逐字一致，确认框仍未勾选。明确确认后办案会话读到同一摘要，接待草稿清除。模拟建案回执丢失后，重试复用已保留的目的会话。 |
| 付费请求与取消 | 使用合成供应商回执验证已发出但未取到结论的请求保留“结果未知”。收到确定结果时保留结果与取消时间，密钥撤销或轮换后尚未发送的新任务停止。真实 Node → stdio → Python → SQLite 路径已跑通。 |
| 写入与退出 | Windows 真实子进程在 stdin 关闭后仍有后台线程工作时，第二个 Python 无法取得原工作区写锁。释放后第三个进程能打开数据库。采集目录互斥、关闭时中止阻塞请求、重新接管均有合成回归。 |
| 老版本选题与中断恢复 | 用 0.2.19 的历史草稿格式升级，普通项目仍可读、新建、续接。新选题的项目绑定与去重记录一同写入已有 `state.json`。提交中断时，用户可在拓客内容面板继续上次选题。仍按原报告核验，迟到的旧消息不会获得写入权限。 |
| 原文与附件 | 合同对比既有用例覆盖同名文件、版本改变、案件隔离、原文定位、迟到响应和部分解析。附件预览用例及固定 Harness 导航测试通过。 |
| 灾难恢复中的草稿 | 用正式 `WorkflowStore` 写入 1,200 字合成接待摘要并保留转办目标。实际运行 `backup_snapshot.py` 的创建、校验与复制，再从校验副本打开。草稿哈希、待确认状态和目标会话编号一致。 |

本批 Node 回归共 243 项，242 项通过，1 项跳过。跳过的是要求固定 restic 压缩包的 Windows 加密备份激活演练。Python 运行了 `harness/bridge/tests` 下的 12 项测试，以及 `harness/packaging/test_media_payload.py` 的 2 项源码及干净打包目录启动用例，均通过。

测量环境为 Windows、Node 24.22.3、安装版 Python 3.12.14。桌面界面使用合成案件，外部服务使用模拟回执。本轮没有生成安装包、覆盖现有安装或开展真实律师试用。

视频生成按本次范围留给下一版。跨平台查询缓存、来源收藏、分用途服务配置和新的合同成果组合视图属于实施计划中的后续功能。本批采用已有的会话、工作流存储、媒体 SQLite 和备份入口。

## 2026-11-24 Windows 独立工程验收

候选代码为 `6ea7e35`。复用官方 0.2.19 安装包的运行时和本仓库的打包函数，生成带独立数据目录的本机解包候选。安装包 SHA-256 为 `02ee7592e5107364197633bcf971b1815472ec5a750d1c0537fc62f56e251b51`，与仓库发布记录一致。使用虚构数据和预设文字，模型调用为 0。

| 路径 | 实际结果 |
| --- | --- |
| 由原版初始化，再由候选版读取同一测试数据目录 | 原合同立场、确认状态、原件哈希和旧选题保留。转办重试只产生一个办案会话。再次初始化返回 `unchanged`。 |
| 用包内 Node 启动 `desktop-runner/installed-host.cjs` | 取得本机登录回执并读取工作台 HTML。业务接口返回原采购方立场和转办记录，正常停止后台。 |
| 用包内 MCP 工具读取 `sales-dev-1.docx` | 在两个原文片段精确定位 60% 和 50% 两处付款比例。以已知摘录为输入，生成并重开 Word 和 HTML 草稿，原件哈希一致。 |
| 自动化环境中的原生首启检查 | `node harness/packaging/check-first-run.cjs <candidate> <isolated-data>` 退出 1。桌面主进程写入启动事件，候选进程记录程序目录访问错误，检查未观察到窗口。现装 0.2.19 对照组在同一检查中也未出现设置窗口。 |
| 目标 Windows 桌面的原生首启 | 正式版运行期间，从候选目录的同一可执行文件建立独立命名的硬链接 `AI师兄修复试用版.exe` 并启动。观察到「配置 API · AI师兄法律助手平台」，随后同一候选进程显示「AI师兄法律助手平台」主窗口。候选目录旁的 `AI-Shixiong-Preview-Data/.local/desktop-events.jsonl` 依次记录 `page-ready` 和 `startup_complete`。本项验证到工作台页面就绪。 |

## 2026-11-25 Windows 合同引文验收

在独立试用版打开已保存的合成采购订单会话。原来的两处段落地址均显示为普通代码。修复后，用鼠标点第 7 段、用回车打开第 8 段，右侧《虚构采购订单.docx》分别高亮“付款比例：60%。”和“付款比例：50%。”。在先前发生遮挡的 1267 × 691 窗口中，两次返回按钮均可点击，焦点和鼠标可点击区域均回到对应的引文。

跳转复用原会话中的材料读取回执、文件版本校验和现有 Word 预览。定位前后的会话日志哈希一致。文件已变化或无法确定来源时显示原因。Word 页面文字能唯一匹配时，在原件上高亮，其他情况下可核对提取段和上下文。

本轮 140 项桌面集成、附件、导航及打包准备回归全部通过。另有 3 项安装包输入校验因本机缺少构建依赖 `@electron/asar` 未完成。本轮交付为独立试用版。

### 历史回答末尾的可见性

在右侧 Word 已打开的采购订单会话复现用户反馈。1267 × 691 的窗口中，旧版输入区和表单共占 455 像素，回答末尾没有核对原文入口。修复后，审查选项默认收起为一行。在 1267 × 691、1152 × 660 两种窗口里，重新打开原回答后无需滚动即可点到第 7、8 段。两处入口的中心和边缘均未被输入区遮挡。

展开并再次收起设置后，采购方立场及原审查程度保留。鼠标打开第 7 段、Tab 和回车打开第 8 段，原件高亮分别为 60% 和 50%，返回焦点分别落回对应按钮。此轮桌面相关自动化回归 142 项全部通过。
