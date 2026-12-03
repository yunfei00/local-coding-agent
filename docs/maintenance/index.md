# 工程维护入口

## 架构与目录

| 目录 | 职责 |
| --- | --- |
| `desktop/src/` | React 项目、会话、Composer、Settings 和诊断 |
| `desktop/electron/` | `main.ts` 启动 Electron 和 Python 数据服务。`preload.ts` 暴露 IPC；`openCodeRuntime.ts` 管理内置 OpenCode；`localModelGateway.ts` 限制模型转发。 |
| `desktop/electron/skillLibrary.ts`、`skillPolicy.ts` | Skills 管理、发现与使用约束 |
| `desktop/electron/openCodeMcpConfig.ts`、`mcpTools.ts`、`agent/mcp/` | 原生 MCP 配置、工具发现、权限与兼容客户端 |
| `desktop/electron/openCodePermissions.ts`、`agent/permissions/` | 正式执行权限及 Python 数据服务的审批与兼容策略 |
| `agent/launcher.py`、`agent/server/main.py` | 运行 Python 数据服务，响应本地带认证的 WebSocket；正式入口使用 `--data-service` |
| `agent/persistence/`、`agent/server/projects.py` | SQLite、升级备份、项目和会话 |
| `agent/core/`、`agent/tools/` | 独立验收、任务持久化以及旧独立执行模式共用的基础设施 |
| `manual-fixtures/`、`tests/`、`scripts/validation/` | 测试工程、Python 用例、桌面及打包验证 |
| `scripts/dev/`、`scripts/build/`、`.github/workflows/` | 开发入口、构建编排、双平台 CI 和发布 |
| `docs/`、`acceptance/`、`reports/` | 设计、发布说明、历史验收与证据 |

Settings 将连接和模型配置保存在 SQLite 中，桌面通过系统保护存储处理凭据。OpenCode 仅在获准的上下文中使用这些配置。桌面聊天继续使用同一 Composer，Python 旧独立执行入口仍用于兼容验证。

## 开发、使用与排障

- 从源码运行的前置需要 Python 3.12、uv、Node.js 22 和 Git。命令见 [README](../../README.md)。
- 安装后从 Settings 配置模型，打开或创建工程后使用 Composer。Skills、MCP 和权限的历史功能范围见 [v2.1 记录](../validation/v2.1.0-acceptance-report.md)。
- 应用安装、升级与故障诊断见 [Windows 指南](windows.md)。

## 测试及发布

本地先运行 `npm run agent:check`、`npm run validate`、`uv run python scripts/validation/check_text_encoding.py`。Windows 再运行桌面产品、OpenCode 环回、原生 Skills 与 MCP 专项。原生专项使用 `node scripts/validation/opencode/p1-skills-discovery.cjs` 和 `node scripts/validation/opencode/p2-mcp-native.cjs`。

Windows 打包通过 `scripts/build/package-windows.ps1`。候选 CI 绑定 Git SHA，产物包含两种 x64 EXE 和校验文件。使用候选验收结果确认后才进入合并和正式发布。[v2.1.1 当前验收](../validation/v2.1.1-acceptance-report.md)

## 路线图

本阶段集中于可重复安装、启动诊断、升级数据保护与工程整理。后续范围为公司 Windows 网络环境复验、真实模型及原生工具矩阵、继续将旧独立 Python 运行时和数据服务解耦。当前保留与删除依据见 [工程清理报告](v2.1.1-cleanup-report.md)。

## v2.3.0 图片聊天

[开发记录](../development/v2.3.0-vision-input.md) · [验收入口](../validation/v2.3.0-acceptance-report.md) · [使用说明](../releases/v2.3.0.md)

## v2.4.0 调度、图片与网络

运行 `node scripts/validation/scheduler-desktop.cjs --v240`、`node scripts/validation/opencode/vision-input.cjs --mock --processing` 和 `node scripts/validation/network-proxy.cjs` 验证 Windows 专项。打包验收可传入 `--exe=程序路径`。真实模型专项仅使用指定的 gemma4:31b，测试数据库独立于日常应用数据。

[开发与架构](../development/v2.4.0-architecture.md) · [验收](../validation/v2.4.0-acceptance-report.md) · [使用与故障排查](../releases/v2.4.0.md)
