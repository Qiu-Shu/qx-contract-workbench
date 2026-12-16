# Windows x64 安装与发行构建

Windows x64 正式版为 0.2.30，采用 Harness 0.3.0-rc.2。安装器支持空目录新装，以及沿原目录升级已锁定的 0.2.14～0.2.20、0.2.22、0.2.23 D11、0.2.24、0.2.25、0.2.26、0.2.27、0.2.28 和 0.2.29。构建时在 `QX_RELEASE_CACHE` 提供 0.2.20、0.2.22、0.2.23、0.2.24 和 0.2.25 的原安装器，其余基线可从发布页下载。文件名与摘要见 `bootstrap.lock.json`。0.2.22 的日用法库补丁、0.2.24 的日用检索修复及 0.2.25 日用修复通过程序文件摘要识别。[核验手动下载的安装器](../../README.md#安装包核验)

0.2.30 更新沿用 0.2.19 的 Ed25519 签名身份。[0.2.30 正式发布页](https://github.com/Qiu-Shu/qx-contract-workbench/releases/tag/v0.2.30) · [0.2.19 发布记录](../docs/2026-11-15-0.2.19发布.md)

Windows 10/11 x64，当前 Windows 用户安装；自带 Node、Python、文档与浏览器工具运行环境。首次运行填写自己的模型配置。资料与加密设置位于 `%APPDATA%/QunxingHarness`，程序目录可自选；业务代码从运行配置取得根目录。

新用户选择空文件夹。已有用户从上方列出的版本沿原目录升级，安装器根据旧程序的文件摘要选择增量计划。如果旧版文件不匹配已登记的基线，安装会停止并保留现有文件。更早版本请按[历史升级顺序](UPDATES.md)先升至 0.2.14。

旧版增量下载失败时，可手动下载本版安装器并沿原目录安装一次，无需卸载。新下载器支持有限重试与完整包接续；完整包校验和资料隔离继续有效。

## 从源码打包

Windows x64 构建需要 Node 24.24.0、pnpm 11.25.0、npm 和 Git。建议为 15 份基线、构建和解包验证预留至少 60 GB 磁盘空间。以下均从 `harness` 目录执行，输出路径由你自行选择，不必安装到固定盘符。

```powershell
npm ci --prefix packaging
node packaging/stage.cjs ../.local/release-stage
node packaging/build.cjs ../.local/release-stage ../.local/release-output
```

`stage.cjs` 下载并核验 `bootstrap.lock.json` 固定的官方 0.2.14 安装包和 7-Zip。也可在第二参数提供已下载的官方安装包；仍必须通过摘要校验。它提取基线、复制候选目录，单独按锁文件生成 Harness 依赖，再叠加本仓库应用代码、默认 Skill 和配置，生成 ASAR 与 `source-manifest.json`。新建阶段拒绝覆盖已有目录；源码更改后可用 `node packaging/stage.cjs <stage> --refresh`，随后使用新的输出目录构建。

**运行时来源**　`runtime-manifest.json` 登记 Windows x64 组件、必需路径、许可证和摘要。Node 24.24.0 使用 nodejs.org 的可执行文件和上游许可证。Electron、三套 Python 与专用浏览器目录沿用固定摘要的基线。`stage-harness.cjs` 在独立临时目录中按 pnpm 锁重建生产依赖，校验四项补丁、七个界面文件和 Windows 本机组件。Office 从固定摘要的 `libreoffice-kit-win32-x64-0.2.4.tgz` 装入，缓存目录由 `QX_RELEASE_CACHE` 指定。暂存清单包含依赖输入及文件摘要，构建前检查缺失、修改及意外夹带的文件。开发者安装目录和用户数据不属于构建输入。

开发环境执行 `pnpm install --frozen-lockfile`。若按 CI 方式禁用了脚本，随后执行 `node scripts/harness-clients.cjs`。开发目录中的旧版原生 Office 包会触发版本检查，须重新准备该包。见[升级验证记录](../docs/2026-12-15-0.2.29发布.md)。

**更新依赖。** ASAR 内的 electron-updater 6.8.12 和 builder-util-runtime 9.7.1 从各自 npm 制品重新提取，校验 `updater-artifacts.json` 的摘要，构建时再从 ASAR 回读实际版本。开发安装使用同版本的 pnpm 锁。这个上游补丁覆盖差分下载的跨来源重定向和旧 blockmap 处理。[上游发布说明](https://github.com/electron-userland/electron-builder/releases/tag/electron-updater%406.8.12)

**Python 候选。** 用 Astral 20260929 Windows x64 CPython 3.12.14 的 install_only 包（SHA-256 `28728baf30b65e263f0b25c5a85be8226e7ab0d212fbadd6a8f0f796139fa804`），配合现有文档依赖实际完成了合成 Word 模板导出回读与 PDF 打开。Windows 桌面辅助工具使用 3.14，Scrapling 有独立的 `._pth` 和原生依赖。当前发布布局继续保留三套现有环境，切换来源前须分别验证这些入口、共享包和随包许可。[上游分发说明](https://gregoryszorc.com/docs/python-build-standalone/main/running.html)

构建工具固定版本在 `packaging/package-lock.json`。可通过 `QX_BUILD_MODULES` 指向已安装的构建依赖目录，`QX_BUILD_CACHE` 指定工具缓存；默认使用项目内目录。`QX_HDIFFPATCH_DIR` 如有指定也会核验摘要。历史 Python 打包入口已转发到新入口。

额外升级基线记录于同一锁文件的 `upgradeBases`，暂存时按摘要下载、解包，并校验整个目录。`QX_RELEASE_CACHE` 可指向存放官方安装器的缓存目录，文件名保持发布名；复用前仍验证摘要。0.2.17 候选以原始字节归档在 v0.2.18 附件 `Qunxing-Workbench-0.2.17-baseline-archive.exe`，仅作重建基线；普通用户不要选择该文件安装。构建时为每个已固定基线生成独立差异，安装时按实际程序标记摘要选择对应计划，以兼容注册表已更新而文件事务未完成的中断恢复；路径由暂存与实际安装目录推导。

### 多版本增量安装

0.2.29 在同一份 NSIS 安装包中保留 14 个版本和 3 种曾部署的程序变体。打包时先逐个核对旧版目录。只有所有基线的旧摘要（含原先不存在的文件）和新摘要均相同的变更才进入 `common.hdiff`。每个版本的应用标记和旧部署变体涉及的文件单独处理。构建目录使用硬链接复用这份补丁，须位于支持硬链接的同一卷。分发只需完整安装器和相应校验文件。

0.2.30 将上述 17 条路径的共同变更清单保存为一份 `common.json`，按旧版 Node 摘要复用两份 `node.hdiff`。从 0.2.29 升级使用独立补丁，同时清理旧依赖中会遮挡新版模块的空目录。Windows x64 运行包排除指定的调试映射、其他平台二进制、历史扩展和开发文档，保留当前微信扩展、运行环境及许可证。

安装器按旧程序字节匹配升级计划，核对所需清单、补丁和原文件，在事务暂存目录内展开差异。完整目标清单逐文件核对通过后才替换旧程序。计划不匹配、文件缺失或摘要不符时中止升级。事务日志保存合并后的清单，恢复时无需找回共用清单文件。历史单补丁事务沿用原来的恢复机制。

复验 0.2.28 时可从 `harness` 运行 `node packaging/check-full-incremental.cjs <stage>/upgrade-bases/0.2.28 <output>/from-0.2.28 <独立测试目录>`。回放时请保留该版本的整个 `incremental` 目录，包含共用补丁。

## 签名与发布

正式构建使用干净的源码提交，设置 `QX_RELEASE_CHANNEL=production`，并将 `QX_UPDATE_SIGNING_KEY` 指向与 `desktop/update-config.json` 公钥匹配的原 Ed25519 私钥。发布者保管私钥，客户端只需内置公钥即可验证更新清单。内部构建可生成 `latest.unsigned.yml` 供隔离测试。

0.2.30 沿用 0.2.19 的签名方式。更新清单绑定安装器的大小和 SHA-512，下载后由客户端复核。本版安装器未加 Windows Authenticode 发布者签名，Windows 可能显示「未知发布者」。如后续使用 Windows 证书，可设置 `QX_WINDOWS_CERT_SHA1` 并提供 Windows SDK 的 `signtool.exe`，在生成差分和更新清单前完成应用与安装器签名。

正式附件为安装器、`.blockmap`、已签名 `latest.yml` 与 `SHA256SUMS.txt`；Git 标签必须指向对应源码。发布前核对附件摘要、公钥验证和发布标签。

构建输出里的 `source-manifest.json` 与 `release-evidence.json` 保存运行时、源码提交、候选目录及最终安装器摘要。对未签名内部候选执行 `node packaging/check-release.cjs <stage> <output> <新解包目录> --internal`，按文件核对安装器实际载荷和差分输入；结果写入 `internal-verification.json`。正式更新使用同一命令的默认签名验证模式。

## 验证

设 `QX_TEST_APP` 为候选目录的 `resources/workbench`，设置 `PYTHONDONTWRITEBYTECODE=1`，以其 `runtime/node.exe` 执行 `--test tests/*.test.mjs tests/*.test.cjs desktop/host-recovery.test.cjs desktop/installed-runtime.test.cjs packaging/incremental-package.test.cjs packaging/incremental-install.test.cjs packaging/verify-stage.test.cjs`。原生增量测试需设置 `QX_HPATCHZ_TEST_EXE` 为已校验 hpatchz.exe；跳过不算通过。不要在打包期间运行任何候选程序或测试。

构建前核验整个基线目录摘要、全部仓库来源、生成物和未修改依赖；额外缓存/文件会阻止打包。归档前后再次比较整个候选目录，防止全量安装与增量计划不一致。

下载链路另执行 `node --test desktop/update-download.test.cjs desktop/updates.test.cjs`，覆盖真实本地HTTP、缓存错配、连接中断、完整包损坏、取消及错误分类；不能只验证安装差异而跳过下载器。`check-production-delta.cjs <old-release> <new-release>` 使用正式安装器与blockmap回放下载重建并核对签名，临时目录可由系统TEMP指定。

`check-incremental-installer.cjs` 和 `check-fresh-installer.cjs` 用隔离 QA 安装标识与虚构数据验证真实 NSIS；`QX_INSTALL_TEST_ROOT` 指定测试目录。`check-full-incremental.cjs <stage/base> <output> <test-output-parent>` 对完整发行差异进行隔离回放，检查未变文件与自加文件保留。不能在用户真实目录运行测试安装。
