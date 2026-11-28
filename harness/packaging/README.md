# Windows x64 安装与候选构建

当前源码生成 0.2.22 Windows x64 候选。此前的 0.2.21 为较早的本机候选。0.2.20 是已在本机正式使用的手动安装版。保留 0.2.14～0.2.19 的固定升级路径，并加入本机 0.2.20 基线。构建时在 `QX_RELEASE_CACHE` 提供 `Qunxing-Workbench-0.2.20-Setup.exe`；其固定摘要和解包树摘要在 `bootstrap.lock.json`，该文件尚无公开下载地址。私有构建环境应从受控制品库取得同一份字节。此候选的原生验收状态见 [个人版任务记录](../docs/personal-launch/STATUS.md)。

0.2.19 已发布，完成本机升级与公开下载核验，沿用原更新签名身份。[下载页](https://github.com/Qiu-Shu/qx-contract-workbench/releases/tag/v0.2.19) · [发布记录](../docs/2026-11-15-0.2.19发布.md)。

Windows 10/11 x64，当前 Windows 用户安装；自带 Node、Python、文档与浏览器工具运行环境。首次运行填写自己的模型配置。资料与加密设置位于 `%APPDATA%/QunxingHarness`，程序目录可自选；业务代码从运行配置取得根目录。

安装流程：新用户选择空文件夹；已有固定的官方 0.2.14、0.2.15、0.2.16 、已验收的 0.2.17 候选版或官方 0.2.18沿原目录升级，只替换变化的程序文件；更早版本按 0.2.6 → 0.2.7 → 0.2.9 → 0.2.10 → 0.2.14 → 0.2.19 顺序继续升级，0.2.5 及以前先手动安装 0.2.6。若程序文件曾被手工修改，严格基线核验会拒绝覆盖。当前安装器不是任意旧版本的全量修复器。

旧版增量下载失败时，可手动下载本版安装器并沿原目录安装一次，无需卸载。新下载器支持有限重试与完整包接续；完整包校验和资料隔离继续有效。

## 从源码打包

在 Windows x64 上准备 Node 24.9+、npm、Git，建议构建与验证磁盘剩余 30 GB。以下均从 `harness` 目录执行，输出路径由你自行选择，不必安装到固定盘符。

```powershell
npm ci --prefix packaging
node packaging/stage.cjs ../.local/release-stage
node packaging/build.cjs ../.local/release-stage ../.local/release-output
```

`stage.cjs` 下载并核验 `bootstrap.lock.json` 固定的官方 0.2.14 安装包和 7-Zip。也可在第二参数提供已下载的官方安装包；仍必须通过摘要校验。它提取基线、复制候选目录，然后叠加本仓库应用代码、默认 Skill、配置和三处第三方依赖修补，生成 ASAR 与 `source-manifest.json`。新建阶段拒绝覆盖已有目录；源码更改后可用 `node packaging/stage.cjs <stage> --refresh`，随后使用新的输出目录构建。

**运行时来源。** `runtime-manifest.json` 登记当前 Windows x64 组件、必需路径、许可证和摘要。Node 24.22.1 直接使用 nodejs.org 的 Windows x64 可执行文件及同版本上游许可证，缓存名分别为 `node-v24.22.1-win-x64.exe` 和 `node-v24.22.1-LICENSE`。Electron、三套 Python 布局、Harness、Office 和浏览器依赖继续使用已固定摘要的 0.2.14 制品。三处覆盖限定上游包版本及原始文件摘要。OTel 的 reporters.js 只可添加到原先没有该文件的基线。MCP 覆盖把 SDK 加载推迟到连接或执行时。OTel 入口保留轻量服务，新增 reporters.js 存放按需创建的事件与会话日志传输实现。上游版本更换时须使用本机 MCP 与日志回归后重新核定。开发者安装目录和用户数据不属于构建输入。

**更新依赖。** ASAR 内的 electron-updater 6.8.12 和 builder-util-runtime 9.7.1 从各自 npm 制品重新提取，校验 `updater-artifacts.json` 的摘要，构建时再从 ASAR 回读实际版本。开发安装使用同版本的 pnpm 锁。这个上游补丁覆盖差分下载的跨来源重定向和旧 blockmap 处理。[上游发布说明](https://github.com/electron-userland/electron-builder/releases/tag/electron-updater%406.8.12)

**Python 候选。** 用 Astral 20260929 Windows x64 CPython 3.12.14 的 install_only 包（SHA-256 `28728baf30b65e263f0b25c5a85be8226e7ab0d212fbadd6a8f0f796139fa804`），配合现有文档依赖实际完成了合成 Word 模板导出回读与 PDF 打开。Windows 桌面辅助工具使用 3.14，Scrapling 有独立的 `._pth` 和原生依赖。当前发布布局继续保留三套现有环境，切换来源前须分别验证这些入口、共享包和随包许可。[上游分发说明](https://gregoryszorc.com/docs/python-build-standalone/main/running.html)

构建工具固定版本在 `packaging/package-lock.json`。可通过 `QX_BUILD_MODULES` 指向已安装的构建依赖目录，`QX_BUILD_CACHE` 指定工具缓存；默认使用项目内目录。`QX_HDIFFPATCH_DIR` 如有指定也会核验摘要。历史 Python 打包入口已转发到新入口。

额外升级基线记录于同一锁文件的 `upgradeBases`，暂存时按摘要下载、解包，并校验整个目录。`QX_RELEASE_CACHE` 可指向存放官方安装器的缓存目录，文件名保持发布名；复用前仍验证摘要。0.2.17 候选以原始字节归档在 v0.2.18 附件 `Qunxing-Workbench-0.2.17-baseline-archive.exe`，仅作重建基线；普通用户不要选择该文件安装。构建时为每个已固定基线生成独立差异，安装时按实际程序标记摘要选择对应计划，以兼容注册表已更新而文件事务未完成的中断恢复；路径由暂存与实际安装目录推导。

## 签名与发布

内部候选允许无签名构建。正式分发构建设置 `QX_RELEASE_CHANNEL=production`、`QX_WINDOWS_CERT_SHA1`（当前 Windows 证书存储区签名证书指纹）和 `QX_UPDATE_SIGNING_KEY`，并提供 Windows SDK 的 `signtool.exe`（可用 `QX_SIGNTOOL_PATH` 指定）。制作包和差分前签署桌面 EXE，安装器由 electron-builder 签署。签名后用 Windows 验证证书状态及指纹，然后生成更新元数据。如签名构建中断，先用 `stage.cjs <stage> --refresh` 还原干净候选，再指定新输出目录。

正式发布者设置 `QX_UPDATE_SIGNING_KEY` 为原更新私钥的位置，再构建或运行 `node packaging/update-release.cjs sign <output> packaging/update-notes.txt`。私钥必须匹配 `desktop/update-config.json` 公钥，不能提交或上传。缺任一签名条件时只生成 `latest.unsigned.yml`。事后签发会重新验证同一安装器的 Authenticode 签名、大小和 SHA-512。这里的 Ed25519 更新签名不是 Windows Authenticode 证书。

正式附件为安装器、`.blockmap`、已签名 `latest.yml` 与 `SHA256SUMS.txt`；Git 标签必须指向对应源码。发布前核对附件摘要、公钥验证和发布标签。

构建输出里的 `source-manifest.json` 与 `release-evidence.json` 保存运行时、源码提交、候选目录及最终安装器摘要。对未签名内部候选执行 `node packaging/check-release.cjs <stage> <output> <新解包目录> --internal`，按文件核对安装器实际载荷和差分输入；结果写入 `internal-verification.json`。正式更新使用同一命令的默认签名验证模式。

## 验证

设 `QX_TEST_APP` 为候选目录的 `resources/workbench`，设置 `PYTHONDONTWRITEBYTECODE=1`，以其 `runtime/node.exe` 执行 `--test tests/*.test.mjs tests/*.test.cjs desktop/host-recovery.test.cjs desktop/installed-runtime.test.cjs packaging/incremental-package.test.cjs packaging/incremental-install.test.cjs packaging/verify-stage.test.cjs`。原生增量测试需设置 `QX_HPATCHZ_TEST_EXE` 为已校验 hpatchz.exe；跳过不算通过。不要在打包期间运行任何候选程序或测试。

构建前核验整个基线目录摘要、全部仓库来源、生成物和未修改依赖；额外缓存/文件会阻止打包。归档前后再次比较整个候选目录，防止全量安装与增量计划不一致。

下载链路另执行 `node --test desktop/update-download.test.cjs desktop/updates.test.cjs`，覆盖真实本地HTTP、缓存错配、连接中断、完整包损坏、取消及错误分类；不能只验证安装差异而跳过下载器。`check-production-delta.cjs <old-release> <new-release>` 使用正式安装器与blockmap回放下载重建并核对签名，临时目录可由系统TEMP指定。

`check-incremental-installer.cjs` 和 `check-fresh-installer.cjs` 用隔离 QA 安装标识与虚构数据验证真实 NSIS；`QX_INSTALL_TEST_ROOT` 指定测试目录。`check-full-incremental.cjs <stage/base> <output> <test-output-parent>` 对完整发行差异进行隔离回放，检查未变文件与自加文件保留。不能在用户真实目录运行测试安装。
