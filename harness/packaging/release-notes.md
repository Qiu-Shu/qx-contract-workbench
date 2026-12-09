# 庭序 律师 AI 0.2.27 · Windows x64

- Windows 意外关机后，再次打开庭序会核对系统的开机记录，自动恢复后台，无需删除资料目录中的文件。
- Windows 把原进程号和端口分给其他程序时，庭序会重新建立自己的连接。同一次开机仍在运行的后台继续受到保护。
- 已安装 0.2.26 的用户可沿原程序目录升级。

工作台用原 Ed25519 公钥核验更新清单，并核对安装器大小与 SHA-512。手动下载可以用随附的 `SHA256SUMS.txt` 核验文件。本版安装器未加 Windows Authenticode 发布者签名，系统可能显示「未知发布者」。[0.2.27 正式发布页](https://github.com/Qiu-Shu/qx-contract-workbench/releases/tag/v0.2.27)
