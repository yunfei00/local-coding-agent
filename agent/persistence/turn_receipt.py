"""Only terminal, non-content metadata belongs in conversation history."""
import re
from pathlib import PurePosixPath

from agent.core.project_files import private_name


def clean_receipt(value, secrets):
    if not isinstance(value, dict):
        return None
    secrets = tuple(s for s in secrets if isinstance(s,str) and len(s) >= 8)
    tools = []
    for tool in (value.get("tools") if isinstance(value.get("tools"), list) else [])[:256]:
        if not isinstance(tool, dict) or tool.get("status") not in ("completed","failed","cancelled"):
            continue
        name = tool.get("name")
        if not isinstance(name, str) or not re.fullmatch(r"[a-zA-Z0-9_.:-]{1,128}",name) or any(s in name for s in secrets):
            continue
        row = {"name":name,"status":tool["status"]}
        for key in ("exitCode","durationMs"):
            if type(tool.get(key)) is int and abs(tool[key]) <= 2**32:
                row[key] = tool[key]
        tools.append(row)
    changes = value.get("file_changes")
    files = []
    if isinstance(changes, dict) and isinstance(changes.get("files"), list):
        for file in changes["files"][:60]:
            if not isinstance(file,dict) or file.get("kind") not in ("added","modified","deleted"):
                continue
            name = file.get("path")
            if (not isinstance(name,str) or not 1 <= len(name) <= 512 or re.search(r"[\\:\x00-\x1f]",name)
                    or name.startswith("/") or any(part==".." or private_name(part) for part in PurePosixPath(name).parts)
                    or any(s in name for s in secrets)):
                continue
            files.append({"path":name,"kind":file["kind"]})
    receipt = {"tools":tools}
    task_id = value.get("task_id")
    if isinstance(task_id, str) and re.fullmatch(r"[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}", task_id):
        receipt["task_id"] = task_id
    if files:
        total = changes.get("total")
        receipt["file_changes"] = {"files":files, "limited":changes.get("limited") is True,
                                   "total":total if type(total) is int and len(files)<=total<=40000 else len(files)}
    if value.get("outcome") in ("turn.failed","turn.cancelled","turn.completed","unverified"):
        receipt["outcome"] = value["outcome"]
    return receipt if tools or files or "task_id" in receipt or receipt.get("outcome")=="unverified" else None
