# Local Coding Agent

面向 Windows x64 的本地工程助手。桌面使用 Electron、React 与 TypeScript，正式聊天和工具执行使用内置的 OpenCode v2.2.6。Python 后端提供项目、Settings、SQLite 历史与数据维护服务。

## 下载与使用

从 [GitHub Releases](https://github.com/yunfei00/local-coding-agent/releases/latest) 下载正式 Windows x64 Setup 或 Portable，并按 `SHA256SUMS.txt` 校验。应用本身随包携带 Python 数据服务和 OpenCode。项目所需的 Git、Python、Node.js 或 uv 按实际工程配置。

源码版本为 v2.3.0。[发布说明](docs/releases/v2.3.0.md) · [图片识别验收](docs/validation/v2.3.0-acceptance-report.md)

打开应用后，在左侧添加现有工程或创建工程，在 Settings 选择模型连接，然后从输入框开始聊天。升级时退出旧版，保留应用数据、模型配置和历史。后端启动异常时，可在输入区复制诊断、打开日志目录或重试数据服务。

在聊天框按 Ctrl+V 粘贴截图，或拖入、选择 PNG/JPEG 图片。输入框可预览、放大和逐张移除。已发送图片可在历史消息中查看。遇到未知模型时，可刷新能力，或在 Settings 用合成图进行显式视觉检测。纯文本模型会保留草稿并阻止含图发送。使用其他模型继续聊天时，可新建纯文本会话。[格式、大小和隐私说明](docs/releases/v2.3.0.md)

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
