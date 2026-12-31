# 工程维护入口

## 架构与目录

| 目录 | 职责 |
| --- | --- |
| `desktop/src/` | React 项目、会话、Composer、Settings 和诊断 |
| `desktop/electron/` | `main.ts` 启动 Electron 和 Python 数据服务。`preload.ts` 暴露 IPC；`openCodeRuntime.ts` 管理内置 OpenCode；`localModelGateway.ts` 限制模型转发。 |
| `desktop/electron/skillLibrary.ts`、`skillPolicy.ts` | Skills 管理、发现与使用约束 |
| `desktop/electron/openCodeMcpConfig.ts`、`mcpTools.ts`、`agent/mcp/` | 原生 MCP 配置、工具发现、权限与兼容客户端 |
| `desktop/electron/openCodePermissions.ts`、`agent/permissions/` | 正式执行权限及 Python 数据服务的审批与兼容策略 |
| `agent/launcher.py`、`agent/server/main.py` | 运行 Python 数据服务，响应本地带认证的 WebSocket；正式入口使用 `--data-service` |
| `agent/persistence/`、`agent/server/projects.py` | SQLite、升级备份、项目和会话 |
| `agent/core/`、`agent/tools/` | 独立验收、任务持久化以及旧独立执行模式共用的基础设施 |
| `manual-fixtures/`、`tests/`、`scripts/validation/` | 测试工程、Python 用例、桌面及打包验证 |
| `scripts/dev/`、`scripts/build/`、`.github/workflows/` | 开发入口、构建编排、双平台 CI 和发布 |
| `docs/`、`acceptance/`、`reports/` | 设计、发布说明、历史验收与证据 |

Settings 将连接和模型配置保存在 SQLite 中，桌面通过系统保护存储处理凭据。OpenCode 仅在获准的上下文中使用这些配置。桌面聊天继续使用同一 Composer，Python 旧独立执行入口仍用于兼容验证。

## 开发、使用与排障

### 桌面导航与工程终端

- 打开工程后，在对话区左侧悬停短横线可以预览提问，点击跳转到对应消息。会话恢复后从历史消息重建索引。
- 点击会话顶部的终端图标或按 Ctrl + 反引号打开右侧终端。Windows 使用系统 PowerShell，初始目录为当前工程。最多同时打开四个标签，隐藏面板保留会话，关闭标签、切换工程、重新加载窗口或退出应用会结束对应终端。
- 终端由用户直接操作，使用当前系统账户的权限，工作目录不构成沙箱。终端输入和输出不自动加入模型上下文。智能体仍通过 OpenCode 的工具和权限机制执行命令。打包时须保留 `node-pty` 的原生模块及工作线程文件。
- 在「设置 → 常规」切换浅色和深色。「模型与连接」分开管理连接与模型、默认用途、策略与预算、连接诊断、导入与导出。「技能中心」用于发现和安装技能，「设置 → 技能管理」用于查看、创建、导入和审计技能。网站登录信息在「凭据管理」中维护。

### 独立聊天与个人工具

插件市场的接入格式、GitHub 授权和验证方法见[插件市场与账号连接](plugin-market.md)。

- 单击「新聊天」或按 Ctrl + N，无需打开工程。每轮由 OpenCode 在独立临时目录中处理，禁用工程工具。发送后，聊天保留在侧栏「聊天」下，重启后可继续。点聊天右侧的 × 可删除。未发送的草稿只保留在当前窗口。旧版退出时已清空的聊天无法恢复。
- 独立聊天使用系统安全存储加密，保存在用户数据目录的 `personal-chats.json`，当前分区上限为 6 MiB。系统密钥不可用或数据损坏时会提示，原文件保留，不写入明文。发送会把当前问题和本聊天中成功完成的问答交给所选模型，合计最多 64 KiB。在线模型仍记录预算用量，服务商的数据保留规则仍适用。
- 单击聊天右上角「添加到项目」，选择已有项目或其他项目文件夹。消息和模型选择会移入项目的本地 SQLite 会话历史，原项目会话不会被覆盖。移入时不请求模型、不执行历史消息。未发送的草稿会带到项目输入框。继续提问时使用项目的工具权限和常规上下文策略，原独立聊天中的外部图片仍禁止自动加载。
- 聊天排版修正只作用于显示。复制消息、保存到资料空间及转入项目时保留原始 Markdown，代码块保持原样。
- 按 Ctrl + K 可按标题和工程名找会话。「更多 → 自定义边栏」支持拖动、上下移动、隐藏入口和恢复默认顺序。未勾选的入口保留在「更多」中。
- 「插件」可安装内置发布助手、会议助手，或导入带有 `.codex-plugin/plugin.json` 或根目录 `plugin.json` 的本地文件夹。清单需包含小写短横线标识 `name`。每个插件在 `skills/` 目录下包含 1 至 16 个技能，每个技能目录中的 `SKILL.md` 必须声明同名的 `name` 和非空 `description`。先安装副本，再核对风险并启用，下一轮工程聊天即可使用。停用后可以卸载，不会删除源目录。仅支持技能，插件不会自动安装外部服务或执行钩子，也不加入独立聊天和定时任务。
- 「财务」提供本机人民币账本、按月预算、分类和账户筛选。导入 UTF-8 CSV 时按模板填写日期、账户、分类、备注、金额，支出为负数。导入以追加方式保存，请勿重复导入。导出文件为明文。「带入聊天」只填入汇总草稿，不带账户和逐笔备注。
- 「资料空间」支持笔记、聊天回复收藏、文件导入、搜索、分类和下载。单次最多导入 30 个文件，合计 4 MiB。文本可编辑并带入聊天草稿，PDF、Office 文件和图片只保存副本。草稿需要手动发送。
- 账本与资料分别使用 Electron 系统安全存储加密，保存在当前用户数据目录的 `personal-finance.json` 和 `personal-space.json`。每区限 6 MiB（含内容编码开销）。系统密钥不可用时停止访问，不回退为明文。换机前请导出需要保留的内容。
- Windows 构建桌面端后，运行 `node scripts/validation/personal-workspace.cjs`。专项使用隔离用户目录、真实 OpenCode 和环回模型，覆盖中文排版、预算、取消、数据隔离、加密存储、跨重启恢复、转入项目、插件启停和侧栏定制。

### 长任务与文件交付（main 源码）

- 手动在线任务的请求上限取自 Settings 中的每任务和全局剩余额度。后台请求仍有单次运行保护。服务商限流、费用保护、取消与重复调用检测继续有效。非流式回复提供 usage 时也计入本轮用量。
- Shell 的默认等待时间跟随任务时间预算，工具可以指定更短的毫秒超时。独立验收按每条命令的 verification_seconds 和命令数量计算等待时间，另给审批、GUI 验收及清理留出时间。
- 在自主任务面板选择验证级别。关闭或人工验收会保留工作区，结果为未验证，不能直接批准。基础检查只解析变更的 Python、JSON 和 PPTX。自动、相关测试和完整回归均优先使用预先固定的命令列表，未提供时使用工程中能发现的检查。需要指定特定测试范围时填写命令。
- GUI 验收以 UI Automation 断言为准。配置独立观察模型后，用户批准才向该模型发送遮盖后的真实窗口截图。观察请求不带工具，失败或拒绝不能算通过。
- 历史保留每轮最后 256 张工具卡片的名称、状态、耗时和退出码，以及最多 60 条脱敏文件变更。不保存工具参数、输出和文件正文。以前的记录没有这部分信息。

### PowerPoint

在技能管理的「内置技能（按需安装）」中安装并启用 `presentation-design`。可要求 OpenCode 读取工作区里的材料和模板，规划逐页内容，生成可编辑文件，再检查实际输出。生成和渲染仍依赖本机可用工具，安装技能不会下载 Office 或修改用户的模型设置。

普通可写会话会检查文件清单中新增或修改的 PPTX。自主任务会将 PPTX 结构检查加入独立验收，并在批准前复核文件指纹。检查包括 ZIP 完整性、主文档、页面引用和嵌入资源，不能证明页面视觉效果正确。检查范围为工作区内最多 100 份合计 100 MiB 的演示文稿，每份最多 500 页。聊天快照超时、工作区外输出或受保护路径可能无法核验。需要检查排版时应要求实际渲染并明确报告未验证项。

- 从源码运行的前置需要 Python 3.12、uv、Node.js 22 和 Git。命令见 [README](../../README.md)。
- 安装后从 Settings 配置模型，打开或创建工程后使用 Composer。Skills、MCP 和权限的历史功能范围见 [v2.1 记录](../validation/v2.1.0-acceptance-report.md)。
- 应用安装、升级与故障诊断见 [Windows 指南](windows.md)。

## 测试及发布

本地先运行 `npm run agent:check`、`npm run validate`、`uv run python scripts/validation/check_text_encoding.py`。Windows 再运行桌面产品、OpenCode 环回、原生 Skills 与 MCP 专项。原生专项使用 `node scripts/validation/opencode/p1-skills-discovery.cjs` 和 `node scripts/validation/opencode/p2-mcp-native.cjs`。

Windows 打包通过 `scripts/build/package-windows.ps1`。候选 CI 绑定 Git SHA，产物包含两种 x64 EXE 和校验文件。使用候选验收结果确认后才进入合并和正式发布。[v2.1.1 当前验收](../validation/v2.1.1-acceptance-report.md)

## 路线图

本阶段集中于可重复安装、启动诊断、升级数据保护与工程整理。后续范围为公司 Windows 网络环境复验、真实模型及原生工具矩阵、继续将旧独立 Python 运行时和数据服务解耦。当前保留与删除依据见 [工程清理报告](v2.1.1-cleanup-report.md)。

## v2.3.0 图片聊天

[开发记录](../development/v2.3.0-vision-input.md) · [验收入口](../validation/v2.3.0-acceptance-report.md) · [使用说明](../releases/v2.3.0.md)

## v2.4.0 调度、图片与网络

运行 `node scripts/validation/scheduler-desktop.cjs --v240`、`node scripts/validation/opencode/vision-input.cjs --mock --processing` 和 `node scripts/validation/network-proxy.cjs` 验证 Windows 专项。打包验收可传入 `--exe=程序路径`。真实模型专项仅使用指定的 gemma4:31b，测试数据库独立于日常应用数据。

[开发与架构](../development/v2.4.0-architecture.md) · [验收](../validation/v2.4.0-acceptance-report.md) · [使用与故障排查](../releases/v2.4.0.md)

## 本地磁盘清理（Windows）

在仓库根目录打开 PowerShell，关闭本项目、OpenCode 和测试/打包进程后运行：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\maintenance\cleanup.ps1
```

先列出保留项目、待删除目录和逻辑大小，只有输入大写 `CLEAN` 才删除；直接回车取消。只查看不删除时添加 `-PreviewOnly`。默认仅检查 `build/` 和 `validation-reports/` 的一级产物，按其中最新文件/目录修改时间保留各自最近三组（同名 JSON/LOG 作为一组），其他忽略产物列入清理预览；`-KeepLatest 5` 可调整保留组数。使用 `-IncludeRelease` 可额外检查历史 Setup/Portable EXE，按版本成组保留；默认不清理安装包。

脚本保留 `build/opencode-runtime`、`build/agent-dist`、`build/opencode-p0`、源代码、Git 数据、依赖环境及指定环境变量指向的数据/运行路径，不扫描 AppData。跳过 Git 跟踪文件、未被忽略的产物、内嵌 Git 仓库/Worktree、重解析点/链接及含执行锁的目录。清理前再次核对清单，清理后显示实际可用空间变化。该工具不是通用磁盘清理工具；不会主动杀进程，不自动下载依赖。

**注意：** 忽略的历史验收数据可能是唯一证据，Git 无法恢复。请检查预览并另行备份需要长期保存的证据。退出所有开发进程后再确认，不在清理过程中启动其他任务。脚本不会修改产品功能或正常用户数据库；若曾手工将真实用户数据放入未声明的测试目录，请先备份并将其移出清理范围。大小为逻辑大小，实际释放取决于文件系统。若遇到链接、旧 Worktree 或无法访问的目录，默认保留以便人工核查。

专项测试：`uv run --locked python -m unittest tests.test_cleanup_artifacts`（或 `python -m unittest discover -s tests -p test_cleanup_artifacts.py`）。
