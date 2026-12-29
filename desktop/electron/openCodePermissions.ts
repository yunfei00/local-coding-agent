import { lstatSync, realpathSync, statSync } from "node:fs";
import path from "node:path";
import {SHELL_PERMISSION} from "./openCodeShellBroker";

export type OpenCodePermissionMode = "read_only" | "workspace" | "full_access";
export type OpenCodePermission = { action: string; resource: string; effect: "allow" | "ask" | "deny" };

export function productionPermissions(mode: OpenCodePermissionMode, mcpActions: readonly string[] = []): OpenCodePermission[] {
  const rule = (action: string, effect: OpenCodePermission["effect"]): OpenCodePermission =>
    ({ action, resource: "*", effect });
  const rules = [
    rule("*", "deny"),
    rule("shell", "deny"),
    rule("bash", "deny"),
    rule("external_directory", mode === "full_access" ? "ask" : "deny"),
    rule("skill", "ask"),
    ...["read", "glob", "grep"].map(action => rule(action, "ask")),
  ];
  if (mode === "workspace" || mode === "full_access") {
    rules.push(rule("edit", "ask"), rule(SHELL_PERMISSION, "allow"));
    for(const action of new Set(mcpActions)) {
      if(!/^mcp_[a-zA-Z0-9_-]+_[a-zA-Z0-9_-]+$/.test(action))throw new Error("Invalid native MCP action");
      rules.push(rule(action,"ask"));
    }
  }
  return rules;
}
function contains(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return relative === "" || (!path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(".." + path.sep));
}

const secretName = /^(?:\.git|\.ssh|\.env(?:\..*)?|\.npmrc|(?:provider|model|mcp)-secrets\.json|id_(?:rsa|ed25519))$/i;
function hasSensitiveSegment(candidate:string):boolean {
  return candidate.split(/[\\/]/).some(segment=>secretName.test(segment));
}
// Only concrete existing paths are accepted. The directory gate is separate
// from read/edit; approving it does not grant permission to native edit.
function safeExternalPath(project:string,resource:unknown,kind:"file"|"directory"):boolean {
  if(typeof resource!=="string" || !resource || resource.length>2000 || /[\0*?]/.test(resource))return false;
  if(resource.slice(path.parse(resource).root.length).includes(":"))return false;
  try {
    const candidate=path.resolve(project,resource);
    if(hasSensitiveSegment(candidate))return false;
    const canonical=realpathSync.native(candidate);
    if(hasSensitiveSegment(canonical))return false;
    const info=statSync(canonical);
    return kind==="file"?info.isFile():info.isDirectory();
  } catch{return false;}
}

export function isFullAccessReadResource(project:string,resource:unknown):boolean {
  return isScopedResource(project,resource)||safeExternalPath(project,resource,"file");
}

export function isExternalDirectoryBoundary(project:string,resource:unknown):boolean {
  if(typeof resource!=="string" || resource==="*")return false;
  // V2 native directory requests normally end in /* (or \\* on Windows).
  const directory=resource.replace(/([\\/])\*$/,"$1");
  return path.isAbsolute(directory)&&safeExternalPath(project,directory,"directory");
}

export function isScopedResource(project: string, resource: unknown): boolean {
  if (typeof resource !== "string" || !resource || resource.length > 2000 || /[\0*?]/.test(resource)) return false;
  if (resource.slice(path.parse(resource).root.length).includes(":")) return false;
  let candidate = path.resolve(project, resource);
  if (!contains(project, candidate)) return false;
  if (path.relative(project, candidate).split(path.sep).some(segment => secretName.test(segment))) return false;
  try {
    const root = realpathSync.native(project);
    for (;;) {
      try {
        const actual = realpathSync.native(candidate);
        return contains(root, actual) && !path.relative(root, actual).split(path.sep).some(segment => secretName.test(segment));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") return false;
        if (lstatSync(candidate, {throwIfNoEntry:false})?.isSymbolicLink()) return false;
        const parent = path.dirname(candidate);
        if (parent === candidate) return false;
        candidate = parent;
      }
    }
  } catch {
    return false;
  }
}
