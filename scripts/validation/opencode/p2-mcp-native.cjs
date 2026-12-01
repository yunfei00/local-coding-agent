#!/usr/bin/env node
/**
 * P2 native MCP acceptance against the real pinned OpenCode runtime.
 *
 * Proves, with independent evidence, that:
 *  - the managed registration route puts the fixture server online
 *  - the runtime itself performed MCP tool discovery (fixture call log)
 *  - a granted MCP action resolves to "ask" and an ungranted one to "deny"
 *  - read-only mode denies MCP actions even when a catalog exists
 *  - removing the server removes it from the runtime inventory
 *
 * No model is required: permission decisions come from the runtime's own
 * permission service, not from a language model.
 */
"use strict";

const { spawn } = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const repo = path.resolve(__dirname, "../../..");
const binary = process.env.LCA_OPENCODE_BINARY
  ? path.resolve(process.env.LCA_OPENCODE_BINARY)
  : path.join(repo, "build/opencode-runtime/opencode.exe");
const fixture = path.join(__dirname, "mcp-fixture-server.cjs");
const reportDir = path.join(repo, "validation-reports");
const reportJson = path.join(reportDir, "p2-mcp-native.json");
const reportMd = path.join(reportDir, "p2-mcp-native.md");

const results = [];
const startedAt = new Date().toISOString();

function record(id, name, expected, actual, ok, evidence) {
  results.push({
    id,
    name,
    expected,
    actual,
    status: ok ? "PASS" : "FAIL",
    evidence: evidence ?? null,
    at: new Date().toISOString(),
  });
  console.log(`${ok ? "PASS" : "FAIL"} ${id} ${name} :: ${actual}`);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function main() {
  if (process.platform !== "win32") {
    console.log("SKIP: native MCP acceptance requires the Windows OpenCode runtime");
    return 0;
  }
  if (!fs.existsSync(binary)) {
    console.log("SKIP: OpenCode runtime not staged at " + binary);
    return 0;
  }

  const work = fs.mkdtempSync(path.join(os.tmpdir(), "lca-p2-mcp-"));
  const project = path.join(work, "project");
  const fixtureDir = path.join(work, "fixture");
  const callLog = path.join(work, "calls.log");
  fs.mkdirSync(project, { recursive: true });
  fs.writeFileSync(path.join(project, "seed.txt"), "seed\n", "utf8");

  const password = crypto.randomBytes(24).toString("hex");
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
  });

  const child = spawn(binary, ["serve", "--hostname", "127.0.0.1", "--port", "0"], {
    cwd: project,
    env,
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stderr = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk) => { stderr = (stderr + chunk).slice(-8000); });

  const origin = await new Promise((resolve, reject) => {
    let buffer = "";
    const timer = setTimeout(() => reject(new Error("OpenCode readiness timeout")), 60000);
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      buffer = (buffer + chunk).slice(-4096);
      const match = buffer.match(/http:\/\/127\.0\.0\.1:(\d+)/);
      if (match) { clearTimeout(timer); resolve(match[0]); }
    });
    child.once("error", (error) => { clearTimeout(timer); reject(error); });
    child.once("close", () => { clearTimeout(timer); reject(new Error("OpenCode exited before readiness")); });
  });

  const auth = "Basic " + Buffer.from("opencode:" + password).toString("base64");
  const locationQuery = "?" + new URLSearchParams({ "location[directory]": project }).toString();
  const call = async (method, route, body) => {
    const response = await fetch(origin + route, {
      method,
      headers: { authorization: auth, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: "error",
      signal: AbortSignal.timeout(20000),
    });
    const text = await response.text();
    return { status: response.status, json: text ? JSON.parse(text) : undefined, text };
  };

  try {
    const info = await call("GET", "/api/info");
    record("P2-NATIVE-00", "runtime reachable", "HTTP 200 with version", `${info.status} ${info.json?.version ?? ""}`, info.status === 200 && info.json?.version === "2.2.6");

    const serverConfig = {
      type: "local",
      command: [process.execPath, fixture],
      environment: { LCA_MCP_FIXTURE_DIR: fixtureDir, LCA_MCP_CALL_LOG: callLog },
      timeout: { startup: 20000, catalog: 20000, execution: 20000 },
      codemode: false,
      pool: false,
    };
    const put = await call("PUT", "/api/experimental/mcp/mcp_fixture" + locationQuery, { config: serverConfig });
    record("P2-NATIVE-01", "managed MCP registration accepted", "HTTP 204", String(put.status), put.status === 204);

    let inventory = [];
    for (let attempt = 0; attempt < 40; attempt += 1) {
      const listed = await call("GET", "/api/mcp" + locationQuery);
      inventory = Array.isArray(listed.json?.data) ? listed.json.data : [];
      if (inventory.some((row) => row.name === "mcp_fixture" && row.status?.status === "connected")) break;
      await sleep(500);
    }
    const entry = inventory.find((row) => row.name === "mcp_fixture");
    record("P2-NATIVE-02", "fixture server connected natively", "status connected", JSON.stringify(entry?.status ?? null), entry?.status?.status === "connected", inventory);

    const log = fs.existsSync(callLog) ? fs.readFileSync(callLog, "utf8") : "";
    const toolsListCalls = log.split("\n").filter((line) => line.includes("__tools_list__")).length;
    record("P2-NATIVE-03", "runtime performed tools/list itself", ">=1 tools/list call", `${toolsListCalls} call(s)`, toolsListCalls >= 1);

    const resources = await call("GET", "/api/mcp/resource" + locationQuery);
    record("P2-NATIVE-04", "MCP resource catalog readable", "HTTP 200", String(resources.status), resources.status === 200);

    const created = await call("POST", "/api/session", {
      title: "p2-native",
      location: { directory: project },
      permissions: [
        { action: "*", resource: "*", effect: "deny" },
        { action: "mcp_fixture_echo", resource: "*", effect: "ask" },
      ],
    });
    const sessionId = created.json?.data?.id;
    record("P2-NATIVE-05", "session created with exact MCP action rule", "session id", String(sessionId ?? ""), typeof sessionId === "string", created.json?.data?.permissions);

    const probe = async (action) => {
      const response = await call("POST", "/api/session/" + encodeURIComponent(sessionId) + "/permission", {
        action,
        resources: ["*"],
      });
      const requestId = response.json?.data?.id;
      const effect = response.json?.data?.effect;
      if (requestId) {
        await call("POST", "/api/session/" + encodeURIComponent(sessionId) + "/permission/" + encodeURIComponent(requestId) + "/reply", { decision: "reject" }).catch(() => undefined);
      }
      return effect;
    };

    const grantedEffect = await probe("mcp_fixture_echo");
    record("P2-NATIVE-06", "granted MCP action reaches approval", "ask", String(grantedEffect), grantedEffect === "ask");

    const unknownEffect = await probe("mcp_fixture_write_fixture");
    record("P2-NATIVE-07", "ungranted MCP tool denied by native rules", "deny", String(unknownEffect), unknownEffect === "deny");

    const foreignEffect = await probe("mcp_unmanaged_tool");
    record("P2-NATIVE-08", "unregistered server action denied", "deny", String(foreignEffect), foreignEffect === "deny");

    const patched = await call("PATCH", "/api/session/" + encodeURIComponent(sessionId), {
      permissions: [
        { action: "*", resource: "*", effect: "deny" },
        { action: "read", resource: "*", effect: "ask" },
      ],
    });
    const readOnlyEffect = await probe("mcp_fixture_echo");
    record("P2-NATIVE-09", "read-only mode denies MCP actions", "deny", `${readOnlyEffect} (patch ${patched.status})`, patched.status >= 200 && patched.status < 300 && readOnlyEffect === "deny");

    // --- Streamable HTTP transport on a loopback server ---
    const httpFixture = spawn(process.execPath, [path.join(__dirname, "mcp-http-fixture-server.cjs")], {
      env: { ...process.env, LCA_MCP_CALL_LOG: callLog },
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const httpPort = await new Promise((resolve, reject) => {
      let buffer = "";
      const timer = setTimeout(() => reject(new Error("HTTP MCP fixture readiness timeout")), 15000);
      httpFixture.stdout.setEncoding("utf8");
      httpFixture.stdout.on("data", (chunk) => {
        buffer += chunk;
        const line = buffer.split("\n").find((item) => item.trim().startsWith("{"));
        if (!line) return;
        try {
          const parsed = JSON.parse(line);
          if (parsed.ready) { clearTimeout(timer); resolve(parsed.port); }
        } catch { /* wait for a complete line */ }
      });
      httpFixture.once("error", (error) => { clearTimeout(timer); reject(error); });
    });

    const httpPut = await call("PUT", "/api/experimental/mcp/mcp_http" + locationQuery, {
      config: {
        type: "remote",
        url: `http://127.0.0.1:${httpPort}/mcp`,
        headers: { Authorization: "Bearer fixture-token" },
        timeout: { startup: 15000, catalog: 15000, execution: 15000 },
        codemode: false,
        pool: false,
        oauth: false,
      },
    });
    record("P2-NATIVE-11", "loopback HTTP MCP registration accepted", "HTTP 204", String(httpPut.status), httpPut.status === 204);

    let httpEntry;
    for (let attempt = 0; attempt < 40; attempt += 1) {
      const listed = await call("GET", "/api/mcp" + locationQuery);
      httpEntry = (listed.json?.data ?? []).find((row) => row.name === "mcp_http");
      if (httpEntry?.status?.status === "connected") break;
      await sleep(500);
    }
    record("P2-NATIVE-12", "HTTP MCP server connected natively", "status connected", JSON.stringify(httpEntry?.status ?? null), httpEntry?.status?.status === "connected");

    const httpSession = await call("POST", "/api/session", {
      title: "p2-native-http",
      location: { directory: project },
      permissions: [
        { action: "*", resource: "*", effect: "deny" },
        { action: "mcp_http_echo", resource: "*", effect: "ask" },
      ],
    });
    const httpSessionId = httpSession.json?.data?.id;
    const httpProbe = async (action) => {
      const response = await call("POST", "/api/session/" + encodeURIComponent(httpSessionId) + "/permission", { action, resources: ["*"] });
      const requestId = response.json?.data?.id;
      const effect = response.json?.data?.effect;
      if (requestId) {
        await call("POST", "/api/session/" + encodeURIComponent(httpSessionId) + "/permission/" + encodeURIComponent(requestId) + "/reply", { decision: "reject" }).catch(() => undefined);
      }
      return effect;
    };
    const httpGranted = await httpProbe("mcp_http_echo");
    const httpDenied = await httpProbe("mcp_http_add");
    record("P2-NATIVE-13", "HTTP MCP action permission closed loop", "ask/deny", `${httpGranted}/${httpDenied}`, httpGranted === "ask" && httpDenied === "deny");

    const httpLog = fs.existsSync(callLog) ? fs.readFileSync(callLog, "utf8") : "";
    record("P2-NATIVE-14", "runtime discovered HTTP tools itself", ">=1 tools/list", String((httpLog.match(/"tools\/list"/g) ?? []).length), (httpLog.match(/"tools\/list"/g) ?? []).length >= 1);

    await call("DELETE", "/api/experimental/mcp/mcp_http" + locationQuery).catch(() => undefined);
    httpFixture.kill();
    await sleep(300);

    const removed = await call("DELETE", "/api/experimental/mcp/mcp_fixture" + locationQuery);    await sleep(500);
    const after = await call("GET", "/api/mcp" + locationQuery);
    const stillListed = (after.json?.data ?? []).some((row) => row.name === "mcp_fixture");
    record("P2-NATIVE-10", "server removal clears native inventory", "not listed", stillListed ? "listed" : "removed", removed.status === 204 && !stillListed);
  } catch (error) {
    record("P2-NATIVE-ERR", "native MCP acceptance aborted", "no exception", error.message, false, stderr.slice(-2000));
  } finally {
    await new Promise((resolve) => {
      const killer = spawn(path.join(process.env.SystemRoot || "C:\\Windows", "System32", "taskkill.exe"), ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
      killer.once("close", resolve);
      killer.once("error", resolve);
      setTimeout(resolve, 8000);
    });
    try { fs.rmSync(work, { recursive: true, force: true }); } catch { /* best effort */ }
  }

  return 0;
}

function writeReports() {
  const failed = results.filter((row) => row.status !== "PASS");
  const status = failed.length === 0 ? "PASS" : "FAIL";
  fs.mkdirSync(reportDir, { recursive: true });
  fs.writeFileSync(reportJson, JSON.stringify({
    suite: "p2-mcp-native",
    status,
    opencode_version: "2.2.6",
    model: "none (permission-service only)",
    started_at: startedAt,
    finished_at: new Date().toISOString(),
    platform: `${process.platform}-${process.arch}`,
    node: process.version,
    results,
  }, null, 2), "utf8");
  const lines = [
    "# P2 原生 MCP 自动化验收",
    "",
    `- 结果：**${status}**`,
    `- 平台：${process.platform}-${process.arch}`,
    `- OpenCode：2.2.6`,
    `- 模型：未使用（仅校验原生权限服务）`,
    `- 开始：${startedAt}`,
    `- 结束：${new Date().toISOString()}`,
    "",
    "| 用例 | 名称 | 预期 | 实际 | 状态 |",
    "| --- | --- | --- | --- | --- |",
    ...results.map((row) => `| ${row.id} | ${row.name} | ${row.expected} | ${String(row.actual).replace(/\|/g, "\\|")} | ${row.status} |`),
    "",
    "> 本套件不使用语言模型。MCP 工具的真实调用与审批流程由产品级 Mock 模型用例覆盖；真实本地模型验收见 docs/v2.1/company-windows-acceptance.md。",
  ];
  fs.writeFileSync(reportMd, lines.join("\n"), "utf8");
  console.log(`\n${status}: ${results.length} checks -> ${reportJson}`);
}

main()
  .then((code) => { writeReports(); process.exit(code); })
  .catch((error) => {
    record("P2-NATIVE-FATAL", "suite crashed", "no exception", error.message, false);
    writeReports();
    process.exit(1);
  });
