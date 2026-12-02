# 仓库开发约定

- 桌面正式聊天与执行走 OpenCode。Python 后端承担数据服务、独立验证与历史兼容。
- 使用 `uv sync --locked` 和 `npm --prefix desktop ci` 安装锁定依赖。默认回归用环回模拟模型。
- 数据库及安装验证使用独立副本或临时 Runner。保留真实 AppData、SQLite、模型配置、凭据和 Git Worktree。
- 版本调整同步 Electron、根 npm、Python 与锁文件。应用版本、IPC 协议版本和 OpenCode 锁定版本独立管理。
- Windows 安装包以相同提交的双平台 CI、候选验收和校验和为证据。确认前保留在候选分支。

工程入口和验证命令见 [维护文档](docs/maintenance/index.md)。
