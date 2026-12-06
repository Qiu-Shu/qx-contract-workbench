# 拓客按需整理与七天复用验收

从项目根目录运行。耐久入口直接加载产品的拓客服务、采集解析和磁盘存储，外部搜索、详情和摘要发送到本机合成 HTTP 服务。每次运行使用一个尚未创建的独立证据目录。

```powershell
$evidence = Join-Path $env:TEMP ('qx-content-watch-' + [guid]::NewGuid())
node harness/tests/content-watch-endurance/run.mjs --self-check $evidence
node harness/tests/content-watch-endurance/run.mjs --inspect $evidence
```

`--self-check` 观察 80 秒。配置画像后，脚本显式请求一次整理，预期四次搜索、一次详情和一次摘要。随后重开服务并观察空闲期，最后再次请求同条件内容，核对复用同一报告、采集时间和原文件，三类调用均无增量。

`--run` 保留 73 小时实时时长，观察范围覆盖旧版的三天自动执行周期。首轮后一小时重开服务，空闲期间应始终保持原报告和调用次数。结束时的手动请求仍在七天有效期内，应直接复用。短验收单独记录为 `self-check-passed`。

`manifest.json` 记录源码和运行时文件摘要，`events.jsonl` 记录启动、重开、小时心跳和结束，`summary.json` 记录调用次数、耗时和内存峰值，`state/` 与 `summary-receipts.jsonl` 保存合成报告和摘要回执。单调时钟决定实际时长。采样间隙、墙上时钟跳变和进程中断分别标记；检查报告中的最终状态和时间，再判断观察是否完整。`--inspect` 只核对 PID 是否存在，进程身份须结合路径、命令行和启动时间确认。

专项测试覆盖到期边界、任务互斥、断连、进程中断和重启恢复。完整主机验收还使用锁定版本的 Harness、真实 HTTP 和持久会话，检查旧版逾期任务启动后保持空闲，同条件在七天内复用，模拟过期后仅由显式请求重新采集，并核对旧报告原文。

```powershell
node --test harness/tests/content-watch-endurance.test.mjs
$env:QX_TEST_HARNESS_MODULES = (Resolve-Path 'harness/node_modules').Path
node harness/tests/content-watch-harness/run.mjs
```
