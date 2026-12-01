#!/usr/bin/env node
// Deterministic Streamable HTTP MCP server for native integration tests.
// Listens on 127.0.0.1 only and never touches real user data.
"use strict";

const http = require("node:http");
const fs = require("node:fs");
const crypto = require("node:crypto");

const PORT = Number(process.env.LCA_MCP_HTTP_PORT || 0);
const CALL_LOG = process.env.LCA_MCP_CALL_LOG ? require("node:path").resolve(process.env.LCA_MCP_CALL_LOG) : "";
const SESSION_ID = "sess_" + crypto.randomBytes(8).toString("hex");

function record(event) {
  if (!CALL_LOG) return;
  fs.appendFileSync(CALL_LOG, JSON.stringify({ event, at: new Date().toISOString() }) + "\n", "utf8");
}

const TOOLS = [
  {
    name: "echo",
    description: "Echo back the provided text over HTTP.",
    inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"], additionalProperties: false },
  },
  {
    name: "add",
    description: "Add two numbers over HTTP.",
    inputSchema: { type: "object", properties: { a: { type: "number" }, b: { type: "number" } }, required: ["a", "b"], additionalProperties: false },
  },
];

function reply(response, payload, status = 200) {
  const body = JSON.stringify(payload);
  response.writeHead(status, {
    "content-type": "application/json",
    "content-length": Buffer.byteLength(body),
    "mcp-session-id": SESSION_ID,
  });
  response.end(body);
}

const server = http.createServer((request, response) => {
  if (request.method !== "POST") {
    response.writeHead(405).end();
    return;
  }
  let raw = "";
  request.setEncoding("utf8");
  request.on("data", (chunk) => { raw = (raw + chunk).slice(0, 1_000_000); });
  request.on("end", () => {
    let message;
    try { message = JSON.parse(raw); } catch {
      response.writeHead(400).end();
      return;
    }
    if (message.id === undefined) {
      // Notification: acknowledge without a body.
      response.writeHead(202, { "mcp-session-id": SESSION_ID }).end();
      return;
    }
    switch (message.method) {
      case "initialize":
        record("initialize");
        return reply(response, {
          jsonrpc: "2.0",
          id: message.id,
          result: {
            protocolVersion: message.params?.protocolVersion ?? "2025-06-18",
            capabilities: { tools: { listChanged: false } },
            serverInfo: { name: "lca-http-fixture", version: "1.0.0" },
          },
        });
      case "tools/list":
        record("tools/list");
        return reply(response, { jsonrpc: "2.0", id: message.id, result: { tools: TOOLS } });
      case "tools/call":
        record("tools/call:" + String(message.params?.name ?? ""));
        if (message.params?.name === "echo") {
          return reply(response, {
            jsonrpc: "2.0", id: message.id,
            result: { content: [{ type: "text", text: String(message.params?.arguments?.text ?? "") }] },
          });
        }
        if (message.params?.name === "add") {
          const a = Number(message.params?.arguments?.a);
          const b = Number(message.params?.arguments?.b);
          return reply(response, {
            jsonrpc: "2.0", id: message.id,
            result: { content: [{ type: "text", text: String(a + b) }] },
          });
        }
        return reply(response, { jsonrpc: "2.0", id: message.id, error: { code: -32602, message: "unknown tool" } });
      default:
        return reply(response, { jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "method not found" } });
    }
  });
});

server.listen(PORT, "127.0.0.1", () => {
  const address = server.address();
  process.stdout.write(JSON.stringify({ ready: true, port: address.port, session: SESSION_ID }) + "\n");
});

for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => server.close(() => process.exit(0)));
