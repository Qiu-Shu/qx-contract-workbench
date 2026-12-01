# 小小爬虫（自媒体数据采集工具）

一个面向非技术用户的桌面采集工具：选平台、填关键词、扫码登录，自动把
帖子/评论/图片/视频整理成 Excel 表格 + HTML 画廊，落在桌面。

本目录是**可复现的源码与打包工程**，不是二进制成品。成品（529MB 自包含 app
压缩包）在对应的 GitHub Release 附件中。

## 支持平台

GUI 界面可点选 5 个平台：

| 平台 | 代号 | 登录 | 下载媒体 | 备注 |
|---|---|---|---|---|
| 小红书 | xhs | 扫码 / Cookie | 是（原图自动补下） | 限流需等待；笔记需带 xsec_token |
| 抖音 | dy | 扫码 / Cookie | 是 | 扫码后可能需手机验证；风控较严 |
| B站 | bili | 扫码 / Cookie | 是 | 偶发 412 自动改浏览器内请求 |
| 微博 | wb | 扫码 / Cookie | 是 | 条目无标题，正文在内容字段 |
| 知乎 | zhihu | 扫码 / Cookie | 否（文字为主） | 签名依赖 node，包内已自带 |

命令行还支持快手（ks）、贴吧（tieba），但 GUI 未做入口。

## 目录结构

```
xiaoxiao-pachong/
├── src/                  # 程序源码（Python 3.11）
│   ├── main.py           # 命令行入口
│   ├── gui_app.py        # 图形界面入口（tkinter）
│   ├── api_server.py     # 本地 HTTP 接口
│   ├── finish.py         # 采后处理：生成 Excel / 画廊 / 图片归档
│   ├── media_platform/   # 各平台爬虫实现
│   ├── config/           # 各平台配置
│   ├── libs/zhihu.js     # 知乎签名算法（execjs 执行）
│   └── ...
├── build_mac_app.sh      # macOS 自包含打包脚本
├── SHA256SUMS.txt        # 成品包校验和
└── README.md
```

## 从源码到可分发 app（macOS / Apple Silicon）

```bash
# 1. 准备环境（Python 3.11 + 依赖 + 内置浏览器）
cd src
uv venv --python 3.11 .venv
uv pip install -r requirements.txt
uv run playwright install chromium     # 下载内置 Chromium 到 .pw-browsers

# 2. 打包成自包含 .app（把 python/node/chromium/依赖全塞进去）
cd ..
./build_mac_app.sh ./src 小小爬虫.app

# 3. 压缩分发
ditto -c -k --sequesterRsrc --keepParent build-stage/小小爬虫.app 小小爬虫.zip
```

打包要点（脚本已处理）：
- **Python 解释器整包**搬入（tkinter 依赖 lib/tcl9.0、lib/tk9.0，不能只拷二进制）
- **venv 的 python 软链改实体副本**：软链经压缩/IM/网盘传输易丢，直接复制二进制更稳
- **launcher 全相对路径**：从 app 自身位置推导，不写死任何用户目录
- **node 注入 PATH**：execjs 找不到 node 会退化到 Nashorn(Java) 导致知乎签名崩，
  必须在 python 启动前把 node 放进 PATH（execjs 在 import 时缓存运行时探测）
- **ad-hoc 深度签名** `codesign --force --deep --sign -`：非公证 app，目标机首次
  打开仍会被 Gatekeeper 提示"无法验证开发者"，需右键→打开，或
  `xattr -dr com.apple.quarantine <app>` 解除。

## 隐私

本目录**不含**任何登录态、Cookie、用户关键词、采集数据或浏览记录。
浏览器 profile（`browser_data/`）、采集数据（`data/`）均在 `.gitignore` 中排除，
且打包时从不纳入。所有登录态由使用者在自己的机器上重新扫码生成。

## 许可

本工具仅供学习研究。使用者应遵守各平台的使用条款与 robots.txt，
不得用于商业用途或大规模抓取。
