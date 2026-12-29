# S0-B：OpenCode 原生 Shell 替换与 Python Broker 最小 PoC

**范围：开发验证候选，不是生产安全门禁。** S2 Job 的 uv/launcher 身份缺陷已由第二轮 Windows 真机验收确认修复；Electron 完整回归、Setup/Portable 尚未验收。S0 原生审批缺最终 command/cwd 的结论不变。本轮未修改生产 Electron、Python 权限路径或 OpenCode 核心，未实施 S1-B、S3～S5。

## 实际可执行验证

- OpenCode 固定版本 v2.2.6，上游 tag [dc2ffcf](https://github.com/anomalyco/opencode/tree/dc2ffcf8bf26f9e669b6aa22b95f50e12be15e06)，Windows 使用仓库现有 [version-lock.json](../../scripts/validation/opencode/version-lock.json)。Linux x64 对官方发布归档 SHA256 `08bb21d6326ce740d91cce7ebe88a6536933f6e1e30353b91a06b01f25da306c` 校验后提取，二进制 SHA256 `50503d24577fa4117a7c95ee85b2cd679606a87eacf20ca54ed5db5c9e1cf895`，探针也重新验 hash 和 API 版本。
- [官方发布](https://github.com/anomalyco/opencode/releases/tag/v2.2.6)。通过实际 Linux 原生 runtime、环回合成 OpenAI compatible provider 发起真正工具调用；不是 SDK 模拟，不请求外部 AI。
- 三种启动：原生 Shell 注册后用 transform 替换；官方配置 `-opencode.tool.shell` 移除原生整个插件再注册替换工具；人为让替换插件初始化失败，原生仍在但 session deny 生效。
- `scripts/validation/s0b/plugin.mjs`：公开 promise plugin API，配置为独立目录的 server.js（不是旧单文件配置），不依赖 npm 包。调用 tool.transform 删除 shell/bash，注册同名 shell、独立 permission key `lca_broker_shell`、codemode:false。一开始 registry read 触发批处理 materialization，验收只有一个 shell 且归属新 permission，随后通过 Python broker readiness。会话规则 deny *、只 allow 独立 key；native shell action 永远 deny。PoC 不在实际产品 runtime 装载。
- `broker.py`：独立临时空工作区，管理和执行分别随机 token，仅监听 127.0.0.1。控制端用可信 SessionID 接单；插件从 ToolContext 获得 sessionID、messageID、id、agent 以及实际执行入参，Python 规范绝对 cwd，固定 fixture SHA、严格字段及命令/超时白名单，锁内消费操作 identity（重复拒绝）。审批和执行同一冻结对象，Python 本身 spawn；Windows 使用已有 WindowsJob：CREATE_SUSPENDED、保留 child handle/创建时间、确认 Job membership 后 resume、等待 active_processes=0。Linux 仅使用本次受控 fixture 的进程组，非 Windows Job 验收。
- stdout/stderr 分离，NDJSON 边执行边发给插件 context.progress，完成时返回结构化 stdout、stderr、exitCode 和 cleanup。取消用 context.signal 触发同身份独立 cancel RPC，已发未启动的取消也阻断；Broker 不可用、身份不符、重复 ID、未准入/参数不符拒绝且无原生回落。仅允许固定合成命令，**不接受实际用户开发命令**。
- 实测 success shell 退出码 7，模型确实收到 stdout/stderr/退出码，事件流中出现 progress；授权 marker 出现、拒绝 marker 不出现；超时、取消均没有 late marker，Linux 受控进程清理完成。额外实测 Broker 503 和真实套接字关闭时替换工具失败，不回落；插件初始化失败时 provider 不再获原生 shell，即使假模型主动请求未暴露工具也不运行。原生 call ID 和 assistantMessageID 通过工具事件与 Broker 接收身份做独立指纹对比，不把原模型参数作为最终执行参数。
- **绕过确实存在**：对同一隔离 runtime 发已认证的 POST /api/shell，以及禁用原生 Shell 插件后 POST /api/session/:id/shell，只创建临时无害 marker，仍直接执行。这证明替换工具或移除插件不能禁止所有 native process 入口。摘要成功状态特意叫 `POC_PASS_WITH_BYPASS`，productionReady 恒为 false；FAIL/BLOCKED 不降级到 PASS。
- Windows 当前未执行；需要用同样 probe 验证 Host receipt 及 broker 每个 Window Job，Setup/Portable 不在此 PoC 范围。不得将 Linux 成功等同于实际 Windows 验收。

## 官方接口及源码依据（确切 tag）

1. [Promise Plugin Context](https://github.com/anomalyco/opencode/blob/dc2ffcf8bf26f9e669b6aa22b95f50e12be15e06/packages/plugin/src/promise/plugin.ts)、[ToolEditor 和 ToolContext](https://github.com/anomalyco/opencode/blob/dc2ffcf8bf26f9e669b6aa22b95f50e12be15e06/packages/plugin/src/promise/tool.ts)：transform.get/remove/add/update、execute(input,context)、context.signal、context.progress、ToolContext 身份；[官方 Promise 取消/错误测试](https://github.com/anomalyco/opencode/blob/dc2ffcf8bf26f9e669b6aa22b95f50e12be15e06/packages/core/test/plugin/promise-tool.test.ts) 支持取消、拒绝。
2. [本地插件装载](https://github.com/anomalyco/opencode/blob/dc2ffcf8bf26f9e669b6aa22b95f50e12be15e06/packages/core/src/config/plugin/source.ts#L119-L183) 拒绝显式配置单文件、要求配置目录，[Host.resolve](https://github.com/anomalyco/opencode/blob/dc2ffcf8bf26f9e669b6aa22b95f50e12be15e06/packages/plugin/src/host.ts#L25-L62) 支持 server/index；[PluginModule](https://github.com/anomalyco/opencode/blob/dc2ffcf8bf26f9e669b6aa22b95f50e12be15e06/packages/core/src/plugin/module.ts#L85-L135) 支持 setup 对象。初次实际单文件尝试被拒，改成官方目录机制后正常。不可假设旧版本传统 hooks 接口。
3. [PluginInternal pre/post](https://github.com/anomalyco/opencode/blob/dc2ffcf8bf26f9e669b6aa22b95f50e12be15e06/packages/core/src/plugin/internal.ts#L241-L313) 内置 shell 在 external plugin 前；[supervisor](https://github.com/anomalyco/opencode/blob/dc2ffcf8bf26f9e669b6aa22b95f50e12be15e06/packages/core/src/plugin/supervisor.ts#L30-L105) 处理负向插件 ID、失败修订可保留旧 generation；[State.transform](https://github.com/anomalyco/opencode/blob/dc2ffcf8bf26f9e669b6aa22b95f50e12be15e06/packages/core/src/state.ts#L179-L250) 批处理、惰性读。必须在 prompt admission 前验 registry、generation、binary/plugin digest，而非仅看插件声明。运行期 reload 需关闭 admission；PoC 不证明 hot reload 无竞争。
4. [Tool.snapshot](https://github.com/anomalyco/opencode/blob/dc2ffcf8bf26f9e669b6aa22b95f50e12be15e06/packages/core/src/tool.ts#L251-L320) 使用 tool.options.permission 而非只看 name；[whollyDisabled](https://github.com/anomalyco/opencode/blob/dc2ffcf8bf26f9e669b6aa22b95f50e12be15e06/packages/core/src/tool.ts#L381-L384) 精确最后命中 deny * 时不暴露工具。模型实际看到原生 shell 描述被 native [session hooks](https://github.com/anomalyco/opencode/blob/dc2ffcf8bf26f9e669b6aa22b95f50e12be15e06/packages/core/src/tool/plugin/shell.ts#L270-L278) 改写，虽然执行走 Broker；负向插件指令后该描述 hook 消失，说明**同名/描述不能用于身份认证**。
5. **推荐双层防回落**：显式 `-opencode.tool.shell` + 独立 permission key + native shell/bash deny + Python admission/registry attestation；任何未知/缺失插件、权限配置修订、broker disconnected 都不允许执行。后续还要加 API capability allowlist、受信配置和隔离，不能把双层当作安全边界全部完成。

## 绕过路径清单与信任边界

| 入口 | 固定源码证据 / 现状 | S1-B 必须处理 |
|---|---|---|
| 普通模型 shell / bash alias | [shell plugin](https://github.com/anomalyco/opencode/blob/dc2ffcf8bf26f9e669b6aa22b95f50e12be15e06/packages/core/src/tool/plugin/shell.ts#L114-L142)、[input repair](https://github.com/anomalyco/opencode/blob/dc2ffcf8bf26f9e669b6aa22b95f50e12be15e06/packages/core/src/plugin/tool-input-repair.ts#L24-L45)。已实测替换、原生插件禁用及失败回落拒绝。 | 每次 admission 证明 native 插件移除、唯一 replacement；实际执行只经 broker，保留普通低风险自动允许。 |
| 原生 Shell API | [handler](https://github.com/anomalyco/opencode/blob/dc2ffcf8bf26f9e669b6aa22b95f50e12be15e06/packages/server/src/handlers/shell.ts#L24-L35) 直达 Shell.create，**实测绕过**。 | Electron 已有 supervisor allowlist，但必须保持拒绝该路径、限制凭据与原生端口不可被 renderer/模型/MCP/项目插件获取；考虑私有 API gateway/进程隔离。 |
| Session shell API | [SessionShell.start](https://github.com/anomalyco/opencode/blob/dc2ffcf8bf26f9e669b6aa22b95f50e12be15e06/packages/core/src/session/shell.ts#L10-L20) 直达 Shell.create，**禁用 native plugin 后实测绕过**。 | 同上，禁止原生路由，产品终端如需支持改用受控 broker 或显式独立人工信任域。 |
| PTY / persistent PTY | [pty.ts](https://github.com/anomalyco/opencode/blob/dc2ffcf8bf26f9e669b6aa22b95f50e12be15e06/packages/core/src/pty.ts#L168-L185)、[PTY API](https://github.com/anomalyco/opencode/blob/dc2ffcf8bf26f9e669b6aa22b95f50e12be15e06/packages/protocol/src/groups/pty.ts#L39-L53) 另一路进程。未执行。 | 不向模型暴露；明确人工终端策略；持久 PTY 另审。 |
| Subagent | [subagent](https://github.com/anomalyco/opencode/blob/dc2ffcf8bf26f9e669b6aa22b95f50e12be15e06/packages/core/src/tool/plugin/subagent.ts#L144-L213)、[Session.create](https://github.com/anomalyco/opencode/blob/dc2ffcf8bf26f9e669b6aa22b95f50e12be15e06/packages/core/src/session.ts#L288-L316) 新子会话默认继承父权限，但可复用旧子会话且角色可切换。 | PoC deny，生产保持成熟功能时必须绑定 parent/run/attempt/child/agent/权限版本，不允许子会话凭工具 token 自我准入。Alias、重连、恢复、子会话并发测试。 |
| Code Mode | [snapshot/check](https://github.com/anomalyco/opencode/blob/dc2ffcf8bf26f9e669b6aa22b95f50e12be15e06/packages/core/src/tool.ts#L251-L345)，桥接其他工具；replacement codemode:false。 | PoC deny execute；按能力重新评估允许的 Code Mode 工具、是否诱发 MCP/其他执行。不能以单次 shell 测试证明 Code Mode 全覆盖。 |
| 内置 schedule 条件 | [schedule/check.ts](https://github.com/anomalyco/opencode/blob/dc2ffcf8bf26f9e669b6aa22b95f50e12be15e06/packages/core/src/schedule/check.ts#L410-L449) 独立解析与 assert 后直接 spawner；有 unattended 机制。 | 移除该 native 执行入口或路由至 Python，不覆盖 LCA Python 已有定时程序；重启/取消/无审批调度测试。 |
| MCP local/remote | [MCP stdio](https://github.com/anomalyco/opencode/blob/dc2ffcf8bf26f9e669b6aa22b95f50e12be15e06/packages/core/src/mcp/stdio.ts#L47-L105) 直接创建本地工具进程；远端 MCP 是独立系统。 | 本地命令注册/启动需独立授权；工具调用按服务能力控制，外部服务器进程本身不受 shell broker 支配，声明独立信任边界，禁止未批准插件/MCP 冒用 broker credentials。 |
| 任意插件/工具扩展、Skills | JavaScript/Effect 插件有进程权限，可直接 Node/Bun spawn；Skills 可诱导命令或引入扩展，普通文档本身不执行。 | 只装受信固定插件并锁定 hash、禁止项目自带插件自动加载；Skill 读取与执行分开；第三方插件不是安全沙箱。禁止任意插件拥有凭据，必要时 OS 隔离。 |
| Formatter、工作树启动脚本、Git hooks/filter/helper | [formatter](https://github.com/anomalyco/opencode/blob/dc2ffcf8bf26f9e669b6aa22b95f50e12be15e06/packages/core/src/formatter.ts#L56-L78)、[worktree start](https://github.com/anomalyco/opencode/blob/dc2ffcf8bf26f9e669b6aa22b95f50e12be15e06/packages/core/src/worktree.ts#L236-L252) 可执行项目配置命令；VCS/ripgrep 固定工具另有 spawner。 | 禁止不可信配置的启动脚本/formatter 自动执行，批准后的固定系统工具白名单并检查 Git hooks/config/filter；保留 LCA 原有 worktree，避免不必要重构。 |
| 外部模型/provider、integration、SSH | [integration](https://github.com/anomalyco/opencode/blob/dc2ffcf8bf26f9e669b6aa22b95f50e12be15e06/packages/core/src/integration.ts#L644-L656) 可建进程；Claude agent SDK/provider、远端 environment driver 可能自行 spawn。 | 模型推理 API 不等于任意执行权；仅批准受信 provider。SSH/远端执行单独信任域与远端身份，不声称本机 Job 管远端；保留已有功能但必须独立授权/回归。 |
| 本仓库自身 | `agent/tools/{shell,processes,git}.py`、`agent/core/orchestration.py`、`desktop/electron/{main,openCodeSupervisor,mcpTools,projectDiff,scheduledSmart}.ts` 等现有入口。 | Python 现有 permissions/ProcessManager 为统一入口候选；Electron 固定维护命令、MCP/SSH 注册入口分类，不盲目重写。移除现行 native full access 自动 once 的绕过仅在 S1-B 实施，prior S0/S1 保留 blocked。 |

**威胁模型**：该 broker 控制由受信 OpenCode replacement 发送的受控 shell 操作；不隔离同账户恶意程序、不防拥有 Python 或原生 API 凭据的进程、不保证已批准任意解释型命令不会再启动其他命令。真正全面管控需要 OS 级执行隔离或 OpenCode 官方全覆盖执行门禁。对用户主动选择的 fully-trusted 外部工具明确 separate trust boundary，不把它们叫 broker 管控。PoC token 在隔离配置里；生产不应让 shell 子进程继承、读出 token 或连接未授权控制面。

## S1-B 完整开发路线（待批准，不在此轮执行）

1. **安全运行配置及接单门禁（4–7h）**：固定 native 版本/插件 hash、外部受信目录，负向内置 shell ID、原生 shell/bash deny，独立 permission key；Electron 私有 sidecar 路由 allowlist、禁止 direct shell/session shell/PTY/schedule shell 等危险端点，插件 active/registry/capability challenge + broker readiness，未知或热重载重建 admission，禁用 project plugin 配置，可信插件/外部工具配置明确。验证服务端原生端口调用不能由模型/renderer 直达；若无法做到，拒绝将该配置称为安全模式。
2. **统一 Broker API 与身份/权限（5–9h）**：Python 权威绑定 Run/Attempt/Session/Agent/message/call、owner/nonce、项目/worktree、模型与权限版本；规范 cwd、固定 shell executable、环境/timeout、一次性 operation receipt、重复/超时/CAS、审批准入原子消费；无权取消与跨任务请求拒绝。复用 authorization.py/permissions/policy.py，低风险连续策略不反复弹框，危险/越权需一次审批或拒绝，缺事实 fail-closed；不提前大改 S3 DB，可用现有任务状态持久化最小记录。
3. **执行、输出、撤销与生命周期（5–8h）**：重用 ProcessManager/Windows Job 和现有 S2 lease；对审批后的不可变 argv/cwd/env/timeout 启动、句柄/创建时间、进程树、流式输出有界传输、退出码、超时、取消、broker 断线停止、异常/清理未知 retain lock，隔离采集和最终验收。支持现有 OpenCode 后台 shell 语义需明确 owner；先 foreground 后 background，不把 PoC 当作生产 broker。
4. **旁路覆盖及功能复用（5–9h）**：逐条审计上述表，阻断非受控执行或约定明确的独立信任边界；子 Agent、Code Mode、MCP/Skills、定时任务、SSH/worktree/formatter/Git、审批变化、跨任务/恢复、插件更新与错误状态。模型接入、多模态、独立验收/UI 不改；禁止打开任何未证明安全的入口。确定最终可商业化威胁模型和必要 OS 级隔离。
5. **测试与真实 Windows 核验（4–7h）**：合同、正负路径并发/重复/replay、篡改/绕过、崩溃、Job、Electron、Setup/Portable、普通命令无重复确认；只有满足安全准入且完整回归后再讨论合并。完整 S3–S5 仍单独授权。

估算 S1-B 23–40 工时（工程估算非 AI 运行时间，含上述有限 Windows 验证；如必须增加 OS 级 sandbox、上游合同或远端隔离另立项）。既有 S3–S5 估算约 19–31h，不重复计同一测试，实际在 S1-B 门禁方案确认后更新。备选：官方新增 final-invocation approval API（等待上游，改动少、不确定周期）、原生 fork（不符合授权，维护成本高，不建议）、OS 级统一执行代理/沙箱（覆盖面更广但跨 Windows/SSH 实现复杂，需独立授权）。S0-B 已证明插件替换可行，也证明不能只依靠它解决全部旁路。

## Windows 重新验收

在独立验证 clone，拉取 fix/p0-run-lifecycle；Node 22.12+ x64、Python 3.11+ x64、Git、Windows PowerShell，不需 npm。指定上轮隔离目录中已验证的 OpenCode.exe，或先在 clone 中执行 prepare-opencode.ps1（下载固定版本及 license）。

```powershell
git switch fix/p0-run-lifecycle
git pull --ff-only origin fix/p0-run-lifecycle
$binary = Read-Host '上轮已通过 SHA 校验的 OpenCode.exe 完整路径'
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\validation\s0b\windows-s0b.ps1 -OpenCodeBinary $binary
```

也可在 clone 已有 build/opencode-runtime/opencode.exe 时省略 -OpenCodeBinary。只反馈终端 `S0B_REDACTED_SUMMARY` 行或当前 clone 中 `validation-reports/s0b/<本次目录>/summary.json`，不含实际 PID、路径、命令、原始事件、请求身份或凭据。预期 `POC_PASS_WITH_BYPASS` 表示固定 fixture 实测通过并验证旁路存在；生产仍 blocked。Windows Job 字段须实际 PASS。若失败，只反馈摘要，不发原始日志。测试产生独立临时目录，不修改用户项目/历史数据。Node 离线依赖准备独立于 S0-B，参阅 [Windows P0 验收](windows-p0-validation.md)。
