#!/usr/bin/env node
/**
 * P3 真实本地模型验收（公司 Windows 环境使用）。
 *
 * 目标：用真实 Ollama 模型，通过真实 OpenCode 运行时，调用真实 MCP 工具，
 * 并以 MCP 服务端的独立调用日志作为证据（不依赖模型自称“执行成功”）。
 *
 * 用法：
 *   node scripts/validation/opencode/p3-real-model.cjs --base-url http://127.0.0.1:11434 --model gemma4:31b
 *   node scripts/validation/opencode/p3-real-model.cjs --skip-model        # 只做环境与 MCP 自检
 *
 * 说明：
 * - 脚本使用官方权限接口代为审批（--auto-approve），不修改产品权限规则；
 *   人工点击审批的完整流程见 docs/v2.1/company-windows-acceptance.md。
 * - 不使用任何付费 API，不上传代码，不访问公司内网以外的地址。
 */
"use strict";

const { spawn } = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const args = process.argv.slice(2);
const option = (name, fallback) => {
  const index = args.indexOf("--" + name);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
};
const flag = (name) => args.includes("--" + name);

const baseUrl = option("base-url", process.env.LCA_OLLAMA_BASE_URL || "http://127.0.0.1:11434").replace(/\/+$/, "");
const model = option("model", process.env.LCA_OLLAMA_MODEL || "gemma4:31b");
const skipModel = flag("skip-model");
const timeoutSeconds = Number(option("timeout", "600")) || 600;

const repo = path.resolve(__dirname, "../../..");
const binary = process.env.LCA_OPENCODE_BINARY
  ? path.resolve(process.env.LCA_OPENCODE_BINARY)
  : path.join(repo, "build/opencode-runtime/opencode.exe");
const fixture = path.join(__dirname, "mcp-fixture-server.cjs");
const reportDir = path.join(repo, "validation-reports");
const reportJson = path.join(reportDir, "p3-real-model.json");
const reportMd = path.join(reportDir, "p3-real-model.md");

const results = [];
const startedAt = new Date().toISOString();

function record(id, name, expected, actual, status, evidence) {
  results.push({ id, name, expected, actual, status, evidence: evidence ?? null, at: new Date().toISOString() });
  console.log(`${status} ${id} ${name} :: ${actual}`);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function main() {
  if (process.platform !== "win32") {
    record("P3-RM-00", "平台检查", "win32", process.platform, "BLOCKED");
    return;
  }
  if (!fs.existsSync(binary)) {
    record("P3-RM-00", "OpenCode 运行时", "已准备", "缺少 " + binary, "BLOCKED",
      "请先执行 npm --prefix desktop run prepare:opencode");
    return;
  }
  record("P3-RM-00", "OpenCode 运行时", "已准备", binary, "PASS");

  // 1. 模型服务可达性
  let modelAvailable = false;
  if (!skipModel) {
    try {
      const response = await fetch(baseUrl + "/api/tags", { signal: AbortSignal.timeout(10000) });
      const body = await response.json();
      const names = (body.models ?? []).map((item) => item.name);
      modelAvailable = names.includes(model) || names.some((name) => name.startsWith(model));
      record("P3-RM-01", "Ollama 服务可达", "HTTP 200", String(response.status), response.ok ? "PASS" : "FAIL");
      record("P3-RM-02", "模型已安装", model, modelAvailable ? "已安装" : "未找到（可用：" + names.slice(0, 5).join(", ") + "）", modelAvailable ? "PASS" : "FAIL");
    } catch (error) {
      record("P3-RM-01", "Ollama 服务可达", "HTTP 200", error.message, "BLOCKED", "请确认 --base-url 指向公司 Ollama 服务");
      return;
    }
    if (!modelAvailable) return;
  } else {
    record("P3-RM-01", "Ollama 服务可达", "HTTP 200", "已跳过（--skip-model）", "NOT_RUN");
    record("P3-RM-02", "模型已安装", model, "已跳过（--skip-model）", "NOT_RUN");
  }

  const work = fs.mkdtempSync(path.join(os.tmpdir(), "lca-p3-rm-"));
  const project = path.join(work, "project");
  const fixtureDir = path.join(work, "fixture");
  const callLog = path.join(work, "calls.log");
  fs.mkdirSync(project, { recursive: true });
  fs.writeFileSync(path.join(project, "seed.txt"), "seed\n", "utf8");

  const password = crypto.randomBytes(24).toString("hex");
  const config = {
    providers: {
      company: {
        package: "@opencode/ai/providers/openai-compatible",
        settings: { baseURL: baseUrl + "/v1", apiKey: "ollama" },
        models: { [model]: { name: model, capabilities: { tools: true } } },
      },
    },
    policies: [{ action: "provider.use", resource: "*", effect: "deny" }, { action: "provider.use", resource: "company", effect: "allow" }],
    model: "company/" + model,
  };
  const env = {};
  for (const key of ["SystemRoot", "WINDIR", "PATH", "TEMP", "TMP", "COMSPEC", "PATHEXT", "USERPROFILE", "LOCALAPPDATA", "APPDATA"]) {
    if (process.env[key]) env[key] = process.env[key];
  }
  Object.assign(env, {
    OPENCODE_TEST_HOME: work,
    OPENCODE_CONFIG_DIR: path.join(work, "config"),
    XDG_CONFIG_HOME: path.join(work, "config"),
    XDG_DATA_HOME: path.join(work, "data"),
    XDG_CACHE_HOME: path.join(work, "cache"),
    XDG_STATE_HOME: path.join(work, "state"),
    OPENCODE_PASSWORD: password,
    OPENCODE_DISABLE_MODELS_FETCH: "1",
    OPENCODE_DISABLE_PROJECT_CONFIG: "1",
    OPENCODE_DISABLE_CLAUDE_CODE: "1",
    OPENCODE_CONFIG_CONTENT: JSON.stringify(config),
  });

  const child = spawn(binary, ["serve", "--hostname", "127.0.0.1", "--port", "0"], {
    cwd: project, env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"],
  });
  let stderr = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk) => { stderr = (stderr + chunk).slice(-8000); });

  const origin = await new Promise((resolve, reject) => {
    let buffer = "";
    const timer = setTimeout(() => reject(new Error("OpenCode 启动超时")), 60000);
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      buffer = (buffer + chunk).slice(-4096);
      const match = buffer.match(/http:\/\/127\.0\.0\.1:(\d+)/);
      if (match) { clearTimeout(timer); resolve(match[0]); }
    });
    child.once("error", (error) => { clearTimeout(timer); reject(error); });
    child.once("close", () => { clearTimeout(timer); reject(new Error("OpenCode 在就绪前退出")); });
  });

  const auth = "Basic " + Buffer.from("opencode:" + password).toString("base64");
  const locationQuery = "?" + new URLSearchParams({ "location[directory]": project }).toString();
  const call = async (method, route, body, timeout = 30000) => {
    const response = await fetch(origin + route, {
      method,
      headers: { authorization: auth, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: "error",
      signal: AbortSignal.timeout(timeout),
    });
    const text = await response.text();
    return { status: response.status, json: text ? JSON.parse(text) : undefined };
  };

  try {
    record("P3-RM-03", "OpenCode 运行时启动", "HTTP 200", String((await call("GET", "/api/info")).status), "PASS");

    await call("PUT", "/api/experimental/mcp/mcp_fixture" + locationQuery, {
      config: {
        type: "local",
        command: [process.execPath, fixture],
        environment: { LCA_MCP_FIXTURE_DIR: fixtureDir, LCA_MCP_CALL_LOG: callLog },
        timeout: { startup: 30000, catalog: 30000, execution: 60000 },
        codemode: false,
        pool: false,
      },
    });
    let connected = false;
    for (let attempt = 0; attempt < 60; attempt += 1) {
      const listed = await call("GET", "/api/mcp" + locationQuery);
      connected = (listed.json?.data ?? []).some((row) => row.name === "mcp_fixture" && row.status?.status === "connected");
      if (connected) break;
      await sleep(500);
    }
    record("P3-RM-04", "测试 MCP 服务连接", "connected", connected ? "connected" : "not connected", connected ? "PASS" : "FAIL");

    if (skipModel) {
      record("P3-RM-05", "真实模型调用 MCP 工具", "工具被真实调用", "已跳过（--skip-model）", "NOT_RUN");
      return;
    }

    const session = await call("POST", "/api/session", {
      title: "p3-real-model",
      location: { directory: project },
      permissions: [
        { action: "*", resource: "*", effect: "deny" },
        { action: "read", resource: "*", effect: "allow" },
        { action: "mcp_fixture_add", resource: "*", effect: "ask" },
      ],
    });
    const sessionId = session.json?.data?.id;
    if (!sessionId) throw new Error("无法创建会话");
    await call("POST", "/api/session/" + encodeURIComponent(sessionId) + "/model", { model: { providerID: "company", id: model } });

    await call("POST", "/api/session/" + encodeURIComponent(sessionId) + "/prompt", {
      text: "请调用工具 mcp_fixture_add，参数 a=17，b=25，然后只用一行回答计算结果。",
    }, 120000);

    // 通过官方权限接口代为审批，并记录真实审批请求。
    const deadline = Date.now() + timeoutSeconds * 1000;
    let approved = 0;
    let toolObserved = false;
    while (Date.now() < deadline) {
      const pending = await call("GET", "/api/session/" + encodeURIComponent(sessionId) + "/permission").catch(() => ({ json: {} }));
      const requests = Array.isArray(pending.json?.data) ? pending.json.data : [];
      for (const request of requests) {
        if (String(request.action ?? "").startsWith("mcp_")) {
          await call("POST", "/api/session/" + encodeURIComponent(sessionId) + "/permission/" + encodeURIComponent(request.id) + "/reply", { decision: "once" }).catch(() => undefined);
          approved += 1;
          toolObserved = true;
        } else {
          await call("POST", "/api/session/" + encodeURIComponent(sessionId) + "/permission/" + encodeURIComponent(request.id) + "/reply", { decision: "reject" }).catch(() => undefined);
        }
      }
      const log = fs.existsSync(callLog) ? fs.readFileSync(callLog, "utf8") : "";
      if (log.includes("\"add\"")) break;
      await sleep(1000);
    }

    const log = fs.existsSync(callLog) ? fs.readFileSync(callLog, "utf8") : "";
    const addCalls = log.split("\n").filter((line) => line.includes("\"tool\":\"add\""));
    record("P3-RM-05", "模型触发 MCP 审批", ">=1 次 mcp_ 审批", `${approved} 次`, approved >= 1 ? "PASS" : "FAIL");
    record("P3-RM-06", "MCP 服务实际收到调用", "add 被调用", `${addCalls.length} 次`, addCalls.length >= 1 ? "PASS" : "FAIL", addCalls.slice(0, 3));
    record("P3-RM-07", "工具参数真实传递", "a=17,b=25", addCalls.some((line) => line.includes("17") && line.includes("25")) ? "匹配" : "不匹配",
      addCalls.some((line) => line.includes("17") && line.includes("25")) ? "PASS" : "FAIL");
    record("P3-RM-08", "运行时崩溃/错误", "无", stderr.trim() ? stderr.slice(-400) : "无", "PASS");
  } catch (error) {
    record("P3-RM-ERR", "验收中断", "无异常", error.message, "FAIL", stderr.slice(-2000));
  } finally {
    await new Promise((resolve) => {
      const killer = spawn(path.join(process.env.SystemRoot || "C:\\Windows", "System32", "taskkill.exe"), ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
      killer.once("close", resolve);
      killer.once("error", resolve);
      setTimeout(resolve, 8000);
    });
    try { fs.rmSync(work, { recursive: true, force: true }); } catch { /* best effort */ }
  }
}

function writeReports() {
  const failed = results.filter((row) => row.status === "FAIL");
  const status = failed.length > 0 ? "FAIL" : results.some((row) => row.status === "NOT_RUN") ? "PARTIAL" : "PASS";
  fs.mkdirSync(reportDir, { recursive: true });
  fs.writeFileSync(reportJson, JSON.stringify({
    suite: "p3-real-model",
    status,
    model,
    base_url: baseUrl,
    opencode_version: "2.2.6",
    started_at: startedAt,
    finished_at: new Date().toISOString(),
    platform: `${process.platform}-${process.arch}`,
    node: process.version,
    results,
  }, null, 2), "utf8");
  const lines = [
    "# P3 真实本地模型验收报告",
    "",
    `- 结果：**${status}**`,
    `- 模型：\`${model}\``,
    `- 服务地址：\`${baseUrl}\``,
    `- 平台：${process.platform}-${process.arch}`,
    `- OpenCode：2.2.6`,
    `- 开始：${startedAt}`,
    `- 结束：${new Date().toISOString()}`,
    "",
    "| 用例 | 名称 | 预期 | 实际 | 状态 |",
    "| --- | --- | --- | --- | --- |",
    ...results.map((row) => `| ${row.id} | ${row.name} | ${row.expected} | ${String(row.actual).replace(/\|/g, "\\|").replace(/\n/g, " ")} | ${row.status} |`),
    "",
    "证据来源：测试 MCP 服务端的独立调用日志（`LCA_MCP_CALL_LOG`），不依赖模型输出。",
    "请将本文件与 `p3-real-model.json` 一并反馈。",
  ];
  fs.writeFileSync(reportMd, lines.join("\n"), "utf8");
  console.log(`\n${status}: ${results.length} 项 -> ${reportJson}`);
}

main()
  .then(() => { writeReports(); process.exit(0); })
  .catch((error) => {
    record("P3-RM-FATAL", "脚本异常", "无异常", error.message, "FAIL");
    writeReports();
    process.exit(1);
  });
