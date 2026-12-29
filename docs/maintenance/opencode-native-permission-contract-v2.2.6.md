# OpenCode v2.2.6 原生 shell 审批合同核查（S0）

状态：**原生 S1 BLOCKED，禁止据此接通自动审批**。依据本仓库固定的
[version-lock.json](../../scripts/validation/opencode/version-lock.json)、
上游实际 tag commit [dc2ffcf8bf26f9e669b6aa22b95f50e12be15e06](https://github.com/anomalyco/opencode/tree/dc2ffcf8bf26f9e669b6aa22b95f50e12be15e06)
及用户提供的 Windows 脱敏观察。没有在云端模拟结果上宣称 Windows PASS。

## 一、源代码调用链

1. [session/runner/step.ts L108–133](https://github.com/anomalyco/opencode/blob/dc2ffcf8bf26f9e669b6aa22b95f50e12be15e06/packages/core/src/session/runner/step.ts#L108-L133)
   本地工具执行前 publish tool-call。实际工具作为独立 fiber 开始，
   **不是一个会阻塞到外部消费者签收的安全审批钩子**。
2. [publish-llm-event.ts L473–489](https://github.com/anomalyco/opencode/blob/dc2ffcf8bf26f9e669b6aa22b95f50e12be15e06/packages/core/src/session/runner/publish-llm-event.ts#L473-L489)
   `session.tool.called` 发布 `sessionID, assistantMessageID, id, input, executed, native`。
   [schema](https://github.com/anomalyco/opencode/blob/dc2ffcf8bf26f9e669b6aa22b95f50e12be15e06/packages/schema/src/session-event.ts#L474-L525) 中 id 是工具调用 ID；工具名称在 input.started 事件中。
3. [Tool.run / beforeExecute](https://github.com/anomalyco/opencode/blob/dc2ffcf8bf26f9e669b6aa22b95f50e12be15e06/packages/core/src/tool.ts#L121-L182)
   在实际执行前触发可修改 input 的 hook。内置 [tool-input-repair.ts](https://github.com/anomalyco/opencode/blob/dc2ffcf8bf26f9e669b6aa22b95f50e12be15e06/packages/core/src/plugin/tool-input-repair.ts#L26-L45)
   也会修复输入/别名。因此 Tool.Called 不证明最终 command。
4. [ShellTool.execute](https://github.com/anomalyco/opencode/blob/dc2ffcf8bf26f9e669b6aa22b95f50e12be15e06/packages/core/src/tool/plugin/shell.ts#L185-L207)
   调用 Shell.create；[Shell.create L264–314](https://github.com/anomalyco/opencode/blob/dc2ffcf8bf26f9e669b6aa22b95f50e12be15e06/packages/core/src/shell.ts#L264-L314)
   先解析默认 cwd、shell、env，触发 shell.create.before，随后调用 prepare，最终基于 invocation 生成实际参数并 spawn。
5. [ShellTool.prepare L114–142](https://github.com/anomalyco/opencode/blob/dc2ffcf8bf26f9e669b6aa22b95f50e12be15e06/packages/core/src/tool/plugin/shell.ts#L114-L142)
   resolve cwd 为绝对路径、解析 shell 语法、外部路径授权；仅当 parsed.commands 非空时调用
   permission.assert，传入的是解析得到的 resources/save 和 Permission.invocation(context)，
   **没有把 invocation.command 和 invocation.cwd 作为 metadata 传入**。
6. [Permission.invocation L40–44](https://github.com/anomalyco/opencode/blob/dc2ffcf8bf26f9e669b6aa22b95f50e12be15e06/packages/core/src/permission.ts#L40-L44)
   源码预期 source = {type:"tool", messageID, id}；
   [请求构造、publish 和等待 L211–285](https://github.com/anomalyco/opencode/blob/dc2ffcf8bf26f9e669b6aa22b95f50e12be15e06/packages/core/src/permission.ts#L211-L285)
   把已有 metadata/source 放入 pending，ask 时发布事件并等待对应 Deferred。
   [reply L320–362](https://github.com/anomalyco/opencode/blob/dc2ffcf8bf26f9e669b6aa22b95f50e12be15e06/packages/core/src/permission.ts#L320-L362)
   reject 拒绝、once 只解除当前等待，always 才持久化规则/影响其他请求。

## 二、事件和关联 API 能提供什么

- [Permission.Request / Asked schema](https://github.com/anomalyco/opencode/blob/dc2ffcf8bf26f9e669b6aa22b95f50e12be15e06/packages/schema/src/permission.ts#L17-L46)
  是 id、sessionID、action、resources、可选 save、metadata、source、message。
  这里操作身份是 `source.id + source.messageID`，并非顶层 callID 或 metadata.input.callID。
- [event feed](https://github.com/anomalyco/opencode/blob/dc2ffcf8bf26f9e669b6aa22b95f50e12be15e06/packages/server/src/event-feed.ts#L29-L71)
  使用 JSON.stringify(event) 发送 SSE，没有额外 properties 层。现探针的 event.data 读取与源码一致。
- [HTTP permission API](https://github.com/anomalyco/opencode/blob/dc2ffcf8bf26f9e669b6aa22b95f50e12be15e06/packages/protocol/src/groups/permission.ts#L113-L150)
  GET /api/session/:sessionID/permission/:requestID 返回同一 pending Request；
  [handler](https://github.com/anomalyco/opencode/blob/dc2ffcf8bf26f9e669b6aa22b95f50e12be15e06/packages/server/src/handlers/permission.ts#L20-L82)
  校验请求所属 session。即使可找回 source，也不会凭空补全 prepare 没传入的 final command/cwd。
- 用户真机观察到 id/sessionID/action/resources/save/saves，未见 source/metadata。
  其中 saves 并非固定 tag 的 Request 声明；源码预期 shell source 与实测不一致，原因未证实。
  不把这个差异解释成一定是解析 bug，也不假定发布二进制与所有源码行为完全一致。下一轮探针记录 envelope、
  GET pending 字段形状/HTTP 状态、批准前 Tool.Called 字段和唯一 source 关联数量；只输出 fixture 布尔值与字段名。
- 若 source 真存在，可用 sessionID + source.messageID + source.id 唯一匹配同 session
  Tool.Called.assistantMessageID / id；必须匹配且仅一条、在 ask 前观察，不允许仅凭顺序、单 pending、
  resources 或自然语言猜测。其 input 是原始工具输入，不是最终 invocation；相同 command 可能拆分为多个 resources，
  cwd 可省略、相对、解析或被 hook 改写。因此关联成功仍然不足以建立安全审批合同。
- 原生 API 不提供我们所需的**同时绑定最终完整命令、实际 cwd、可信操作 ID 和前置阻塞**的保证。
  Windows 实测已证实三个请求缺字段；当前固定源码也证明 shell 不传 final metadata。
  即使修复 uv 清理误报，S0 安全合同仍应 BLOCKED；拒绝/一次批准的效果与合同完整性必须分开。

## 三、无需 fork 的候选架构（仅方案，未实现）

**优先验证官方插件工具替换 + Python broker**：
[promise ToolDomain](https://github.com/anomalyco/opencode/blob/dc2ffcf8bf26f9e669b6aa22b95f50e12be15e06/packages/plugin/src/promise/tool.ts)
提供 tool.transform 的 add/update/remove、execute.before input/sessionID/messageID/id。
[Plugin Context](https://github.com/anomalyco/opencode/blob/dc2ffcf8bf26f9e669b6aa22b95f50e12be15e06/packages/plugin/src/promise/plugin.ts)
也提供 shell hook 和 permission hook。
可在受信插件中移除/替换原 native shell（包括 alias 和子 Agent），由插件把结构化参数和 operation identity 送到 Python，
Python 规范化 cwd、验证 Run/Attempt/权限版本、消耗单次批准后，**自己执行同一份已授权参数**并持有 Job。
Electron 保留事件/UI/运行协调，OpenCode 原生模型循环、工具调用、会话仍保留。普通连续命令由 Python 策略自动允许。
启动 admission 必须确认固定插件已加载、native shell 不可达；插件超时/不可用、未知工具、授权版本变化必须拒绝。
不能把插件加载失败视作正常降级。须额外审计直接 SessionShell.start、调度 shell、MCP/local process、Code Mode 等非普通工具路径，
保留经同一权限决策入口的成熟功能。不能将该方案称为同用户恶意代码 OS 沙箱。

较小的替代验证：官方 [shell.create.before](https://github.com/anomalyco/opencode/blob/dc2ffcf8bf26f9e669b6aa22b95f50e12be15e06/packages/plugin/src/promise/shell.ts)
暴露 command/cwd/shell/env，但缺少 tool ID，执行顺序上仍在 prepare 的 cwd 规范化前；
[hooks.ts L23–30](https://github.com/anomalyco/opencode/blob/dc2ffcf8bf26f9e669b6aa22b95f50e12be15e06/packages/core/src/plugin/hooks.ts#L23-L30)
规定只有 tool.execute.before 具备显式 Tool.Error 拒绝通道。
[Permission.evaluate hook](https://github.com/anomalyco/opencode/blob/dc2ffcf8bf26f9e669b6aa22b95f50e12be15e06/packages/plugin/src/promise/permission.ts)
可选择 deny，但没有最终 command/cwd；不能把几次 hook 按时间拼起来。
只有在实际 Windows 验证强绑定、最终执行参数不可变、失败关闭、覆盖每条 shell 路径后，才可使用这种较小架构。

直接等待上游提供含最终 invocation + operation ID 的官方合同也是选项，当前不升级、不 fork、不假设后续版本已解决。
暂不开发这几种替代架构，需用户确认技术路线后单独立项。S3–S5/Main/Release 仍未授权。
