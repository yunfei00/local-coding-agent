# v2.1 开发记录（历史）

开发分支为 `feature/opencode-mcp`。早期报告对应 `db05c444d58d0c667336b4f0984fed07896aff61`。[PR #43](https://github.com/yunfei00/local-coding-agent/pull/43) · [阶段 CI](https://github.com/yunfei00/local-coding-agent/actions/runs/46664586661)

- P1 接入 Skills 发现、管理与受权限约束的使用。
- P2 通过 OpenCode 原生 API 注册 stdio 与 HTTP MCP。MCP 配置新增工作目录和全局/项目作用域。工具事件归一化后供审批与诊断使用。
- P3 增加原生 MCP 15 项集成断言及真实模型专项的 `--skip-model` 模式。是否调用模型以实际运行报告为准。
- A02 增加原生会话终态、bridge 错误、持久恢复结果和工具失败的一致性检查。相关回归位于 `desktop/electron/openCodeRecovery.test.ts`。
- 产品版本更新为 2.1.0。Electron、Python、清单及锁文件保持一致，OpenCode 锁定版本继续为 v2.2.6。

早期记录包括桌面 217 项、Python 786 项（2 跳过）及编译检查通过。该阶段尚未完成 Windows 升级和真实 GUI 全矩阵。后续模型、包和 CI 的结果收录于 [v2.1.0 正式验收](../validation/v2.1.0-acceptance-report.md)。本页保留开发范围，具体发布状态以 [PR #43](https://github.com/yunfei00/local-coding-agent/pull/43) 与 [原始发布](https://github.com/yunfei00/local-coding-agent/releases/tag/v2.1.0) 为准。
