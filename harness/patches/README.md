# 庭序的 Harness 补丁

开发版锁定 `@deepseek-ai/dsh@0.3.0-rc.2`。执行 `pnpm install --frozen-lockfile` 后，用 `node scripts/harness-clients.cjs` 可重复核验。若使用 `--ignore-scripts`，须显式运行该脚本。

四项 `pnpm patchedDependencies` 保留会话控制、工作区文件、Office 预览中的案件访问检查，以及按当前执行作用域提供法条短码的接口。具体改动见本目录四个补丁。

新版 Web UI 将每个组件压缩成一行。[harness-clients.cjs](../scripts/harness-clients.cjs) 逐项匹配并检查整个文件的输入和输出摘要。调整涉及工作区业务入口、欢迎文案、会话标题、客户回复与律师参考、附件预览和限制、技能及工具的中文标签。脚本保留原组件、调用 ID 和许可证。摘要见 [runtime-manifest.json](../packaging/runtime-manifest.json)。上游变动时先核对调用和访问控制，再更新摘要。

Windows 暂存和 macOS 构建复用同一变换。旧版整文件覆盖已移除。MCP 按需注册仍由庭序插件处理，遥测维持关闭。参见[升级验证记录](../docs/2026-12-15-0.2.29发布.md)。
