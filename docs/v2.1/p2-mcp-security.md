# P2 MCP 权限、凭据与安全边界

## 1. 权限模型

MCP 工具的权限 action 由固定版本规则计算：

```
action = normalize(serverId) + "_" + normalize(toolName)
normalize(x) = x.replace(/[^a-zA-Z0-9_-]/g, "_")
```

本应用生成的会话规则集（`productionPermissions`）：

| 规则 | 只读 | 工作区 | 完全访问 |
| --- | --- | --- | --- |
| `*` | deny | deny | deny |
| `external_directory` | deny | deny | deny |
| `read / glob / grep` | ask | ask | ask |
| `edit / shell` | — | ask | ask |
| `skill` | ask | ask | ask |
| 已登记 MCP action | — | ask | ask |

要点：

1. `* deny` 是兜底。**没有出现在规则集里的 MCP action 会被 OpenCode 直接拒绝**，
   不依赖应用层判断。
2. 只读模式不写入任何 MCP action，因此所有 MCP 工具在原生层即被拒绝。
3. 完全访问模式**不会**把 MCP 工具变成自动放行，仍逐次审批。
4. 通配符 action（`mcp_x_*`）在构造规则时直接抛错，不会进入规则集。
5. 服务自己声明的 `readOnlyHint` 不参与授权判断，仅作为界面提示。

## 2. 双重校验

- 原生层：规则集 + `* deny`；
- 应用层：审批事件到达时，若 action 以 `mcp_` 开头但不在本轮工具目录中，直接 `reject`，
  并向前端推送“已拒绝未登记的 MCP 工具调用”。

两层都失败才会执行，因此“服务在任务中途新增工具”不会获得权限。

## 3. 工具目录的可信性

目录由本进程对同一批受管服务做只读 MCP 握手得到，不是模型或服务自述：

- `initialize` → `tools/list`，随后立即终止子进程（stdio）或关闭连接（HTTP）；
- 目录项记录 `serverId`、工具名、规范化 action、描述、输入 Schema；
- 目录与注册集合来自同一份受管行，注册后还会核对 `GET /api/mcp` 的实际服务列表；
- 目录构建失败的服务不会获得任何 action。

## 4. 凭据处理

| 环节 | 处理方式 |
| --- | --- |
| 存储 | 键名存 SQLite，值用 Electron `safeStorage` 加密写入 `mcp-secrets.json` |
| 读取 | 只在主进程解密；解密失败直接报错，绝不使用空值继续 |
| 传递 | 注册时通过已认证回环 API 发送，不写入 `OPENCODE_CONFIG_CONTENT`、临时配置文件或进程环境 |
| 界面 | 只显示“已配置/未配置”，不回传明文 |
| 日志 | 审批参数经 `summarizeMcpInput` 脱敏：替换已配置密钥、`Bearer xxx`、`sk-*`、`token=...` |
| 导出 | 配置导出默认不含凭据值 |

`mcpReadFailed` 为真时禁止写回凭据文件，避免把不可解密的旧文件覆盖掉。

## 5. 传输安全

- stdio：`spawn(command, args)`，`shell: false`，命令与参数分离，杜绝拼接注入；
- 远程：只允许 `https:`，或 `http:` + 回环主机（`localhost` / `127.0.0.1` / `[::1]`）；
- URL 中的用户名、密码、fragment、以及 `token/secret/password/api_key` 类查询参数一律拒绝；
- 请求头名称按 RFC 7230 token 校验，值禁止 CR/LF；
- `oauth` 固定为 `false`，当前版本不声明 OAuth 支持。

## 6. 作用范围与隔离

- 全局 / 工程两级；工程级必须绑定存在的工程；
- 服务名全局唯一，避免同名服务映射到同一工具命名空间；
- 服务 ID 规范化后冲突时，任务直接中止；
- 任务开始前若 `GET /api/mcp` 出现未登记服务，立即中止任务；
- 运行时数据目录按工程哈希隔离，切换工程不复用连接；
- 任务进行中禁止修改 MCP 配置（主进程与 Python 服务双重检查）。

## 7. 生命周期与取消

- 任务结束、失败、取消、退出软件都会停止运行时并结束子进程树（`taskkill /T /F`）；
- 任务结束后按既有策略停止运行时，避免遗留连接；
- 取消任务会中断事件流并终止运行时，本地 MCP 工具不会在取消后继续执行；
- **远程工具**：取消本地等待不代表远端已撤销操作，界面按“本地已取消”表述，不承诺远端回滚。

## 8. 明确的边界

1. 应用层审批不是操作系统沙箱；可信 MCP 子进程拥有当前用户权限。
2. 静态风险审查（名称/描述关键字）只降低误操作概率，不构成安全保证。
3. 当前版本没有实现 MCP OAuth 登录闭环，界面不会显示虚假登录状态。
4. 资源（resource）读取接口只用于展示目录，未接入会话上下文。
5. 若固定版本未来开放工具清单接口，应改为直接读取，届时目录层可下线。
