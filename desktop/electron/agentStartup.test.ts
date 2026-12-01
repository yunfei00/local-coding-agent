import { describe, expect, it } from "vitest";
import { parseAgentStartupFailure } from "./agentStartup";

describe("desktop data service startup failures", () => {
  it("presents a migration failure separately from model errors", () => {
    const failure = parseAgentStartupFailure('LCA_AGENT_STARTUP_ERROR {"stage":"migration","code":"MIGRATION_BACKUP_FAILED"}');
    expect(failure).toMatchObject({ stage: "备份或迁移数据库", code: "MIGRATION_BACKUP_FAILED" });
  });

  it("does not echo untrusted messages or unidentified fields", () => {
    const failure = parseAgentStartupFailure('LCA_AGENT_STARTUP_ERROR {"stage":"arbitrary","code":"SECRET_CANARY","message":"sensitive details"}');
    expect(failure?.code).toBe("INITIALIZATION_FAILED");
    expect(JSON.stringify(failure)).not.toMatch(/arbitrary|CANARY|sensitive/);
    expect(parseAgentStartupFailure("unstructured stderr")).toBeUndefined();
  });
});
