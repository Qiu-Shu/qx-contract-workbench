# 在 Apple Silicon Mac 上构建 AI 师兄 0.2.19

从本仓库根目录运行以下命令。准备一台 Apple Silicon Mac，安装 Xcode Command Line Tools、Python 3.11 或更新版本、uv 和 pnpm 10.32.1；保证 GitHub、npm、PyPI、Node.js 的发行地址可达。构建不会读取律所工作区或模型密钥。

```sh
python3 harness/packaging/macos/prepare.py
python3 harness/packaging/macos/build.py \
  --node .local/mac-build/node-v24.22.3-darwin-arm64/bin/node
```

第一步把依赖放入 `.local/mac-build/`。下载的原始文件位于 `cache/`，已有文件会先核验摘要；下载较慢时可通过其他渠道取得相同文件放入缓存，仍需通过同一校验。Node 24.22.3、Electron 44.8.0、restic 0.19.1、LibreOffice Kit 0.1.5、Vercel agent-desktop 1.2.0 的地址和摘要在 `prepare.py` 和 `build.py`；可移动 Python 3.12.13 的来源和摘要在 `prepare-python.sh`。Python 使用 `requirements.lock`，JavaScript 使用原 Windows 版的依赖锁及中文补丁，并为 Mac 单独补入 ARM64 的办公文档组件。浏览器适配器由 `browser/package-lock.json` 锁定。

第二步生成 `dist/mac-arm64/AI师兄法律助手平台.app` 和同目录的 DMG，随应用附带运行环境与本地工具。构建使用本地临时签名，校验完整应用签名和 DMG 内容。Developer ID 签名及 Apple 公证需要发布者单独办理。

仅调试应用时可在第二步加 `--app-only`。修改本项目源码后，可用 `--refresh --app-only` 刷新已有本地构建并重新签名。修改运行依赖时请移走旧的应用和 DMG 并重新构建。如需从已验证应用单独生成安装镜像，在移走旧镜像后运行 `python3 harness/packaging/macos/build.py --dmg-only`。
