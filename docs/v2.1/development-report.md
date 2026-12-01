# v2.1 开发报告

> 本文件在开发过程中持续更新，用于上下文中断后直接续接。

## 1. 分支与提交

- 分支：`feature/opencode-mcp`
- 基线：`0085b639409cdfa0276db48b5b9adccf4b95db91`（P2 既有修复，CI 已全绿）
- 本次最终提交：`e63e068cd4f67b8e843994d5812d45fd8669b912`
- 本次新增提交：
  - `c03f1b6` 通过认证 API 注册原生 MCP 服务并闭合工具权限链路
  - `b6466fe` 连接测试传入当前工程
  - `e63e068` 迁移测试改用 SCHEMA_VERSION 断言
- Draft PR：https://github.com/yunfei00/local-coding-agent/pull/43

## 2. 本次实际完成的工作

### 2.1 修正 P2 注册链路的真实缺陷

固定版本 v2.2.6 实测结果：把 MCP 服务写入 `OPENCODE_CONFIG_CONTENT`、项目 `opencode.json`、
隔离全局配置目录，`GET /api/mcp` 均返回空数组；只有 `PUT /api/experimental/mcp/<name>`
能让服务上线。原实现只做配置注入，因此 MCP 服务实际上从未真正启动。

处理：改为运行时启动后通过已认证回环 API 逐个注册受管服务，并保留配置映射函数供单测钉住规则。

### 2.2 补齐工具发现闭环（P2.4）

- 新增 `desktop/electron/mcpTools.ts`：
  - 按固定版本规则计算 action：`normalize(server) + "_" + normalize(tool)`；
  - 只读 MCP 握手（stdio / Streamable HTTP）读取工具目录；
  - 命名空间冲突检测、服务级错误隔离、参数脱敏。
- 任务链路：目录与注册集合同源；只把“原生状态 connected”的服务的 action 写入会话规则；
  审批事件到达时再校验一次，未登记 action 直接拒绝。

### 2.3 权限真正生效（P2.5）

原实现 `openCodeRuntime.createSession/updatePermissions` 支持 `mcpActions`，但 `main.ts` 从未传入，
导致 MCP 工具始终被 `* deny` 拒绝、功能不可用。现已接入，并用真实运行时验证
`ask` / `deny` 判定（见 P2-NATIVE-06..09）。

### 2.4 作用范围（P2.7）

`mcp_servers` 表新增 `cwd`、`scope`、`project_id`，schema v8 迁移；旧行默认 `global`，
旧信任记录不会被自动提升为进程启动授权。服务名仍全局唯一，避免同名服务映射到同一工具命名空间。

### 2.5 管理界面（P2.6）

`MCPSettingsSection` 中文化，新增工作目录、作用范围、真实状态推导、连接测试、工具清单展示；
保存成功不再被描述为连接成功。

### 2.6 测试与脚本

- `desktop/electron/mcpTools.test.ts`（11 项，含真实 stdio 工具发现）
- `desktop/electron/openCodeMcpRegistration.test.ts`（4 项，注册载荷校验）
- `tests/test_mcp_settings.py` 新增 5 项作用范围/工作目录用例
- `scripts/validation/opencode/mcp-fixture-server.cjs`（echo/add/write_fixture/slow/failing + 调用日志）
- `scripts/validation/opencode/mcp-http-fixture-server.cjs`（回环 Streamable HTTP）
- `scripts/validation/opencode/p2-mcp-native.cjs`（真实运行时 15 项）
- `scripts/validation/opencode/p3-real-model.cjs`（公司真实模型验收，`--skip-model` 已自检）

### 2.7 CI

新增 Windows 步骤「Native MCP stdio and Streamable HTTP integration」并归档报告；
未放宽任何既有步骤。

## 3. 本地执行结果

| 项目 | 结果 |
| --- | --- |
| `desktop` 类型检查（frontend + electron） | 通过 |
| `npm --prefix desktop run test` | 198 → 213 项通过（新增 15 项） |
| `p2-mcp-native.cjs`（真实 OpenCode 2.2.6） | 15/15 PASS |
| `p3-real-model.cjs --skip-model` | 环境与 MCP 自检 PASS，模型项 NOT_RUN |
| Python 单测 | CI 通过（Ubuntu + Windows） |
| Windows CI | 全绿（含 Native MCP stdio and Streamable HTTP integration） |
| Ubuntu CI | 全绿 |

## 4. 未验证项（保持 NOT_RUN）

- 真实本地模型自主调用 Skill / MCP（无本地模型环境）
- 真实本地模型复杂联合任务、长任务稳定性
- 公司局域网 Ollama 兼容性
- 双工程真实任务隔离（仅单测覆盖）
- MCP 服务崩溃后恢复、软件重启后 MCP 场景恢复

## 5. 遗留问题

1. **配置导入导出界面未实现**：当前只支持逐条配置；导出不含凭据的 JSON 能力未提供界面。
2. **MCP OAuth 未实现**：`oauth` 固定为 `false`，界面不展示登录状态。
3. **工具目录依赖本进程握手**：若服务只允许单连接，目录握手可能与其长连接冲突，
   此时该服务显示“工具清单读取失败”，不会获得任何权限。
4. **远程工具取消**：取消只保证本地等待结束，不承诺远端撤销。
5. **运行时不跨任务复用**：沿用 P0 保守策略，多轮对话每轮重启运行时，启动开销仍在。

## 6. 下一步

1. 在公司 Windows 环境执行 `docs/v2.1/company-windows-acceptance.md`；
2. 依据真实模型结果补测 P3 联合场景；
3. 通过后再讨论合并 main 与发布 v2.1.0（本阶段不合并、不打 Tag）。

## 7. 提交记录

- 见 `git log --oneline origin/main..HEAD`。
