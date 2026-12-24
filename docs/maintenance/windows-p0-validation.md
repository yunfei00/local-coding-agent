# Windows P0 一键验收（开发候选）

本入口仅收集 S0～S2 的真实 Windows 证据，不实施 S3～S5，不自动修复、不发布、不合并 main，也不宣称尚未完成的原生 shell 安全门禁通过。**只有实际原生合同完整、所有必要测试通过，才会输出本次验收 PASS；PASS 仍不等于可以合并 main。**

## 环境

- Windows 10/11 x64，普通当前用户，交互式桌面会话（Electron/GUI 测试需要真实桌面）。无需管理员权限。测试窗口需要保留，请避免同时操作测试窗口。
- Git for Windows，Python 3.12 x64（项目最低 3.11），uv，Node.js 22 LTS（22.12+，含 npm），Windows PowerShell 5.1 或 PowerShell 7（机器仍需内置 Windows PowerShell）。
- 能访问 GitHub、Python 包仓库及 npm/Electron 依赖源。首次下载锁定依赖和官方 OpenCode 运行时较慢；不使用真正的本地/在线模型服务，不需要 Ollama、API Key、账号、管理员权限或真实项目。
- OpenCode 不需要全局安装；入口调用仓库的 prepare-opencode.ps1，核对 version-lock.json 中固定版本、归档、可执行文件和许可证 SHA256。若下载或校验失败，报告 FAIL，后续依赖它的测试 NOT_RUN。不会替换系统中的 OpenCode。
- 测试进程默认不继承用户 API Key、代理环境变量或个人 npm/Git 配置。仅在显式指定 -DependencyProxy 时，npm 安装阶段继承 HTTP_PROXY、HTTPS_PROXY、ALL_PROXY、NO_PROXY；其它阶段不继承。不要将代理账号写入命令行或反馈摘要。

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

## Node 依赖：网络异常、缓存和离线

默认 npm ci --prefer-offline，从干净锁文件安装，网络错误/超时不自动标 PASS。
网络需要代理时，已有合法代理环境变量的 PowerShell 中可运行：

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\validation\windows-p0-validation.ps1 -DependencyProxy
```

如果以前已安装依赖，可复用已有 npm 下载缓存（先在本机运行 npm config get cache 确认目录）。
仍在隔离目录执行 npm ci，原缓存只读复制 _cacache，不复制 npmrc、node_modules、个人配置；
npm ci 使用 package-lock.json 校验依赖版本和完整性，不能直接复制已安装目录冒充锁定安装。
如果 Electron 下载受限，显式指定已从官方缓存或官网下载的 Windows x64 ZIP；
必须与锁定安装的 Electron 包 version 和内置 checksums.json 一致，解包后的 version 也必须一致。

```powershell
$npmCache = npm config get cache
$electronZip = Read-Host 'Official cached Electron Windows x64 zip path'
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\validation\windows-p0-validation.ps1 -NpmCachePath $npmCache -ElectronZip $electronZip -NodeOffline
```

-NodeOffline 限制 npm 用本地缓存，并要求 -ElectronZip（不运行 Electron 下载脚本）。
若缓存不完整、版本或 SHA 不符、安装失败，即 FAIL；不能绕过依赖。此选项仅适用于 Node，
Python uv 和 OpenCode 原生下载仍按原规则；不是强制网络隔离沙箱。可去掉 -NodeOffline 使用缓存加联网补全。
不使用实际项目中的 node_modules，也不修改系统或旧目录。

## 验收项目与结果

- S0 parser：模拟事件测试检查完整命令、绝对 cwd、request/session/operation identity；不能从 permission pattern 猜测。
- S0 native：固定原生 Windows OpenCode + 环回合成模型；拒绝、一次同意、同命令重新询问。只用 `echo` 写本次临时工作区内的标记文件。保存字段名称、固定命令、匹配布尔值、身份指纹、批准前后证据、native Job 退出收据，即便某一步中途失败也保留已取得的证据。不分享原始 SSE、配置或认证头。
- S1 Python：原有权限测试（决策测试中风险命令仅字符串判定，并非实际执行）；不把它当作原生 S1 已修复。
- S2 native Job：正常父进程退出、异常退出、EOF 取消三场景，实测父/子/孙三代，使用保留内核句柄确认退出，读取内核 active_processes=0 的清理收据。增加 Base Python、显式跳板、uv 启动路径及错误 owner 拒绝测试，独立内核句柄核对进程创建时间。Setup/Portable 共用 Host 协议但本轮未实测安装包。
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
  summary.json
  logs/*.log
  p0-validation.zip
```

- report.json 含 Git commit/分支、Windows/工具版本、各步骤与测试用例状态、S0 原生审批合同、三代进程树收据、任务锁断言、时间/错误/日志路径。身份仅用指纹；用户文件内容、原始 SSE/凭据及整个临时数据目录不打包。JSON/Markdown 和上传包中的日志已对路径、认证形态做脱敏。
- report.md 为简短人读汇总。p0-validation.zip 仅含 JSON、Markdown、脱敏日志，不含临时工作树、模型设置或 SQLite。
- 即使某步失败或未执行，仍会生成报告（Python 未安装或报告目录无法写入等启动前故障除外）。PowerShell 返回 0 为本次必要验证均通过，其他值为失败/阻断。不要仅凭取值判断某项 P0，查看 report.json。
- 公司信息安全要求不能外发报告和日志时，只需手动反馈 **summary.json** 的内容或终端最后一行 P0_REDACTED_SUMMARY。摘要仅列 commit、状态、字段名、匹配布尔值、清理计数和锁测试；不含实际 PID、路径、session/request/tool ID、命令内容、代理地址或原始日志。也请按公司规定检查后再反馈。无需上传 ZIP。

Linux 上只验证了 runner/报告逻辑、合成检查和可移植回归，真正 Windows 原生合同、Job、Electron 桌面执行结果由上述 Windows 验收给出。

原生合同源码核查及备选架构：[OpenCode v2.2.6 审批合同](opencode-native-permission-contract-v2.2.6.md)。

## 独立离线依赖准备与验证（推荐解决公司网络超时）

新工作流不依赖公司电脑的 npm 用户缓存。联网环境可以是 Windows x64 或 Linux（需要 Python 3.11+、Node 22.12+ 含 npm；Linux 准备阶段不运行 Windows 原生程序）。使用同一分支/相同 package-lock.json 与 package.json：

```powershell
# 在可访问公开 npm registry 与 GitHub Release 的环境准备；输出路径必须不存在
python scripts/validation/node_offline_bundle.py prepare --output lca-node-win-x64.zip
# 仅在联网环境确实需要且已配置合法网络代理时，可另加 --dependency-proxy
# 如果已有官方 Electron ZIP，可另加 --electron-zip C:\transfer\electron-v38.8.6-win32-x64.zip（依然校验 SHA256）
```

准备程序只下载公开锁定 tarball 与官方 Electron Windows x64 ZIP，验证 tarball SHA512
与 lock 中 SRI，并从已验证的 Electron tarball 中读取官方 ZIP SHA256。Windows
x64 兼容依赖全部收集，含匹配的 optional 平台包；不复制其他平台包、node_modules、用户
.npmrc、用户缓存索引、公司日志、配置或凭据。然后从新目录、新缓存，实际导入并执行
`npm ci --offline --ignore-scripts --fetch-retries=0 --os=win32 --cpu=x64 --include=optional`，
确认完整锁定版本和 Electron ZIP。只有完整验证后才写输出 ZIP，摘要状态 PREPARED；失败不会输出 PREPARED 或 PASS。
Linux 的结果仅证明依赖包准备和跨目标离线安装，不能代替 Windows 原生运行结果。

通过公司允许的方式把 **准备生成的 ZIP** 拷贝到 Windows 验收机（无须把公司内网缓存或日志反向上传）。在相同版本独立 clone 中可先单独执行，不启动 OpenCode、模型或 Python 依赖安装：

```powershell
python scripts/validation/node_offline_bundle.py validate --bundle C:\transfer\lca-node-win-x64.zip
```

然后运行原 P0 联合验收，指定同一 ZIP：

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\validation\windows-p0-validation.ps1 -NodeDependencyBundle C:\transfer\lca-node-win-x64.zip
```

- `-NodeDependencyBundle` 自动走离线 Node 装载，不再叠加 `-NpmCachePath`、
  `-ElectronZip` 或 `-DependencyProxy`。旧模式仍可用；新 ZIP 方式为严格离线方案。
- ZIP 的清单只含目标平台、package.json/package-lock.json 的 SHA256、归档数量及
  Electron 版本/哈希。导入严格校验预期条目、重复/越界/符号链接、全部 SRI 和官方 ZIP SHA256；
  npm 使用自身 `npm cache add --offline` 导入新缓存，真实 `npm ci --offline` 无任何网络回退。
  单纯 npm --offline 无法控制第三方安装脚本直接下载，因此这里禁止自动安装脚本，并明确执行
  当前锁版本已审计的等价本地步骤：Electron 从官方 ZIP 安装，electron-winstaller 复制锁定的
  7z vendor 文件，esbuild 用指定 Windows x64 包和 CLI（不运行可能直接下载的 install.js）。
  校验每个目标平台依赖的安装版本（包括匹配 optional 包），Windows 实测 esbuild 二进制版本、
  transformSync 和 Rollup native load；若出现新安装脚本或未审计版本，一律阻断而非跳过依赖。
  这并非对第三方包代码进行 OS 出站网络沙箱或恶意代码安全保证。
- 如果出现缺包、版本或哈希不一致、缓存不完整、native 加载失败，立即 FAIL；不降级联网。
  独立入口仅表示 Node 依赖通过（不证明 Setup/Portable、Electron 完整回归或任何 P0 原生审批）。
- 本模式仅对 Node 依赖保证离线安装路径；P0 一键验收中的 uv Python 下载、OpenCode 原生程序
  下载仍按原规则，Setup/Portable 的签名/packager 下载资源另行准备与真机验证。不能宣称整套
  P0 或安装包已离线通过。
- 独立工具终端 `NODE_OFFLINE_SUMMARY` 行及联合验收 `P0_REDACTED_SUMMARY` 中
  `node_dependencies` 包含状态、锁定/归档/离线 ci/native smoke 校验布尔值和包数量、
  失败种类。只需反馈脱敏摘要，不外发任何公司原始日志、缓存、账号或路径。
