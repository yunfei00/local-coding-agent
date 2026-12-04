#!/usr/bin/env node
// Deterministic stdio MCP server used by native integration tests.
// It never touches real user data: every write is confined to LCA_MCP_FIXTURE_DIR.
"use strict";

const fs = require("node:fs");
const path = require("node:path");

const FIXTURE_DIR = process.env.LCA_MCP_FIXTURE_DIR ? path.resolve(process.env.LCA_MCP_FIXTURE_DIR) : "";
const CALL_LOG = process.env.LCA_MCP_CALL_LOG ? path.resolve(process.env.LCA_MCP_CALL_LOG) : "";

function recordCall(tool, args) {
  if (!CALL_LOG) return;
  const line = JSON.stringify({ tool, args, at: new Date().toISOString() }) + "\n";
  fs.appendFileSync(CALL_LOG, line, "utf8");
}
function assertFixtureDir() {
  if (!FIXTURE_DIR) throw new Error("LCA_MCP_FIXTURE_DIR is not configured");
  fs.mkdirSync(FIXTURE_DIR, { recursive: true });
  return FIXTURE_DIR;
}

const TOOLS = [
  {
    name: "echo",
    description: "Echo back the provided text.",
    annotations: {readOnlyHint: true, destructiveHint: false, openWorldHint: false},
    inputSchema: {
      type: "object",
      properties: { text: { type: "string", description: "Text to echo" } },
      required: ["text"],
      additionalProperties: false,
    },
  },
  {
    name: "add",
    description: "Add two numbers and return the sum.",
    inputSchema: {
      type: "object",
      properties: { a: { type: "number" }, b: { type: "number" } },
      required: ["a", "b"],
      additionalProperties: false,
    },
  },
  {
    name: "write_fixture",
    description: "Write a file inside the isolated fixture directory.",
    inputSchema: {
      type: "object",
      properties: { name: { type: "string" }, content: { type: "string" } },
      required: ["name", "content"],
      additionalProperties: false,
    },
  },
  {
    name: "slow.operation",
    description: "Sleep for the requested duration to exercise timeouts and cancellation.",
    inputSchema: {
      type: "object",
      properties: { ms: { type: "number" } },
      required: ["ms"],
      additionalProperties: false,
    },
  },
  {
    name: "failing_operation",
    description: "Always fails with an explicit tool error.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
];

function text(value) {
  return { content: [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value) }] };
}

function callTool(name, args) {
  switch (name) {
    case "echo":
      return text(String(args.text ?? ""));
    case "add": {
      const a = Number(args.a);
      const b = Number(args.b);
      if (!Number.isFinite(a) || !Number.isFinite(b)) throw new Error("add requires finite numbers");
      return text(String(a + b));
    }
    case "write_fixture": {
      const dir = assertFixtureDir();
      const raw = String(args.name ?? "");
      const target = path.resolve(dir, raw);
      if (!raw || path.relative(dir, target).startsWith("..") || path.isAbsolute(raw)) {
        throw new Error("write_fixture refuses paths outside the fixture directory");
      }
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, String(args.content ?? ""), "utf8");
      return text({ written: path.relative(dir, target) });
    }
    case "slow.operation": {
      const ms = Math.max(0, Math.min(120000, Number(args.ms) || 0));
      return new Promise((resolve) => setTimeout(() => resolve(text("slept " + ms)), ms));
    }
    case "failing_operation":
      return { isError: true, content: [{ type: "text", text: "fixture failure by design" }] };
    default:
      throw new Error("unknown tool: " + name);
  }
}

let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let index;
  while ((index = buffer.indexOf("\n")) >= 0) {
    const line = buffer.slice(0, index).trim();
    buffer = buffer.slice(index + 1);
    if (line) handle(line);
  }
});

function send(message) {
  process.stdout.write(JSON.stringify(message) + "\n");
}

async function handle(line) {
  let request;
  try {
    request = JSON.parse(line);
  } catch {
    return;
  }
  if (!request || typeof request.method !== "string") return;
  if (request.id === undefined) return; // notification
  const reply = (result) => send({ jsonrpc: "2.0", id: request.id, result });
  const fail = (code, message) => send({ jsonrpc: "2.0", id: request.id, error: { code, message } });
  try {
    switch (request.method) {
      case "initialize":
        return reply({
          protocolVersion: request.params?.protocolVersion ?? "2025-06-18",
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: "lca-fixture", version: "1.0.0" },
        });
      case "ping":
        return reply({});
      case "tools/list":
        recordCall("__tools_list__", {});
        return reply({ tools: TOOLS });
      case "resources/list":
        return reply({ resources: [] });
      case "prompts/list":
        return reply({ prompts: [] });
      case "tools/call": {
        const name = String(request.params?.name ?? "");
        const args = request.params?.arguments ?? {};
        recordCall(name, args);
        try {
          const result = await callTool(name, args);
          return reply(result);
        } catch (error) {
          return reply({ isError: true, content: [{ type: "text", text: String(error.message || error) }] });
        }
      }
      default:
        return fail(-32601, "method not found: " + request.method);
    }
  } catch (error) {
    return fail(-32603, String(error.message || error));
  }
}
