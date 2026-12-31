# 插件市场与 GitHub 账号

## 安装技能

1. 在「插件 → 插件市场」点击「加载市场」。默认来源为 [openai/plugins](https://github.com/openai/plugins)，无需登录。也可以输入自己的公开仓库 `owner/repo`。仅打开本地插件页不会联网获取目录。
2. 搜索插件名或技能，点击「选择技能」。核对来源和提交，勾选需要的技能后确认安装。单次安装一组，最多 16 个技能、256 个文件、16 MiB。若已有同名插件，需要先停用并卸载旧副本。
3. 在「已安装」核对技能和风险后单独启用。启用影响后续工程聊天，工具仍遵循现有权限。停用和卸载不会改动市场仓库。只有确认来源可信时才启用第三方技能，技能中的指令和脚本可能影响模型行为。

市场只下载可独立使用的技能，不安装云端连接器、脚本钩子或 MCP 服务。需要在安装时完成第三方身份验证的条目会在「全部条目」显示限制。连接 GitHub 账号不会自动获得 Codex 云端 GitHub 插件、私有仓库访问或代用户写入的权限。

## 连接 GitHub

进入「插件 → 连接 GitHub」，选择一种方式。连接后可以从账号最近更新的 50 个公开仓库中选择市场来源。普通代码仓库需要先补充市场清单。

- **已登录 GitHub CLI**。应用在标准安装位置找到 `gh` 后显示此入口。经用户确认，仅调用 `gh api` 读取 github.com 账号名和公开仓库列表。应用不复制 CLI 令牌。更换 CLI 账号后需要重新连接。GitHub CLI 使用其自身的网络配置，市场下载仍使用应用的 GitHub 网络设置。
- **浏览器设备码**。应用维护者可[注册 GitHub OAuth App](https://github.com/settings/applications/new)，启用 Device Flow，启动桌面端前设置环境变量 `LCA_GITHUB_CLIENT_ID`，或在连接时输入受信任应用的公开 Client ID。此流程不使用回调地址接收令牌，不要填写 Client Secret、访问令牌或密码。点击「获取设备码 → 打开 GitHub」，核对 GitHub 域名、应用名和权限后由本人确认。详情见 [GitHub 设备授权](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/authorizing-oauth-apps#device-flow) 和 [OAuth 权限范围](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/scopes-for-oauth-apps)。

应用仅接受无额外作用域的 OAuth App 令牌。桌面主进程使用系统安全存储加密保存连接，令牌只用于 GitHub API。模型、插件、渲染器和原始文件下载均不接收令牌。账号面板的「断开连接」清除本机绑定，若需撤销 GitHub 端授权，使用「管理 GitHub 授权」。授权过期需重新连接。

## 自建公开市场

在仓库默认分支提交 `.agents/plugins/marketplace.json`，对应[仓库市场格式](https://developers.openai.com/plugins/build/plugins)中同仓库目录的子集。例如：

```json
{
  "name": "team-market",
  "plugins": [
    {"name": "review-kit", "source": {"source": "local", "path": "./plugins/review-kit"}}
  ]
}
```

在 `plugins/review-kit/.codex-plugin/plugin.json` 放置插件清单。

```json
{"name": "review-kit", "version": "1.0.0", "skills": "./skills/", "description": "本地评审助手"}
```

在 `plugins/review-kit/skills/review-guide/SKILL.md` 放置技能。

```markdown
---
name: review-guide
description: 汇总本轮验证证据
---
按已通过、失败、未运行列出实际验证记录。
```

插件标识必须匹配清单，技能标识必须匹配目录名。加载时锁定默认分支提交，再用文件树中的 Git 对象标识和字节数核对下载内容。拒绝跨仓库跳转、链接、路径穿越和不完整目录。校验通过只能证明文件与所选提交一致，仍需判断发布者是否可信。

## 验证

- `npm --prefix desktop run test -- electron/githubAccount.test.ts electron/pluginMarket.test.ts electron/pluginLibrary.test.ts electron/skillLibrary.test.ts` 验证设备码轮询、取消、限流、权限范围、账号切换及受管插件安装。
- 构建桌面后运行 `node scripts/validation/personal-workspace.cjs`，用隔离数据检查账号入口、非法来源拒绝和本地插件生命周期。
- 可选联网检查 `node scripts/validation/personal-workspace.cjs --public-market-only`。匿名访问公开市场，安装指定示例技能并核对默认停用，随后卸载。不调用模型，不授权真实账号。上游仓库内容变化可能影响这项检查。
