"""Deterministic scheduled website steps backed by the existing tool services."""

import hashlib
import json
from pathlib import Path

from jsonschema import validate

from agent.core.diagnostics import redact_text
from agent.mcp.client import MCPClientManager
from agent.tools.mcp import MCPToolAdapter
from agent.tools.scheduled_program import resolve_program, run_program


def mcp_target(runtime, project_id, server_id, fingerprint=None):
    server = runtime.settings.get(server_id)
    if not server or not server.enabled or not server.trusted or (
        server.scope != "global" and (server.scope != "project" or server.project_id != project_id)
    ):
        raise ValueError("MCP 服务未在当前工程授权")
    digest = hashlib.sha256(json.dumps(server.to_public_dict(), sort_keys=True).encode()).hexdigest()
    if fingerprint is not None and fingerprint != digest:
        raise ValueError("MCP 服务配置已变化，需要重新授权")
    return server, digest


async def execute_step(scheduler, runtime, run_id, context, artifact, exact_secrets):
    step = context["step"]
    project_id = context["project_id"]
    active = lambda: scheduler.active(run_id)
    previous = context.get("previous")
    condition = step.get("ifPreviousContains")
    if condition and (not previous or condition not in previous):
        return {"state": "succeeded", "output": "已跳过，前序输出未匹配授权条件"}
    output_reference = step.get("usePreviousOutput")
    if output_reference and not previous:
        raise ValueError("缺少已核验的前序输出")
    if step["kind"] == "program":
        run = scheduler.workflow_program(project_id, step["task"], step["revision"])
        root = Path(context["root"]).resolve(strict=True)
        file = Path(artifact).resolve(strict=True)
        if not file.is_relative_to(root) or file.name != "artifact-" + context["artifact"] + ".txt":
            raise ValueError("校验后的文件超出工程范围")
        command = resolve_program(run["options"], run["scope"])
        run["run_id"] = run_id
        timeouts = [value for value in (context["timeout"], run["timeout"]) if value > 0]
        run["timeout"] = min(timeouts) if timeouts else 0
        environment = {
            "LCA_WORKFLOW_ARTIFACT": str(file), "LCA_WORKFLOW_SHA256": context["artifact"],
        }
        if output_reference:
            environment["LCA_WORKFLOW_PREVIOUS_OUTPUT"] = previous[:4096]
        result = await run_program(run, active, workflow_environment=environment)
        result["command"] = command.cmd or command.argv
        result.pop("retryable", None)
        exact_secrets = (*exact_secrets, *run["options"]["env"].values())
    else:
        server, _ = mcp_target(runtime, project_id, step["server"], step["fingerprint"])
        config = server.to_client_config(secret_env=runtime.secret_env.get(server.id))
        exact_secrets = (*exact_secrets, *config.env.values())
        args = dict(step["arguments"])
        if output_reference:
            args[output_reference] = previous[:4096]
        arguments = json.dumps(args, ensure_ascii=False)
        if redact_text(arguments, exact_secrets=exact_secrets, max_chars=16384) != arguments:
            raise ValueError("只读 MCP 参数含受保护信息")
        client = MCPClientManager([config], max_output_chars=8_192)
        try:
            await client.connect(server.name)
            tools = await client.list_tools(server.name)
            descriptor = next((item for item in tools if item.name == step["tool"]), None)
            adapter = MCPToolAdapter(client, descriptor, trusted=True) if descriptor else None
            if not adapter or adapter.permission_metadata()["risk"] != "mcp_read_only":
                raise ValueError("该 MCP 工具未声明只读能力")
            validate(instance=args, schema=descriptor.input_schema)
            if not active():
                raise ValueError("工作流授权已撤销")
            mcp_target(runtime, project_id, step["server"], step["fingerprint"])
            data = await client.call_tool(server.name, descriptor.name, args)
            result = {"state": "failed" if data["is_error"] else "succeeded", "details": data}
        finally:
            await client.disconnect_all()
    # Redact data before returning it, and retain the outcome independently of output truncation.
    return {"state": result["state"], "output": redact_text(
        json.dumps(result, ensure_ascii=False), exact_secrets=exact_secrets, max_chars=16384
    )}
