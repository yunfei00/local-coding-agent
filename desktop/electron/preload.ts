import type { ImageMime } from "./visionInput";
import { contextBridge, ipcRenderer } from "electron";

type AgentEventHandler = (event: unknown) => void;

contextBridge.exposeInMainWorld("localAgent", {
  personalData:(area:string,revision?:string,content?:string)=>ipcRenderer.invoke("personal:data",area,revision,content),
  plugins:(action:string,name?:string)=>ipcRenderer.invoke("personal:plugins",action,name),
  github:(action:string,value?:string)=>ipcRenderer.invoke("personal:github",action,value),
  market:(repo:string)=>ipcRenderer.invoke("personal:market",repo),
  installMarket:(choice:unknown)=>ipcRenderer.invoke("personal:market-install",choice),
  personalChat:(id:string,profile:string,prompt:string)=>ipcRenderer.invoke("personal:chat",id,profile,prompt),
  cancelPersonal:(id:string)=>ipcRenderer.invoke("personal:cancel",id),
  onPersonalText:(callback:(id:string,text:string)=>void)=>{
    const listener=(_e:unknown,id:string,text:string)=>callback(id,text);
    ipcRenderer.on("personal:text",listener);
    return ()=>{ipcRenderer.removeListener("personal:text",listener);};
  },
  openTerminal:(id:string,project:string,cols:number,rows:number)=>ipcRenderer.invoke("terminal:open",id,project,cols,rows),
  terminalControl:(id:string,op:string,value?:string|number,rows?:number)=>ipcRenderer.invoke("terminal:control",id,op,value,rows),
  onTerminalOutput:(callback:(id:string,data:string,exit?:number)=>void)=>{
    const handler=(_event:unknown,id:string,data:string,exit?:number)=>callback(id,data,exit);
    ipcRenderer.on("terminal:output",handler);
    return ()=>{ipcRenderer.removeListener("terminal:output",handler);};
  },
  computerAvailable:process.argv.includes("--lca-computer-use"),
  computerJobsAvailable:process.argv.includes("--lca-computer-jobs"),
  computerStart:(model:string,task:string)=>ipcRenderer.invoke("computer:start",model,task),
  computerReply:(reply:Record<string,unknown>)=>ipcRenderer.invoke("computer:reply",reply),
  computerStop:()=>ipcRenderer.invoke("computer:stop"),
  computerProgress:(callback:(line:string)=>void)=>{
    const handler=(_event:unknown,line:string)=>callback(line);
    ipcRenderer.on("computer:progress",handler);
    return ()=>{ipcRenderer.removeListener("computer:progress",handler);};
  },
  scheduler: (operation:string,payload:Record<string,unknown>={}) => ipcRenderer.invoke("scheduler:action", operation,payload),
  websiteCredential:(operation:string,payload:Record<string,unknown>={})=>ipcRenderer.invoke("agent:website-credential",operation,payload),
  auditSkill:(name:string,scope?:string)=>ipcRenderer.invoke("agent:skills-audit",name,scope),
  installSkillZip:(name:string,scope:string)=>ipcRenderer.invoke("agent:skills-zip",name,scope),
  installGitHubSkill:(name:string,repo:string,revision:string,scope:string)=>ipcRenderer.invoke("agent:skills-github",name,repo,revision,scope),
  listBuiltinSkills:()=>ipcRenderer.invoke("agent:skills-builtins"),
  installBuiltinSkill:(name:string,scope:string)=>ipcRenderer.invoke("agent:skills-builtin-install",name,scope),
  updateSkill:(name:string,scope:string)=>ipcRenderer.invoke("agent:skills-update",name,scope),
  discardSkillBackup:(name:string,scope:string)=>ipcRenderer.invoke("agent:skills-discard-backup",name,scope),
  rollbackSkill:(name:string,scope:string)=>ipcRenderer.invoke("agent:skills-rollback",name,scope),
  listSkills:(scope?:string)=>ipcRenderer.invoke("agent:skills-list",scope),
  readSkill:(name:string,scope?:string)=>ipcRenderer.invoke("agent:skills-read",name,scope),
  draftSkill:(payload:Record<string,unknown>)=>ipcRenderer.invoke("agent:skills-draft",payload),
  cancelSkillDraft:()=>ipcRenderer.invoke("agent:skills-draft-cancel"),
  editSkill:(input:{name:string;manifest:string;edit:boolean},scope?:string)=>ipcRenderer.invoke("agent:skills-edit",input,scope),
  openSkillFolder:(name:string,scope?:string)=>ipcRenderer.invoke("agent:skills-open-folder",name,scope),
  copySkill:(name:string,newName:string,scope?:string)=>ipcRenderer.invoke("agent:skills-copy",name,newName,scope),
  exportSkill:(name:string,scope?:string)=>ipcRenderer.invoke("agent:skills-export",name,scope),
  installSkill:(name:string,scope?:string)=>ipcRenderer.invoke("agent:skills-install",name,scope),
  enableSkill:(name:string,enabled:boolean,scope?:string)=>ipcRenderer.invoke("agent:skills-enable",name,enabled,scope),
  uninstallSkill:(name:string,scope?:string)=>ipcRenderer.invoke("agent:skills-uninstall",name,scope),
  readProjectDiff: ()=>ipcRenderer.invoke("agent:project-diff"),
  searchProject: (query:string,mode:"file"|"text")=>ipcRenderer.invoke("agent:project-search",query,mode),
  cancelProjectSearch: ()=>ipcRenderer.invoke("agent:project-search-cancel"),
  sendLocalChatNext: (message:string)=>ipcRenderer.invoke("agent:local-chat-next",message),
  endLocalChat: ()=>ipcRenderer.invoke("agent:local-chat-end"),
  listOpenCodeTasks: ()=>ipcRenderer.invoke("agent:opencode-tasks"),
  listSharedLocalProfiles: ()=>ipcRenderer.invoke("agent:shared-local-profiles"),
  discoverOllamaModels: (port:number)=>ipcRenderer.invoke("agent:ollama-discover",port),
  diagnoseHistorySession: (id:string,source?:"task")=>ipcRenderer.invoke("agent:history-diagnose",id,source),
  listLocalChatHistory: ()=>ipcRenderer.invoke("agent:local-chat-history"),
  runLocalChat: (input:{model:string;prompt:string;port:number;followup?:string;messages?:string[];saveHistory?:boolean;profileId?:string;interactive?:boolean;fixtureTools?:boolean}) => ipcRenderer.invoke("agent:local-chat",input),
  onLocalChatProgress: (handler:(progress:unknown)=>void) => {const listener=(_event:unknown,progress:unknown)=>handler(progress);ipcRenderer.on("agent:local-chat-progress",listener);return ()=>ipcRenderer.removeListener("agent:local-chat-progress",listener);},
  cancelLocalChat: (id?:string) => ipcRenderer.invoke("agent:local-chat-cancel",id),
  onLocalChatDelta: (handler:(delta:string)=>void) => {const listener=(_event:unknown,delta:string)=>handler(delta);ipcRenderer.on("agent:local-chat-delta",listener);return ()=>ipcRenderer.removeListener("agent:local-chat-delta",listener);},
  runEngineDiagnostic: () => ipcRenderer.invoke("agent:engine-diagnostic"),
  getEngineStatus: () => ipcRenderer.invoke("agent:engine-status"),
  checkOpenCodeUpdate: () => ipcRenderer.invoke("agent:engine-update-check"),
  installOpenCodeUpdate: () => ipcRenderer.invoke("agent:engine-update-install"),
  restoreBundledOpenCode: () => ipcRenderer.invoke("agent:engine-update-restore"),
  platform: process.platform,
  setWindowTheme: (theme: "light" | "dark") => ipcRenderer.invoke("window:theme", theme),
  menuAction: (action: string) => ipcRenderer.invoke("window:menu-action", action),
  openProjectFolder: (projectId?:string) => ipcRenderer.invoke(projectId === undefined ? "agent:project-folder" : "agent:project-folder-by-id", projectId),
  projectFile: (scope:{projectId:string;threadId:string;taskId?:string},path:string,action:"open"|"menu") =>
    ipcRenderer.invoke("agent:project-file",scope,path,action),
  previewScreenshot: (path: string) => ipcRenderer.invoke("agent:screenshot-preview", path),
  copyText: (text: string) => ipcRenderer.invoke("clipboard:copy-text", text),
  notifyRendererReady: () => ipcRenderer.send("renderer:ready"),
  getAgentStatus: () => ipcRenderer.invoke("agent:get-status"),
  retryAgentStartup: () => ipcRenderer.invoke("agent:retry-startup"),
  openAgentLogs: () => ipcRenderer.invoke("agent:open-logs"),
  checkForUpdates: () => ipcRenderer.invoke("agent:update-check"),
  environment: () => ipcRenderer.invoke('agent:environment'),
  backupData: () => ipcRenderer.invoke('agent:data-backup'),
  downloadUpdate: () => ipcRenderer.invoke('agent:update-download'),
  getUpdateState: () => ipcRenderer.invoke('agent:update-state'),
  cancelUpdateDownload: () => ipcRenderer.invoke('agent:update-cancel'),
  openUpdatePackage: () => ipcRenderer.invoke('agent:update-open-package'),
  openUpdateFolder: () => ipcRenderer.invoke('agent:update-open-folder'),
  onUpdateState: (handler:(state:unknown)=>void) => {const listener=(_event:unknown,state:unknown)=>handler(state);ipcRenderer.on('update:state',listener);return ()=>ipcRenderer.removeListener('update:state',listener);},
  openReleasePage: (url: string) =>
    ipcRenderer.invoke("agent:update-open-release", url),
  getDiagnostics: () => ipcRenderer.invoke("agent:diagnostics-get"),
  copyDiagnostics: (report: string) =>
    ipcRenderer.invoke("agent:diagnostics-copy", report),
  getSettings: () => ipcRenderer.invoke("agent:settings-get"),
  applySettings: (
    settings: Record<string, unknown>,
    secretUpdate?: {
      action?: "keep" | "set" | "clear";
      value?: string;
    }
  ) =>
    ipcRenderer.invoke(
      "agent:settings-apply",
      settings,
      secretUpdate
    ),
  resetSettings: () => ipcRenderer.invoke("agent:settings-reset"),
  listMcpServers: () => ipcRenderer.invoke("agent:mcp-list"),
  upsertMcpServer: (
    server: Record<string, unknown>,
    secretUpdate?: {
      action?: "keep" | "set" | "clear";
      values?: Record<string, string>;
    }
  ) =>
    ipcRenderer.invoke(
      "agent:mcp-upsert",
      server,
      secretUpdate
    ),
  deleteMcpServer: (serverId: string) =>
    ipcRenderer.invoke("agent:mcp-delete", serverId),
  refreshMcpServers: () =>
    ipcRenderer.invoke("agent:mcp-refresh"),
  listMcpTools: (serverId?: string, projectId?: string) =>
    ipcRenderer.invoke("agent:mcp-tools", serverId, projectId),
  testMcpServer: (serverId: string, projectId?: string) =>
    ipcRenderer.invoke("agent:mcp-test", serverId, projectId),
  getPromptRules: (threadId?: string) =>
    ipcRenderer.invoke("agent:prompt-rules-get", threadId),
  setPromptRule: (
    scope: string,
    content: string,
    enabled: boolean,
    projectId?: string,
    threadId?: string
  ) =>
    ipcRenderer.invoke(
      "agent:prompt-rule-set",
      scope,
      content,
      enabled,
      projectId,
      threadId
    ),
  togglePromptRule: (
    scope: string,
    enabled: boolean,
    projectId?: string,
    threadId?: string
  ) =>
    ipcRenderer.invoke(
      "agent:prompt-rule-toggle",
      scope,
      enabled,
      projectId,
      threadId
    ),
  resetPromptRule: (
    scope: string,
    projectId?: string,
    threadId?: string
  ) =>
    ipcRenderer.invoke(
      "agent:prompt-rule-reset",
      scope,
      projectId,
      threadId
    ),
  getGitOverview: () =>
    ipcRenderer.invoke("agent:git-overview"),
  openManagedWorktree: (pathValue: string, model?: string) =>
    ipcRenderer.invoke(
      "agent:git-worktree-open",
      pathValue,
      model
    ),
  getContext: (threadId: string) =>
    ipcRenderer.invoke("agent:context-get", threadId),
  pinContext: (threadId: string, pathValue: string) =>
    ipcRenderer.invoke("agent:context-pin", threadId, pathValue),
  unpinContext: (threadId: string, pathValue: string) =>
    ipcRenderer.invoke("agent:context-unpin", threadId, pathValue),
  refreshContext: (threadId: string) =>
    ipcRenderer.invoke("agent:context-refresh", threadId),
  getPermission: () => ipcRenderer.invoke("agent:permission-get"),
  setPermission: (mode: string, options?: {scope?:string;target?:string}) =>
    ipcRenderer.invoke("agent:permission-set", mode, options),
  respondApproval: (
    approvalId: string,
    decision: "allow_once" | "allow_turn" | "deny",
    turnId?: string
  ) =>
    ipcRenderer.invoke(
      "agent:approval-respond",
      approvalId,
      decision,
      turnId
    ),
  openProject: (model?: string) => ipcRenderer.invoke("agent:project-open", model),
  projectCreationDefaults: () => ipcRenderer.invoke("agent:project-create-defaults"),
  chooseProjectParent: (defaultPath?: string) => ipcRenderer.invoke("agent:project-choose-parent", defaultPath),
  createProject: (options: {name:string; parent_path:string; initialize_git:boolean; model?:string}) => ipcRenderer.invoke("agent:project-create", options),
  getProject: () => ipcRenderer.invoke("agent:project-get"),
  listProjects: () => ipcRenderer.invoke("agent:project-list"),
  removeProject: (projectId:string) => ipcRenderer.invoke("agent:project-remove", projectId),
  selectProject: (projectId: string, model?: string) =>
    ipcRenderer.invoke("agent:project-select", projectId, model),
  listModels: () => ipcRenderer.invoke("agent:model-list"),
  selectModel: (threadId: string, model: string) =>
    ipcRenderer.invoke("agent:model-select", threadId, model),
  createThread: (model?: string, initialPrompt?: string) => ipcRenderer.invoke("agent:thread-create", model, initialPrompt),
  importChat: (projectId:string,chatId:string,model:string,messages:unknown[]) =>
    ipcRenderer.invoke("agent:thread-import-chat",projectId,chatId,model,messages),
  deleteThread: (threadId:string, projectId:string) => ipcRenderer.invoke("agent:thread-delete", threadId, projectId),
  listThreads: () => ipcRenderer.invoke("agent:thread-list"),
  taskRequest: (threadId: string, operation: string, payload: Record<string, unknown> = {}) =>
    ipcRenderer.invoke("agent:task-request", threadId, operation, payload),
  planRequest: (threadId: string, operation: string, payload: Record<string, unknown> = {}) =>
    ipcRenderer.invoke("agent:plan-request", threadId, operation, payload),
  renameThread: (threadId: string, title: string, projectId?: string) => ipcRenderer.invoke("agent:thread-rename", threadId, title, projectId),
  getThread: (threadId: string) => ipcRenderer.invoke("agent:thread-get", threadId),
  visionCapability:(model?:string, refresh=false)=>ipcRenderer.invoke("vision:capability",model,refresh),
  selectChatImages:(current?:unknown[])=>ipcRenderer.invoke("vision:select",current),
  validateChatImages:(files:{name:string;bytes:Uint8Array;mime?:ImageMime}[],current?:unknown[])=>ipcRenderer.invoke("vision:validate",files,current),
  getVisionSettings:()=>ipcRenderer.invoke("vision:settings-get"),
  saveVisionSettings:(value:unknown)=>ipcRenderer.invoke("vision:settings-save",value),
  getNetworkSettings:()=>ipcRenderer.invoke("network:settings"),
  getExecutionSettings:()=>ipcRenderer.invoke("execution:settings"),
  saveExecutionSettings:(value:unknown)=>ipcRenderer.invoke("execution:save",value),
  getOnlineExecutionApprovals:()=>ipcRenderer.invoke("execution:online-approvals"),
  setOnlineExecutionApproval:(profile:string,scope:string,approve:boolean)=>ipcRenderer.invoke("execution:online-approval",profile,scope,approve),
  saveNetworkSettings:(value:unknown,action:string,password?:string)=>ipcRenderer.invoke("network:save",value,action,password),
  testNetworkSettings:(profileId?:string)=>ipcRenderer.invoke("network:test",profileId),
  chatHistoryImage:(thread:string,id:string)=>ipcRenderer.invoke("vision:history",thread,id),
  startTurn: (threadId: string, prompt: string, model?: string, unified?: boolean, resume?:{run_id:string;confirm_workspace:boolean},routing?:{allow_fallback:boolean},images?:{name:string;bytes:Uint8Array}[]) =>
    ipcRenderer.invoke("agent:turn-start", threadId, prompt, model, unified,resume,routing,images),
  appendTurn:(threadId:string,turnId:string,prompt:string,messageId:string)=>
    ipcRenderer.invoke('agent:turn-append',threadId,turnId,prompt,messageId),
  cancelTurn: (turnId: string) => ipcRenderer.invoke("agent:turn-cancel", turnId),
  onAgentEvent: (handler: AgentEventHandler) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: unknown) => handler(payload);
    ipcRenderer.on("agent:event", listener);
    return () => ipcRenderer.removeListener("agent:event", listener);
  }
});
