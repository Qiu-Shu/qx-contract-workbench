# 庭序 律师 AI

庭序是面向律师的 Windows 桌面工作台。在案件对话中添加合同或卷宗，可以审查条款、回看引文对应的原件、整理材料，也可以起草 Word 文书并保留修改前的版本。

本版为 **庭序 律师 AI 0.2.27**，适用于 Windows 10/11 x64。安装或手动升级时，请下载发布页中的 `Qunxing-Workbench-0.2.27-Setup.exe`。[0.2.27 正式发布页](https://github.com/Qiu-Shu/qx-contract-workbench/releases/tag/v0.2.27) · [桌面使用说明](harness/README.md)

## 0.2.27 更新

Windows 意外关机后，重新打开庭序即可自动恢复后台，无需手动清理文件。如果 Windows 已把原进程号和端口分给其他程序，庭序会重新连接自己的后台。

## 0.2.26 更新

| 使用场景 | 这一版的变化 |
| --- | --- |
| 核对回答中的法律依据 | 点击《中华人民共和国民法典》第二百三十五条这样的中文引用，即可在右侧查看该次检索或读取的详情。历史回答和正文中的法规工具记录也使用中文名称。 |
| 在聊天或资料库添加文件 | 选择、粘贴或拖入文件时，文件进入当前窗口。开启脱敏后，逐份核对原件名称、大小和总份数；点「取消本批」可回到原窗口继续操作。 |
| 核对资料库上传结果 | 上传进度和列表显示入库副本的实际字节数。已保存但关联工作时遇到问题的文件只计一次。普通上传中取消后，可从列表核对已保存的资料。 |
| 从备份恢复 | 在资料库选择 ZIP，或在知识库管理中选择 JSON、JSONL 备份，取消选择后都停留在原窗口。 |

## 安装与升级

新装时打开安装器并选择空目录。安装器自带运行环境，首次启动后填写自己的模型 API 配置。用户资料默认保存在 `%APPDATA%/QunxingHarness`，也可使用工作台内已确认的数据目录。

升级可在工作台内检查更新，或关闭程序，使用对应安装器沿原程序目录安装。每版安装器接受的旧版本有明确范围，手动升级前请核对起始版本。程序目录和用户资料分开保存，升级和卸载保留资料及加密配置。[构建与升级基线](harness/packaging/README.md) · [早期版本升级顺序](harness/packaging/UPDATES.md)

### 安装包核验

0.2.27 的 Windows x64 安装器大小为 657,501,998 字节，SHA-256 为 `35025bc8bfc6e65229ba58c711b050897dca67303974d1e4bd8bbc8251e6dd4e`。[下载完整安装器](https://github.com/Qiu-Shu/qx-contract-workbench/releases/download/v0.2.27/Qunxing-Workbench-0.2.27-Setup.exe) · [下载校验清单](https://github.com/Qiu-Shu/qx-contract-workbench/releases/download/v0.2.27/SHA256SUMS.txt)

从同一发布条目取得安装器与 `SHA256SUMS.txt`，用 PowerShell 计算下载文件的 SHA-256，与清单中同名文件的摘要逐字比较。可在文件所在目录执行以下命令。

```powershell
Get-FileHash .\Qunxing-Workbench-0.2.27-Setup.exe -Algorithm SHA256
```

工作台沿用 0.2.19 的 Ed25519 公钥验证更新清单，再核对安装器的大小和 SHA-512。0.2.27 的 Windows 安装器未加 Authenticode 发布者签名，系统可能显示「未知发布者」。[版本说明](harness/packaging/release-notes.md)

## 源码与文档

当前桌面应用在 `harness/` 下。桌面界面和安装入口在 `harness/desktop/`，材料解析和业务接口在 `harness/bridge/`，会话工具在 `harness/plugins/`。本机法库和客户材料由使用者自行配置。

- [桌面使用说明](harness/README.md)涵盖合同审查、Word 出稿、脱敏导出与依据回看。
- [测试说明](harness/docs/TESTING.md)列出离线回归、Windows 桌面验收与模型评测的入口。
- [Windows 构建说明](harness/packaging/README.md)列出固定依赖、构建步骤和签名条件。以往版本的安装说明和验证结果保存在[历史交付文档](harness/docs/)。
