# P5 OpenCode 迁移验收清单（历史）

此表恢复迁移阶段仍可辨识的条目和原状态。它描述 RC1 及之前的证据。后续 v2.0 正式版本的结果和限制见 [正式验收记录](acceptance-results.md)。

| # | 条目 | 阶段状态 | 依据 |
| ---: | --- | --- | --- |
| 1 | P0 架构审计 | PASS | [P0 审计](p0-audit.md) |
| 2 | P0 可行性 | PASS | [P0 证据](p0-results.md) |
| 3 | P0 预算验证 | PASS | 见 P0 Token 记录 |
| 4 | 真实 MCP 权限与取消 | BLOCKED | 此阶段只有环回及部分模拟证据 |
| 5 | 权限边界 | PARTIAL | 鉴权、默认拒绝、取消和清理通过；完整矩阵未完成 |
| 6 | OpenCode 运行时 | PARTIAL | `openCodeRuntime.ts` 有 E2E 记录 |
| 7 | 会话创建、发送、取消、删除 | PARTIAL | 会话 E2E |
| 8 | SSE 映射 | PARTIAL | `engineEventBridge`、`openCodeEvents` |
| 9 | Settings / Provider 配置映射 | PARTIAL | `openCodeConfig.ts` |
| 10 | Ollama 与 OpenAI Compatible 适配 | PARTIAL | 部分端点与模型 E2E |
| 11 | 凭据存储 | PARTIAL | Windows 受保护存储 |
| 12 | 轮次模型选择 | PARTIAL | turn-start UI 与请求 |
| 13 | Token 计量 | PASS | OpenCode usage 映射到 `turn.metrics`，存在 Qwen 证据 |
| 14 | 正式桌面链路 | PASS | RC1 默认开启 OpenCode 入口 |
| 15 | 隔离旧 Agent | PASS | 默认正式链路拒绝旧任务执行入口 |
| 16 | 审批、差异、文件事件 | PARTIAL | `permission.asked`、`session.diff`、`file.edited` |
| 17 | 历史与恢复 | PARTIAL | 会话历史、`record_external` |
| 18 | 异常及取消 | PARTIAL | session.error、会话恢复和中断分项证据 |
| 19 | 旧核心清理 | PARTIAL | 旧 Python 仍用于独立模式、历史与迁移 |
| 20 | 正式执行入口 | PASS | Windows 桌面默认使用 OpenCode |
| 21 | 产品版本 | PASS | 包清单与锁文件为 2.0.0 |
| 22 | OpenCode 版本与校验 | PASS | v2.2.6、SHA256、`prepare-opencode.ps1` |
| 23 | Windows Setup | PASS | NSIS x64 候选产物 |
| 24 | Windows Portable | PASS | x64 候选产物 |
| 25 | 运行时许可证 | PARTIAL | 上游 LICENSE 随暂存运行时 |
| 26 | 安装包构建 | PASS | Setup、Portable 与内置运行时 |
| 27 | 安装验收 | PARTIAL | 以此阶段 CI 记录为准 |
| 28 | CI | PARTIAL | 2.0.0 版本回归，阶段记录未覆盖全部发布门禁 |
| 29 | PR | PASS | 当时 [PR #40](https://github.com/yunfei00/local-coding-agent/pull/40) 已完成草稿审查准备 |
| 30 | 发布边界 | PASS | 当时提供候选版本，正式发布另记 |

当时记录 Python 766 项（2 项跳过），TypeScript、OpenCode 专项桌面单测与编译通过。真实 Qwen 工程证据包含普通对话、读取、写入、Shell、默认拒绝及取消。完整范围以后续正式验收报告为准。
