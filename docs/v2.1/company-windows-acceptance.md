# 公司 Windows 真实本地模型验收

目标：在公司 Windows 电脑上，用真实 Ollama 模型完成 P1/P2/P3 的真实验收。
全部命令均真实存在，请按顺序执行；不要跳过失败项。

## 0. 前置

- Windows 10/11 x64，已安装 Node.js 22、`uv`、Git。
- Ollama 已在本机或局域网运行，且已拉取模型（示例 `gemma4:31b`）。
- 无需付费 API，无需外网（除首次拉取依赖外）。

## 1. 更新代码

```powershell
cd <你的仓库目录>
git fetch origin --prune
git switch feature/opencode-mcp
git pull --ff-only origin feature/opencode-mcp
git log -1 --oneline
```

## 2. 环境准备

```powershell
uv sync --locked
npm --prefix desktop ci --no-audit --no-fund
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\dev\prepare-opencode.ps1
```

`prepare-opencode.ps1` 会校验 SHA256，失败即中止，不要绕过。

## 3. 自动化验收（不含模型）

```powershell
npm --prefix desktop run typecheck
npm --prefix desktop run test
npm --prefix desktop run build
node .\scripts\validation\opencode\p1-skills-discovery.cjs
node .\scripts\validation\opencode\p2-mcp-native.cjs
node .\scripts\validation\opencode\p3-real-model.cjs --skip-model
```

期望：全部 PASS（`p3-real-model` 显示 PARTIAL 且模型项为 NOT_RUN 属正常）。

## 4. 真实模型验收（自动代为审批）

把地址和模型换成公司实际值。**不要写死 IP 到代码里**，只在本条命令中使用。

```powershell
node .\scripts\validation\opencode\p3-real-model.cjs `
  --base-url http://127.0.0.1:11434 `
  --model gemma4:31b
```

判定标准（全部来自 MCP 服务端独立日志，不看模型自称）：

- `P3-RM-05` 模型触发了至少一次 `mcp_` 审批；
- `P3-RM-06` 测试 MCP 服务实际收到 `add` 调用；
- `P3-RM-07` 参数 `a=17,b=25` 真实传递。

如模型较慢，可加 `--timeout 900`。

## 5. 人工界面验收（正式权限流程）

自动化脚本用官方接口代为审批；界面路径需要人工确认：

1. 启动源码版：`npm --prefix desktop run electron:dev`
2. 新建一个测试工程（空目录即可）。
3. 设置 → MCP 工具 → 新建服务：
   - 名称：`fixture`
   - 传输：stdio
   - 可执行程序：`node` 的绝对路径
   - 参数：`<仓库目录>\scripts\validation\opencode\mcp-fixture-server.cjs`
   - 环境变量：`{"LCA_MCP_FIXTURE_DIR":"C:\\Temp\\lca-mcp-fixture"}`
   - 勾选启用与授权
4. 保存 → 连接测试 → 应显示「已连接（本次测试）」。
5. 查看工具清单 → 应列出 `mcp_xxx_echo`、`mcp_xxx_add` 等。
6. 回到会话，选择本地模型，输入：
   「先读取工程里的文件，再调用 MCP 的 add 工具计算 17+25，最后告诉我结果。」
7. 观察：
   - 文件读取审批弹窗 → 允许；
   - MCP 工具审批弹窗 → 显示服务名、工具名、用途、参数摘要 → 允许；
   - 再次运行并把 MCP 审批点「拒绝」→ 任务不得写入或返回计算结果。
8. 把权限模式切到「只读」再执行同类任务 → MCP 工具必须被拒绝（不弹审批）。

## 6. 反馈材料

请把以下文件发回：

```
validation-reports\p3-real-model.md
validation-reports\p3-real-model.json
validation-reports\p2-mcp-native.md
validation-reports\p2-mcp-native.json
```

以及第 5 步的截图（审批弹窗、工具清单、只读模式拒绝提示）。

## 7. 常见问题

| 现象 | 处理 |
| --- | --- |
| `P3-RM-01` BLOCKED | 检查 `--base-url` 是否可达：浏览器打开 `http://<host>:11434/api/tags` |
| `P3-RM-02` FAIL | 模型名不匹配，先 `ollama list` 确认 |
| 审批一直不出现 | 模型不支持工具调用，换 `qwen3-coder:30b` 或 `gpt-oss:20b` 复测 |
| 工具清单为空 | 该服务未通过握手，看「连接测试」的具体错误 |
| 只读模式仍弹 MCP 审批 | 属缺陷，请记录并反馈 |

## 8. 结论口径

- 只有第 3、4、5 步全部通过，才能把真实模型项标记为 PASS；
- 未执行的项保持 NOT_RUN，不要改写为通过；
- 本阶段不合并 main、不打 Tag、不发布 v2.1.0。
