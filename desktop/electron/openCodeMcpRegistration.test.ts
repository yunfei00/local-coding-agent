import { expect, it, describe } from "vitest";
import path from "node:path";
import { isNativeMcpServerConfig } from "./openCodeSupervisor";

const local = {
  type: "local",
  command: ["node", "server.cjs"],
  environment: { TOKEN: "value" },
  timeout: { startup: 30000, catalog: 30000, execution: 30000 },
  codemode: false,
  pool: false,
};

describe("managed MCP registration payload", () => {
  it("accepts the exact shape the application builds", () => {
    expect(isNativeMcpServerConfig(local)).toBe(true);
    expect(isNativeMcpServerConfig({ ...local, cwd: path.resolve("/tmp/project") })).toBe(true);
    expect(isNativeMcpServerConfig({
      type: "remote", url: "https://example.invalid/mcp", headers: { Authorization: "Bearer x" },
      timeout: { startup: 1000 }, codemode: false, pool: false, oauth: false,
    })).toBe(true);
    expect(isNativeMcpServerConfig({
      type: "remote", url: "http://127.0.0.1:9000/mcp", timeout: { startup: 1000 }, codemode: false, pool: false, oauth: false,
    })).toBe(true);
  });

  it("rejects Code Mode, pooling, disabled, and unexpected fields", () => {
    expect(isNativeMcpServerConfig({ ...local, codemode: true })).toBe(false);
    expect(isNativeMcpServerConfig({ ...local, pool: true })).toBe(false);
    expect(isNativeMcpServerConfig({ ...local, disabled: true })).toBe(false);
    expect(isNativeMcpServerConfig({ ...local, protocol: "auto" })).toBe(false);
    expect(isNativeMcpServerConfig({ ...local, codemode: undefined })).toBe(false);
  });

  it("rejects shell-shaped commands and invalid timeouts", () => {
    expect(isNativeMcpServerConfig({ ...local, command: "node server.cjs" })).toBe(false);
    expect(isNativeMcpServerConfig({ ...local, command: [] })).toBe(false);
    expect(isNativeMcpServerConfig({ ...local, command: ["node", "a\0b"] })).toBe(false);
    expect(isNativeMcpServerConfig({ ...local, timeout: { startup: -1 } })).toBe(false);
    expect(isNativeMcpServerConfig({ ...local, timeout: { startup: 1.5 } })).toBe(false);
    expect(isNativeMcpServerConfig({ ...local, timeout: "30000" })).toBe(false);
  });

  it("rejects insecure or credentialed remote URLs and OAuth", () => {
    const remote = { type: "remote", url: "https://example.invalid/mcp", timeout: { startup: 1000 }, codemode: false, pool: false, oauth: false };
    expect(isNativeMcpServerConfig({ ...remote, url: "http://example.invalid/mcp" })).toBe(false);
    expect(isNativeMcpServerConfig({ ...remote, url: "http://192.168.1.9/mcp" })).toBe(false);
    expect(isNativeMcpServerConfig({ ...remote, url: "https://user:pw@example.invalid/mcp" })).toBe(false);
    expect(isNativeMcpServerConfig({ ...remote, oauth: { client_id: "x" } })).toBe(false);
    expect(isNativeMcpServerConfig({ ...remote, headers: { "bad header": "x" } })).toBe(false);
    expect(isNativeMcpServerConfig({ ...remote, headers: { Authorization: "a\nb" } })).toBe(false);
  });
});
