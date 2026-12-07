# 庭序 律师 AI

庭序是面向律师的 Windows 桌面工作台。在案件对话中添加合同或卷宗，可以审查条款、回看引文对应的原件、整理材料，也可以起草 Word 文书并保留修改前的版本。

本版为 **庭序 律师 AI 0.2.25**，适用于 Windows 10/11 x64。安装或手动升级时，请下载发布页中的 `Qunxing-Workbench-0.2.25-Setup.exe`。[0.2.25 正式发布页](https://github.com/Qiu-Shu/qx-contract-workbench/releases/tag/v0.2.25) · [桌面使用说明](harness/README.md)

## 0.2.25 更新

| 使用场景 | 这一版的变化 |
| --- | --- |
| 回看带引用的回答 | 先显示回答正文。若某条本地引用的原文或读取记录无法核对，正文下方会显示「本回答有引用待核对」，并列出原因。可从有记录的引用打开当时读取的原文。 |
| 为拓客内容核对法律依据 | 拓客会话可以检索本机公开法库中的法规和案例，并回看本回答引用的依据。客户案件和律所私有资料仍限于相应的工作范围。 |
| 读取法院公开网页 | 网页响应头未声明字符集时，读取工具会识别 HTML 声明的编码，改善部分法院页面的中文乱码。 |
| 调用本机工具 | 精简发送给模型的工具参数说明，去掉重复的名称，减少每次请求携带的文字。 |

## 安装与升级

新装时打开安装器并选择空目录。安装器自带运行环境，首次启动后填写自己的模型 API 配置。用户资料默认保存在 `%APPDATA%/QunxingHarness`，也可使用工作台内已确认的数据目录。

升级可在工作台内检查更新，或关闭程序，使用对应安装器沿原程序目录安装。每版安装器接受的旧版本有明确范围，手动升级前请核对起始版本。程序目录和用户资料分开保存，升级和卸载保留资料及加密配置。[构建与升级基线](harness/packaging/README.md) · [早期版本升级顺序](harness/packaging/UPDATES.md)

### 安装包核验

0.2.25 的 [Windows x64 安装器](https://github.com/Qiu-Shu/qx-contract-workbench/releases/download/v0.2.25/Qunxing-Workbench-0.2.25-Setup.exe) 大小为 657,119,827 字节，SHA-256 为 `412fc4ee5986920d37d16cf6cae16ecf8ae23b89de22fae0aa580dda50b3e8e1`。[下载校验清单](https://github.com/Qiu-Shu/qx-contract-workbench/releases/download/v0.2.25/SHA256SUMS.txt)

从同一发布条目取得安装器与 `SHA256SUMS.txt`，用 PowerShell 计算下载文件的 SHA-256，与清单中同名文件的摘要逐字比较。可在文件所在目录执行以下命令。

```powershell
Get-FileHash .\Qunxing-Workbench-0.2.25-Setup.exe -Algorithm SHA256
```

工作台沿用 0.2.19 的 Ed25519 公钥验证更新清单，再核对安装器的大小和 SHA-512。0.2.25 的 Windows 安装器未加 Authenticode 发布者签名，系统可能显示「未知发布者」。[版本说明](harness/packaging/release-notes.md)

## 源码与文档

当前桌面应用在 `harness/` 下。桌面界面和安装入口在 `harness/desktop/`，材料解析和业务接口在 `harness/bridge/`，会话工具在 `harness/plugins/`。本机法库和客户材料由使用者自行配置。

- [桌面使用说明](harness/README.md)涵盖合同审查、Word 出稿、脱敏导出与依据回看。
- [测试说明](harness/docs/TESTING.md)列出离线回归、Windows 桌面验收与模型评测的入口。
- [Windows 构建说明](harness/packaging/README.md)列出固定依赖、构建步骤和签名条件。以往版本的安装说明和验证结果保存在[历史交付文档](harness/docs/)。
