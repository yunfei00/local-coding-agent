# P3 联合测试方案与实际执行情况

## 1. 分层

| 层 | 内容 | 是否已自动执行 |
| --- | --- | --- |
| 单元 | Skills 管理/策略/ZIP 安全、MCP 配置映射/作用范围/命名/权限 | 是（`npm run test`，见报告） |
| 原生集成 | 真实 OpenCode v2.2.6 + 真实 MCP 服务（stdio / HTTP）+ 真实权限服务 | 是（`scripts/validation/opencode/p2-mcp-native.cjs`） |
| 原生 Skills | 真实运行时的技能发现清单 | 是（`p1-skills-discovery.cjs`） |
| 联合场景（无模型） | 拒绝路径、只读路径、工程隔离、服务移除 | 是（同上脚本内用例） |
| 联合场景（真实模型） | 模型自主调用 Skill / MCP、复杂任务、崩溃恢复 | **未执行**（无本地模型环境） |

## 2. 原生集成用例（已通过，15 项）

脚本：`scripts/validation/opencode/p2-mcp-native.cjs`（Windows Runner 执行，CI 已接入）

| ID | 用例 | 证据 |
| --- | --- | --- |
| P2-NATIVE-00 | 运行时可达且版本为 2.2.6 | `/api/info` |
| P2-NATIVE-01 | 受管注册被接受 | `PUT` 返回 204 |
| P2-NATIVE-02 | 测试服务原生连接 | `/api/mcp` 状态 `connected` |
| P2-NATIVE-03 | 运行时自身完成工具发现 | 服务端 `tools/list` 调用日志 |
| P2-NATIVE-04 | 资源目录可读 | `/api/mcp/resource` |
| P2-NATIVE-05 | 会话接受精确 action 规则 | 会话返回的 permissions |
| P2-NATIVE-06 | 已授权 action 进入审批 | 权限服务返回 `ask` |
| P2-NATIVE-07 | 未授权工具被原生拒绝 | 权限服务返回 `deny` |
| P2-NATIVE-08 | 未登记服务 action 被拒绝 | 权限服务返回 `deny` |
| P2-NATIVE-09 | 只读模式拒绝 MCP 工具 | PATCH 后权限服务返回 `deny` |
| P2-NATIVE-11 | 回环 HTTP 服务注册被接受 | `PUT` 返回 204 |
| P2-NATIVE-12 | HTTP 服务原生连接 | `/api/mcp` 状态 `connected` |
| P2-NATIVE-13 | HTTP 工具授权闭环 | `ask` / `deny` |
| P2-NATIVE-14 | 运行时发现 HTTP 工具 | 服务端日志 |
| P2-NATIVE-10 | 移除服务后清空清单 | `/api/mcp` 不再列出 |

> 关键点：`ask` / `deny` 由 OpenCode 权限服务给出，不是本应用自测。
> 因此“action 名称与运行时一致”这一最容易出错的地方得到了真实证明。

## 3. Skills + MCP 联合场景

| 场景 | 设计 | 当前状态 |
| --- | --- | --- |
| 一：读文件 → Skill → MCP 计算 | 测试工程 + 已启用 Skill + 已授权 `add` | 链路已具备，**真实模型执行未跑** |
| 二：按 Skill 改工程 → MCP 独立检查 | 测试工程 + `write_fixture` + 读回校验 | 同上 |
| 三：拒绝授权后文件未改 | 拒绝路径已由 P2-NATIVE-07/08 证明；文件未改需模型参与 | 部分自动（拒绝路径），**完整用例未跑** |
| 四：禁用后能力不可用 | 禁用服务不进入注册集合（单元测试覆盖） | 单元通过，**模型层未跑** |
| 五：工程 A/B 不串用 | `serversForProject` 单元测试 + 运行时按工程隔离 | 单元通过，**双工程真实任务未跑** |
| 六：长任务取消 | 运行时停止与子进程树清理 | 由既有产品回归覆盖，**MCP 长任务未跑** |
| 七：重启后恢复会话 | 历史会话与工程范围复核 | 既有回归覆盖，**MCP 场景未跑** |
| 八：服务崩溃后恢复 | `failed` 状态上报 | 状态映射已实现，**未跑** |

未执行项一律在报告中标记 NOT_RUN，不写成通过。

## 4. 产品回归

沿用既有 CI 步骤（Python 单测、Electron 测试、前端构建、桌面冒烟、OpenCode 产品 Mock 循环），
本次未删除或放宽任何既有测试。新增内容：

- `desktop/electron/mcpTools.test.ts`（11 项，含真实 stdio 工具发现）
- `desktop/electron/openCodeMcpRegistration.test.ts`（4 项，注册载荷校验）

## 5. 公司真实模型验收

见 `docs/v2.1/company-windows-acceptance.md`。
脚本：`scripts/validation/opencode/p3-real-model.cjs`，`--skip-model` 已在本地验证环境自检通过。
