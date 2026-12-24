# Windows P0 一键验收（开发候选）

本入口仅收集 S0～S2 的真实 Windows 证据，不实施 S3～S5，不自动修复、不发布、不合并 main，也不宣称尚未完成的原生 shell 安全门禁通过。**只有实际原生合同完整、所有必要测试通过，才会输出本次验收 PASS；PASS 仍不等于可以合并 main。**

## 环境

- Windows 10/11 x64，普通当前用户，交互式桌面会话（Electron/GUI 测试需要真实桌面）。无需管理员权限。测试窗口需要保留，请避免同时操作测试窗口。
- Git for Windows，Python 3.12 x64（项目最低 3.11），uv，Node.js 22 LTS（22.12+，含 npm），Windows PowerShell 5.1 或 PowerShell 7（机器仍需内置 Windows PowerShell）。
- 能访问 GitHub、Python 包仓库及 npm/Electron 依赖源。首次下载锁定依赖和官方 OpenCode 运行时较慢；不使用真正的本地/在线模型服务，不需要 Ollama、API Key、账号、管理员权限或真实项目。
- OpenCode 不需要全局安装；入口调用仓库的 prepare-opencode.ps1，核对 version-lock.json 中固定版本、归档、可执行文件和许可证 SHA256。若下载或校验失败，报告 FAIL，后续依赖它的测试 NOT_RUN。不会替换系统中的 OpenCode。
- 测试进程不继承用户 API Key、代理环境变量或个人 npm/Git 配置。若公司网络必须经过代理，需使用已授权的系统网络配置或可以访问上述公开依赖的网络；不把带密码的代理地址写入脚本/报告。

## Windows PowerShell 命令

在自己的普通测试目录（不要使用公司的源码目录）：

```powershell
git clone --branch fix/p0-run-lifecycle --single-branch https://github.com/yunfei00/local-coding-agent.git lca-p0-validation
cd lca-p0-validation
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\validation\windows-p0-validation.ps1
```

如果已经有独立的验收 clone：

```powershell
git switch fix/p0-run-lifecycle
git pull --ff-only origin fix/p0-run-lifecycle
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\validation\windows-p0-validation.ps1
```

不使用全局 ExecutionPolicy 修改。脚本拒绝错分支或有未提交的 tracked 修改；不会 stash、reset 或清理原工作区。按当前 commit 导出到新临时目录，只包含该 commit 的 tracked 文件（不复制 .git、用户未跟踪文件或 AppData）；独立安装锁定 Python/npm 依赖，设置隔离的 HOME/AppData/缓存/数据目录。每个实际执行阶段使用已有 Windows Job Object，从 suspended 进程开始管理整个进程树，超时/取消尽力清理；若无法得到 outer Job 的清理确认，不再启动后续阶段。保留本次独立工作目录供本地诊断，不自动删除用户任何文件或历史数据。它不是隔离恶意代码的安全沙箱，仅用于本仓库合成验证。

## 验收项目与结果

- S0 parser：模拟事件测试检查完整命令、绝对 cwd、request/session/operation identity；不能从 permission pattern 猜测。
- S0 native：固定原生 Windows OpenCode + 环回合成模型；拒绝、一次同意、同命令重新询问。只用 `echo` 写本次临时工作区内的标记文件。保存字段名称、固定命令、匹配布尔值、身份指纹、批准前后证据、native Job 退出收据，即便某一步中途失败也保留已取得的证据。不分享原始 SSE、配置或认证头。
- S1 Python：原有权限测试（决策测试中风险命令仅字符串判定，并非实际执行）；不把它当作原生 S1 已修复。
- S2 native Job：正常父进程退出、异常退出、EOF 取消三场景，实测父/子/孙三代，使用保留内核句柄确认退出，读取内核 active_processes=0 的清理收据。
- S2 Python：实际临时 Git worktree、超时、取消、停止、清理故障注入、锁保留和调度 guard。
- TypeScript：typecheck 与 15 组 P0/相关单元回归；Electron：构建并运行现有 desktop-live.cjs --mock，隔离本机数据、环回假模型和真实 Electron/OpenCode 入口。
- S0 未通过不会阻止独立 S2 测试，除非验证 runner 本身的进程树无法确认清理。Windows 上只有明确的 POSIX-only 测试可预期跳过；其它意外跳过使整体不能 PASS。

依赖安装、原生下载、build 有明确超时，界面打印 [RUN]、[PASS]、[FAIL]、[NOT_RUN]。执行时间取决于下载和电脑性能；首轮可能十几分钟或更久。不要为追求通过删除异常锁或关闭其他用户进程。

## 报告与反馈

报告目录（验收 clone 内）：

```text
validation-reports/windows-p0/YYYYMMDD-HHMMSS-随机标识/
  report.json
  report.md
  logs/*.log
  p0-validation.zip
```

- report.json 含 Git commit/分支、Windows/工具版本、各步骤与测试用例状态、S0 原生审批合同、三代进程树收据、任务锁断言、时间/错误/日志路径。身份仅用指纹；用户文件内容、原始 SSE/凭据及整个临时数据目录不打包。JSON/Markdown 和上传包中的日志已对路径、认证形态做脱敏。
- report.md 为简短人读汇总。p0-validation.zip 仅含 JSON、Markdown、脱敏日志，不含临时工作树、模型设置或 SQLite。
- 即使某步失败或未执行，仍会生成报告（Python 未安装或报告目录无法写入等启动前故障除外）。PowerShell 返回 0 为本次必要验证均通过，其他值为失败/阻断。不要仅凭取值判断某项 P0，查看 report.json。
- 验收结束将 **p0-validation.zip** 发给开发 Agent/风天即可，失败也照样发送；若手机无法上传 ZIP，可以只发 report.json 或 report.md，再按需补脱敏日志。不要上传整个临时目录、真实 AppData、公司工程、账号或 API Key。报告开头的 commit 必须与实际运行分支一致。

Linux 上只验证了 runner/报告逻辑、合成检查和可移植回归，真正 Windows 原生合同、Job、Electron 桌面执行结果由上述 Windows 验收给出。
