# v2.5.0 网站自动化验收夹具

`site.cjs` 启动端口随机的环回站点。凭据、会话和待分析文字标记在每次启动时生成。受保护下载具有独立的 SHA256，且可切换到尚未完成的下载以测试取消。

在 Windows 构建桌面后，从仓库根目录运行：

```powershell
npm run desktop:build
node scripts/validation/v250-website.cjs --workflow
```

此模式使用真实 Electron、表单、SQLite、下载和文件。环回模拟模型按步骤返回故障及成功响应，用于验证恢复、重复执行防护和预算。结果写入 `validation-reports/v250-website-*/report.json`。

`--exe=<路径>` 可指定已安装的桌面 EXE 或候选 Portable。`--live` 使用本机已有 `gemma4:31b` 配置的隔离副本和 `http://127.0.0.1:11435`，最多两次本地推理请求。`--skill-live` 验证对话生成 Skill 草稿，使用相同模型和独立的两次请求预算。

`--live --live-fallback` 在真实模型前增加一个受控的环回故障，单独记录模拟请求和真实请求。`--skill-mock` 用于持续集成中的确定性草稿回归。

组合 `--live --live-fallback --tray --exe=<候选 EXE 路径>` 可额外核验托盘到期执行。应用主窗口关闭后，驱动仅以只读方式检查隔离数据库中的定时运行证据。
