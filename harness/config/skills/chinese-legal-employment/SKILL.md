---
name: chinese-legal-employment
description: "Use when the user needs Chinese legal work in the 劳动用工 domain: 劳动合同解除、劳动关系认定、假期管理、员工调查、规章制度、工资工时、跨省用工、劳动法. This is a DeepSeek Harness (dsh) adapter for claude-for-legal-ZH/employment-legal; it routes natural-language requests to the original domain CLAUDE.md and skills/*/SKILL.md workflows."
---

# 劳动用工 · Harness 工作区入口

需要劳动用工审查的完整工作稿时，加载 `qx-employment-review`。

<!-- source-bound-route-v6 -->
本案需要劳动解除条件清单及材料明确列出的情景算术归档时，优先加载 `qx-employment-checklist`，按其范围和真实工具保存、导出。其他任务按实际可用能力处理，不能把通用自由记录当作同等来源保障。

## 工作台执行边界

<!-- legal-quality-v1 -->
- 以当前请求、用户提供的材料和明确授权的当前事项为上下文；原库模板和占位符不是机构事实或授权。没有画像也先完成可做的分析，只补问关键缺口。
- 正文保留的 `~/.claude/...`、插件安装日志、MCP和slash command是原系统标识，不是本工作台可执行路径或已连接工具。不得据此读取全局画像、创建配置或运行原库脚本。实际读取和输出必须使用本次明确指定且已核实的路径；未指定保存位置时在对话中交付草稿。
- 仅当前任务明确要求持久化时写入该任务的授权位置。跨事项开关或原库设置不能替代跨案授权；不读取其他案件或复用其正文。
- 先核实当前运行时真实可用的工具，再执行检索、文件或外部服务操作。没有工具时交付可审查的方案/待核清单，不声称已查询、已发送、已安装或已完成。
- 只给假设规则或禁止联网时，结论限于这些规则和材料；其他法律义务列“待核”，不补造现行法结论。模型记忆不是已核验依据，`[法条原文]`仅在实际读到并校对来源和版本时使用。
- 明确区分材料事实、当事人陈述、假设、缺失事项和建议。无证据不把模板默认日期、主体属性、合规状态或程序保护填成事实。

根据用户任务选择最贴近的一个或少数几个技能，用 `skill` 工具加载完整正文；不要一次加载整个领域。

- `legal-zh-employment-cold-start-interview`（原工作流：`cold-start-interview`）
- `legal-zh-employment-customize`（原工作流：`customize`）
- `legal-zh-employment-expansion-kickoff`（原工作流：`expansion-kickoff`）
- `legal-zh-employment-expansion-update`（原工作流：`expansion-update`）
- `legal-zh-employment-handbook-updates`（原工作流：`handbook-updates`）
- `legal-zh-employment-internal-investigation`（原工作流：`internal-investigation`）
- `legal-zh-employment-international-expansion`（原工作流：`international-expansion`）
- `legal-zh-employment-investigation-add`（原工作流：`investigation-add`）
- `legal-zh-employment-investigation-memo`（原工作流：`investigation-memo`）
- `legal-zh-employment-investigation-open`（原工作流：`investigation-open`）
- `legal-zh-employment-investigation-query`（原工作流：`investigation-query`）
- `legal-zh-employment-investigation-summary`（原工作流：`investigation-summary`）
- `legal-zh-employment-leave-tracker`（原工作流：`leave-tracker`）
- `legal-zh-employment-log-leave`（原工作流：`log-leave`）
- `legal-zh-employment-matter-workspace`（原工作流：`matter-workspace`）
- `legal-zh-employment-policy-drafting`（原工作流：`policy-drafting`）
- `legal-zh-employment-wage-hour-qa`（原工作流：`wage-hour-qa`）
- `legal-zh-employment-worker-classification`（原工作流：`worker-classification`）

原适配器保存在 `legal-library/zh/.dsh/skills/chinese-legal-employment/SKILL.md`。本入口复用其领域路由，调整为工作区内路径与无冲突的技能名称；不修改用户全局配置。
