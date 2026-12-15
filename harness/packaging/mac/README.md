# macOS arm64 构建与验证

支持目标是 Apple Silicon、macOS 14 及以上。锁定的 ONNX Runtime 1.31.1 提供 macOS 14 arm64 轮子。Electron、Node、CPython 和 LibreOfficeKit 的具体版本、来源和 SHA-256 均在 `inputs.json`。可在 Windows 上检查包中可执行文件的 Mach-O CPU 类型，无需运行下载的程序。

## 在任意开发机验证输入

从仓库根目录运行，Python 需为 3.11 或以上。第一个目录存放四个归档，第二个目录存放两套 Python 环境共用的 PyPI 原始文件。

```sh
python3 harness/packaging/mac/verify_inputs.py /path/cache --fetch
python3 harness/packaging/mac/verify_python_inputs.py /path/python-inputs
python3 harness/packaging/mac/test_inputs.py
```

Python 锁按 CPython 3.12、macOS 14 arm64 生成。文档环境 98 项，Scrapling 环境 47 项，共 118 个不同的制品。统一采用 PyPI 的 SHA-256 和具体下载地址。唯一需要从源码构建的是纯 Python 的 odfpy 1.4.1。要刷新锁，可以用 uv 0.13.10 分别解析同目录的 `documents.in` 和 `scrapling.in`，设置 `MACOSX_DEPLOYMENT_TARGET=14.0`、`--python-version 3.12 --python-platform aarch64-apple-darwin --no-header --no-annotate`，然后用 `lock_python_inputs.py <解析结果> <相应的锁文件>` 选择准确的平台制品。该刷新脚本额外需要 packaging 和 curl。

## 在 Apple Silicon 上装配

构建机使用 macOS 14+、Xcode Command Line Tools、Node 24.24.0、pnpm 11.25.0 和 CPython 3.12。Python 构建环境与包内运行时独立。最终用户的 Node、Python、OCR、Office 引擎与 Chromium 由应用提供。先获取上面的两个输入目录并安装仓库锁定的 electron-builder 工具。

```sh
npm ci --prefix harness/packaging
python3.12 -m venv /path/build-venv
/path/build-venv/bin/python -m pip install --require-hashes -r requirements-build.lock
/path/build-venv/bin/python harness/packaging/mac/prepare_wheels.py /path/python-inputs /path/new-wheelhouse
node harness/packaging/mac/build.cjs /path/cache /path/new-wheelhouse /path/new-stage
```

构建开始前核对输入，复用仓库现有 pnpm 锁、四个包补丁和七个经摘要校验的界面调整，再将业务桥接、种子、标签、配置及主进程放入临时目录。应用内的数据路径始终从用户数据根解析。Playwright 在构建期间下载该版本要求的 Chromium，随包提供给 Scrapling。Python 环境使用离线 wheelhouse 并执行 `pip check`。装配会实际运行合成 Word 业务 MCP、调用 Office 引擎把合成 Word 转为 PDF，并检查所有本机二进制的架构与符号链接。默认生成未签名本地候选，关闭更新；失败时保留 staging 以便定位。

仅在获授权提交 Apple 公证的发布作业中设置 `CSC_NAME`（本机 Developer ID Application 身份）和 `APPLE_KEYCHAIN_PROFILE`（notarytool 钥匙串配置），并在上一条命令末尾加 `--signed`。设置了专用钥匙串时可同时设置 `APPLE_KEYCHAIN`。构建器在签名后、生成 ZIP 前完成 app 公证，经校验后另行公证并 staple DMG。脚本核对签名身份、团队、时间戳和 Hardened Runtime，验证 DMG、ZIP 内 app 的 staple、生成文件摘要，并将完整 ZIP 写入 `latest-mac.yml`。构建本身使用 `publish: never`，正式分发为独立操作。对应工具说明见 [electron-builder macOS](https://www.electron.build/v26/docs/mac/)、[签名与更新](https://www.electron.build/v26/docs/features/auto-update/) 和 [Apple 公证指南](https://developer.apple.com/documentation/security/notarizing-macos-software-before-distribution)。

## A03 仍需真机验收

从真实下载的最终 DMG 在干净 Mac 上安装。第一次打开前断网，保留 quarantine 和 Gatekeeper，验证首次打开、本地导入、原文定位、Word 导出与关闭重开。另行联网验证 Keychain 读写及经授权的模型调用，用两版有相同签名身份的包验证完整 ZIP 更新、明确确认、退出后台和更新后的资料。Mac 评测子包的单机绑定同样需要实测。

构建产物同目录保存 `artifact-digests.json`，staging 中保存 `app-before-acceptance.json`。可对实际安装的 app 运行 `python3 harness/packaging/mac/audit_bundle.py "<实际 .app 路径>" check /path/new-stage/app-before-acceptance.json`，并再次执行 `codesign --verify --deep --strict "<实际 .app 路径>"`。

2026-11-28 在 Windows 实际校验了四个主运行时的归档摘要、许可证和 arm64 可执行文件，以及 118 个 PyPI 归档与其中 237 个 Mach-O arm64 扩展或可执行成员。pnpm 以 `--os darwin --cpu arm64 --frozen-lockfile` 安装了 616 个包，核对七个原生 npm 包的十个 Mach-O 文件；另用 node-pty 实物验证保留两个 arm64 启动文件、移除六处分发包内附带的其他平台目录。核对三处业务补丁的原始输入，并从实物生成 skill／工具标签。Mac 配置与模拟更新交接 4 项、Python 校验负例等 3 项均在 Windows 通过。macOS 构建、原生 Keychain、真实两版更新、签名、公证、Gatekeeper 断网首开和 Mac 评测绑定均待有条件的 Mac 验证；本记录不计入 A03 通过。
