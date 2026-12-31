# Local Coding Agent

面向 Windows x64 的本地工程助手。桌面使用 Electron、React 与 TypeScript，正式聊天和工具执行使用内置的 OpenCode v2.2.6。Python 后端提供项目、Settings、SQLite 历史与数据维护服务。

## 下载与使用

从 [GitHub Releases](https://github.com/yunfei00/local-coding-agent/releases/latest) 下载正式 Windows x64 Setup 或 Portable，并按 `SHA256SUMS.txt` 校验。应用本身随包携带 Python 数据服务和 OpenCode。项目所需的 Git、Python、Node.js 或 uv 按实际工程配置。

当前正式版为 v2.5.0。[正式版发布说明](docs/releases/v2.5.0.md) · [v2.5.1 专项验收](docs/validation/v2.5.1-acceptance-report.md)

打开应用后，在左侧添加现有工程或创建工程，在 Settings 选择模型连接，然后从输入框开始聊天。升级时退出旧版，保留应用数据、模型配置和历史。后端启动异常时，可在输入区复制诊断、打开日志目录或重试数据服务。

完全访问模式下，直接说“推送”即可授权 AI 按需创建本地提交，并将当前分支正常推送至已配置的 origin 同名分支。只想发布已有提交时说“只推送，不提交”。只在本地提交时说“请提交已暂存的改动，不要推送”。运行中也可以追加这些指令。工作区模式仍需确认，只读模式禁止写入。强推、删除、不同目标分支和无法核实的推送保留审批。

工程对话中的文件链接和变更清单支持右键打开所在文件夹、定位文件、复制路径或文件名。常用文档、图片可直接打开。安装包和脚本只在文件管理器中定位，不会自动运行。

同一轮对话中连续的终端命令默认合并显示，点击可查看各条命令和输出。浏览已授权的其他目录时，工作目录仍留在工程内，可以用 `Get-ChildItem -LiteralPath 'D:\资料' | Select-Object Name,Length,LastWriteTime` 列出内容。PowerShell 的输出排版与磁盘格式化使用不同的安全判断。

不关联工程时可用「新聊天」。已发送的对话会在本机加密保存，重启后从侧栏「聊天」继续。需要操作文件时，点聊天右上角的「添加到项目」并选择目标文件夹，原有问答会移入该项目的会话历史。未发送的草稿只带到输入框。

在聊天框按 Ctrl+V 粘贴截图，或拖入、选择 PNG/JPEG 图片。大图可自动缩放和编码，发过的图片可在历史消息中查看。视觉能力未知时，可刷新能力或在 Settings 使用合成图检测。需要切换含图历史会话的模型时，请新建会话。

任务中心支持本地提醒、程序和 OpenCode 智能任务。可从会话生成待确认草稿，也可从脚本工具结果进入任务编辑器。企业网络可在 Settings 的「网络与代理」配置代理、证书和更新路径。[操作说明](docs/releases/v2.4.0.md)

打开左侧「任务中心」可配置本地提醒及 OpenCode 只读检查，预览下次触发与查看记录。开启「关闭窗口后留在托盘」可后台运行。安装版还可选择登录自启。[任务中心使用与排障](docs/development/v2.2.0-task-scheduler-progress.md)

- [v2.1.0 发布说明](docs/releases/v2.1.0.md)
- [v2.1.0 历史验收](docs/validation/v2.1.0-acceptance-report.md)
- [更新记录](CHANGELOG.md)

## 源码开发

```powershell
uv sync --locked
npm.cmd --prefix desktop ci
npm run desktop:build
npm run dev
```

主要测试使用 `npm run agent:test`、`npm run desktop:test` 和 `npm run validate`。Windows 桌面产品回归运行 `node scripts/validation/desktop-smoke.cjs --product-ui` 和 `node scripts/validation/opencode/desktop-live.cjs --mock`。这些命令的实际检查范围及 Windows 构建流程见 [工程维护入口](docs/maintenance/index.md)。

早期计划、界面和模型的验收范围见 [README 历史档案](docs/archive/readme-through-v2.0.md)。
