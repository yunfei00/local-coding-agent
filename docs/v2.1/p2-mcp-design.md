# P2 MCP 原生架构与设计

固定运行时：OpenCode v2.2.6（commit `dc2ffcf8bf26f9e669b6aa22b95f50e12be15e06`）。
Python 只负责配置存储与历史数据，MCP 的工具发现与调用全部由 OpenCode 原生能力执行。

## 1. 与固定版本真实源码的对照结论

以下结论来自上述 commit 的源码，不是推测：

| 事实 | 源码位置 |
| --- | --- |
| 配置结构为 `mcp: { timeout?, servers: { <name>: LocalConfig \| RemoteConfig } }` | `packages/schema/src/config/mcp.ts` |
| 本地服务字段：`type/command[]/cwd/environment/disabled/codemode/timeout/protocol/pool` | `packages/schema/src/mcp.ts` |
| 远程服务字段：`type/url/headers/oauth/disabled/codemode/timeout/protocol/pool` | `packages/schema/src/mcp.ts` |
| 状态枚举：`connected / pending / disabled / failed / needs_auth` | `packages/schema/src/mcp.ts` |
| 工具权限 action = `namespace(server) + "_" + normalize(tool)` | `packages/core/src/tool/mcp.ts` |
| `namespace(x) = x.replace(/[^a-zA-Z0-9_-]/g, "_")`，工具名同样规范化 | `packages/core/src/tool/runtime.ts` |
| 每次 MCP 工具执行前断言 `permission.assert({ action: <上述名称>, resources: ["*"] })` | `packages/core/src/tool/mcp.ts` |
| HTTP 只暴露 `GET /api/mcp`、`GET /api/mcp/resource`，以及 `experimental` 的 add/remove/connect/disconnect | `packages/protocol/src/groups/mcp.ts` |
| 没有公开的“工具清单”HTTP 接口 | 同上，全部 handler 已核对 |
| `codemode` 默认 true，可显式关闭 | `packages/schema/src/mcp.ts` |

### 1.1 必须记录的实际行为差异

在本机用固定二进制实测：把服务写进 `OPENCODE_CONFIG_CONTENT`、项目 `opencode.json`、或隔离的全局配置目录，
`GET /api/mcp` 均返回空数组；而 `PUT /api/experimental/mcp/<name>` 后立即返回 `connected`。

因此 P2 的注册链路**不依赖**配置文件注入，改为：运行时启动后，通过已认证的回环 API 逐个注册受管服务。
这一改动同时带来三个收益：

1. 凭据不再需要写进 `OPENCODE_CONFIG_CONTENT` 或临时配置文件；
2. 注册集合与任务使用的工程严格绑定，注册前后可逐项核对；
3. 服务来源只有一处（本应用的受管配置），不会出现“配置文件里意外出现的服务”。

旧实现中的 `buildNativeMcpConfig` 仍保留并被单元测试覆盖，用于表达“受管行 → 原生配置”的映射规则，
但正式任务使用同一映射结果走 `PUT` 注册。

## 2. 模块划分

```
agent/mcp/settings.py        MCP 配置存储（SQLite），含 scope/project_id/cwd 校验
agent/persistence/store.py   mcp_servers 表，schema v8 迁移
desktop/electron/openCodeMcpConfig.ts   受管行 → 原生配置、作用范围过滤、凭据解析
desktop/electron/mcpTools.ts            原生工具命名、只读握手工具发现、参数脱敏
desktop/electron/openCodeSupervisor.ts  路由白名单与注册载荷校验
desktop/electron/openCodeRuntime.ts     注册/移除/状态/资源/Skills 清单
desktop/electron/main.ts                任务内编排、逐工具授权、审批展示
desktop/src/components/MCPSettingsSection.tsx  中文管理界面
```

## 3. 任务执行链路

1. 读取 `mcp.list`，用 `serversForProject` 过滤出“全局 + 当前工程”的服务；
2. `buildNativeMcpConfig` 把受管行转换为原生配置（禁用或未授权的不进入集合）；
3. `discoverMcpTools` 对同一集合做**只读** MCP 握手（`initialize` + `tools/list`），得到工具目录；
4. 启动原生运行时，`registerMcpServers` 逐项 `PUT` 注册；
5. `GET /api/mcp` 核对：出现未登记服务立即中止任务；
6. 只把“原生状态为 connected”的服务的工具 action 写入会话权限规则；
7. 模型调用工具时，OpenCode 断言 action；主进程再次校验 action 是否在本轮目录中，未登记直接拒绝；
8. 任务结束按既有策略停止运行时，子进程随进程树清理。

## 4. 工具发现为什么这样设计

固定版本没有公开工具清单接口。可选方案与取舍：

| 方案 | 结论 |
| --- | --- |
| 依赖配置文件注入后再读清单 | 实测不生效，且无法证明清单与注册一致 |
| 解析运行时内部状态 / 逆向 | 不可维护，版本升级即失效 |
| 受管工具目录 + 原生权限事件 | **采用** |

采用的方案满足任务要求中的“基于原生权限事件、明确工具登记和受控工具清单”：

- 工具身份：action 名称由固定版本公开的规范化规则计算，单元测试钉住；
- 服务归属：目录项携带 `serverId`，且注册集合与目录集合来自同一份受管行；
- 调用一致性：真正的拦截发生在 OpenCode 内部，未登记的 action 命中 `* deny`，无法执行；
  主进程的二次校验只用于提前拒绝并给出可读提示。

若目录读取失败（服务未启动、超时、协议错误），该服务**不会**获得任何 action，任务继续但工具不可用，
界面显示具体错误。这保证“发现失败”不会退化为“全部放开”。

## 5. Code Mode 与其它 MCP 能力

- 所有受管服务强制 `codemode: false`，因此其工具不会进入 Code Mode 的脚本沙箱，
  也就不存在“脚本内调用绕过逐次审批”的路径；`pool: false` 避免跨目录共享连接。
- `GET /api/mcp/resource` 只读取资源目录，不执行任何操作；产品未把资源内容注入会话。
- 资源模板、Prompt 在当前版本没有独立的执行入口暴露给本产品，因此未纳入授权面；
  如后续版本开放，需按工具同样方式登记后再授权。

## 6. 作用范围

- `scope=global`：任意工程任务都可启动；
- `scope=project` + `project_id`：只在对应工程任务中启动；
- 服务名在全局唯一（数据库 `UNIQUE(name)`），因此不会出现两个同名服务映射到同一工具命名空间；
- 服务 ID 规范化后若冲突，目录构建直接报错，任务不启动。

## 7. 生命周期

运行时按工程目录哈希隔离数据目录，任务结束后停止（保守策略，沿用 P0 结论）。
注册的服务集合随运行时实例存在，切换工程即换运行时，因此不存在跨工程连接复用。
`assertMcpSettingsIdle` 阻止任务进行中修改 MCP 配置，避免注册集合与权限规则错位。
