# 合同审查原文与操作验收

本轮从合同修复提交 `cc8dfe0` 建立 `feat/contract-evidence-acceptance`。案件记忆并行分支为 `feat/case-memory-review`。以下命令从仓库的 `harness` 目录执行，使用合成材料。

## 离线业务与界面

将 `QX_TEST_PYTHON` 指向安装载荷中的 `runtime/python/python.exe`，将 `QX_QA_PAYLOAD` 指向包含该文件的 workbench 载荷根目录。Chromium 可通过 `QX_QA_BROWSER` 指定。

```powershell
$env:QX_LEGACY_ROOT = (Resolve-Path legacy).Path
$env:NODE_PATH = Join-Path $env:QX_QA_PAYLOAD 'node_modules'
node --test scripts/contract-payment-evaluation.test.cjs scripts/test-practice-e2e-checks.cjs scripts/skill-eval-budget.test.cjs scripts/skill-eval-campaign.test.cjs
& $env:QX_TEST_PYTHON -m unittest discover -s bridge -p test_contract_citations.py -v
node --test desktop/integration/contract-*.test.mjs desktop/business-navigation.test.cjs desktop/installed-contract-migration.test.cjs desktop/skill-quality-migration.test.cjs
node desktop/check_contract_source_ui.cjs
```

| 合成材料 | 需要验出的差异 |
| --- | --- |
| 同次付款同时约定 60% 和 50% | 比例待确认，两处条款各有逐字原文和实际位置。 |
| 确认订单后付 60%，验收后付 40% | 正常分期，保留不同节点。 |
| 补充协议明确修改原付款比例 | 引用两份文件，说明变更依据和适用比例。 |

这三例使用真实 MCP 进程导入和分页读取 DOCX，按预设答案演练保存和回读。评估检查案件、文件、版本、片段、原句和行内定位符。真实模型是否选对结论须另行实测。桌面检查从已解析的虚构订单构造保存过的会话，使用本机 Harness 和 Chromium 验证点击、键盘、Word 高亮与返回焦点。

1267×691 和 1152×660 两档窗口分别通过第 7、8 段核对。鼠标点击或键盘激活后，文件名、原句直接可见，右侧 Word 高亮文字分别为“付款比例：60%。”“付款比例：50%。”。在已发材料的对话中，采购方或供货方选择默认全面审查，从展开选项到开始由 4 次点击降为 3 次，不用填写立场；点击数不含上传材料。普通聊天输入框始终另计。

[界面验收记录](checks/contract-evidence/report.json) · [第 8 段回看截图](checks/contract-evidence/source-p8.png) · [审查选项截图](checks/contract-evidence/options.png)

## 真实模型与安装交付

本次三例共用 5 元预算。开发版 Electron 可用、网络能连接 DeepSeek 且已有应用模型配置时，可用下面的入口接续。需要指定试用版配置时，`QX_DESKTOP_DATA` 指向已有的 desktop-data 目录。脚本使用应用凭据接口。

```powershell
$run = 'contract-evidence-' + (Get-Date -Format 'yyyyMMdd-HHmmss')
& $env:QX_TEST_ELECTRON scripts/evaluate_practice_e2e.cjs $run contract-payment-conflict contract-payment-installments contract-payment-amendment
```

三例共用主工作树 `harness/.local/contract-payment-evaluation/budget.json`，重试沿用同一本账。报告写入 `harness/docs/checks/practice-gaps/e2e/<run>`。按例查看实际回复、工具回执、功能断言与扣费估算，再评审理由是否与条款一致。

本轮 Work 环境在连接 `api.deepseek.com:443` 时返回 `EACCES`，付费请求为零。安装种子和旧默认升级逻辑已做离线检查。现有 0.2.19 正式安装包早于本次改动，当前机器未备齐重建所需的固定基线，本轮正式安装交付仍待验收。
