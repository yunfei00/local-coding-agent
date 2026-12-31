export {};

declare global {
  interface AgentEnvelope {
    type: string;
    event_id?:string;
    request_id?: string | null;
    thread_id?: string | null;
    turn_id?: string | null;
    timestamp?: string;
    payload?: Record<string, unknown>;
  }

  interface Window {
    localAgent: {
      personalData:(area:"finance"|"space"|"chats",revision?:string,content?:string)=>Promise<{revision:string;content:string}>;
      importChat:(projectId:string,chatId:string,model:string,messages:{role:"user"|"assistant";content:string}[])=>Promise<AgentEnvelope>;
      plugins:(action:"list"|"import"|"install"|"remove"|"enable"|"disable",name?:string)=>Promise<import("../electron/pluginLibrary").PluginInfo[]>;
      github: {
        (action:"status"):Promise<{account?:import("../electron/githubAccount").GitHubIdentity;cli:boolean;configured:boolean}>;
        (action:"begin",client:string):Promise<{code:string;key:string;expires:number}>;
        (action:"poll",key:string):Promise<import("../electron/githubAccount").GitHubIdentity|null>;
        (action:"repositories"):Promise<string[]>;
        (action:"cancel"|"cli"|"disconnect"|"device"|"register"|"manage",value?:string):Promise<unknown>;
      };
      market:(repo:string)=>Promise<import("../electron/pluginMarket").Catalog>;
      installMarket:(choice:import("../electron/pluginMarket").MarketChoice)=>Promise<import("../electron/pluginLibrary").PluginInfo[]>;
      personalChat:(id:string,profile:string,prompt:string)=>Promise<"complete"|"cancelled">;
      cancelPersonal:(id:string)=>Promise<void>;
      onPersonalText:(callback:(id:string,text:string)=>void)=>()=>void;
      openTerminal:(id:string,project:string,cols:number,rows:number)=>Promise<void>;
      terminalControl:(id:string,op:"close"|"resize"|"input"|"ack",value?:number|string,rows?:number)=>Promise<void>;
      onTerminalOutput:(callback:(id:string,data:string,exit?:number)=>void)=>()=>void;
      computerAvailable:boolean;
      computerJobsAvailable:boolean;
      computerStart:(model:string,task:string)=>Promise<string>;
      computerReply:(reply:Record<string,unknown>)=>Promise<boolean>;
      computerStop:()=>Promise<void>;
      computerProgress:(callback:(line:string)=>void)=>()=>void;
      platform: string;
      scheduler: (operation:string,payload?:Record<string,unknown>)=>Promise<Record<string,unknown>>;
      auditSkill:(name:string,scope?:string)=>Promise<{files:number;issues:{file:string;risk:string}[]}>;
      installSkillZip:(name:string,scope:string)=>Promise<void>;
      installGitHubSkill:(name:string,repo:string,revision:string,scope:string)=>Promise<void>;
      listBuiltinSkills:()=>Promise<string[]>;
      installBuiltinSkill:(name:string,scope:string)=>Promise<void>;
      updateSkill:(name:string,scope:string)=>Promise<void>;
      discardSkillBackup:(name:string,scope:string)=>Promise<void>;
      rollbackSkill:(name:string,scope:string)=>Promise<void>;
      listSkills:(scope?:string)=>Promise<{name:string;enabled:boolean}[]>;
      websiteCredential:(operation:string,payload?:Record<string,unknown>)=>Promise<Record<string,unknown>>;
      readSkill:(name:string,scope?:string)=>Promise<{manifest:string;enabled:boolean;workflow?:unknown;
        parameters?:import("../electron/skillParameters").SkillParameterSchema}>;
      draftSkill:(payload:Record<string,unknown>)=>Promise<{name:string;manifest:string;model_requests:number}>;
      cancelSkillDraft:()=>Promise<void>;
      editSkill:(input:{name:string;manifest:string;edit:boolean;workflow?:unknown;
        parameters?:import("../electron/skillParameters").SkillParameterSchema},scope?:string)=>Promise<void>;
      openSkillFolder:(name:string,scope?:string)=>Promise<void>;
      getExecutionSettings:()=>Promise<import("../electron/executionSettings").ExecutionSettings>;
      saveExecutionSettings:(value:unknown)=>Promise<import("../electron/executionSettings").ExecutionSettings>;
      getOnlineExecutionApprovals:()=>Promise<{project:string;profiles:{id:string;label:string;scopes:import("../electron/executionSettings").OnlineExecutionScope[]}[]}>;
      setOnlineExecutionApproval:(profile:string,scope:import("../electron/executionSettings").OnlineExecutionScope,approve:boolean)=>Promise<void>;
      copySkill:(name:string,newName:string,scope?:string)=>Promise<void>;
      exportSkill:(name:string,scope?:string)=>Promise<void>;
      installSkill:(name:string,scope?:string)=>Promise<{canceled:boolean}>;
      enableSkill:(name:string,enabled:boolean,scope?:string)=>Promise<void>;
      uninstallSkill:(name:string,scope?:string)=>Promise<void>;
      readProjectDiff?: ()=>Promise<{status:string;unstaged:string;staged:string}>;
      searchProject?: (query:string,mode:"file"|"text")=>Promise<{hits:{file:string;line?:number;text?:string}[];truncated:boolean;skipped:number}>;
      cancelProjectSearch?: ()=>Promise<void>;
      sendLocalChatNext?: (message:string)=>Promise<void>;
      endLocalChat?: ()=>Promise<void>;
      listOpenCodeTasks?: ()=>Promise<{id:string;engine:"opencode";model:string;status:string;startedAt:string;endedAt?:string;events:number;verified:false}[]>;
      listSharedLocalProfiles?: ()=>Promise<{id:string;label:string;model:string;port:number;baseUrl:string;context:number;maxOutput:number}[]>;
      discoverOllamaModels?: (port:number)=>Promise<string[]>;
      diagnoseHistorySession?: (id:string,source?:"task")=>Promise<{sessionId:string;outcome:string;active:boolean;canResume:false;verified:false}|null>;
      listLocalChatHistory?: ()=>Promise<{id:string;model:string;createdAt:string;messages:string[];output:string;status:string;sessionId?:string;storageId?:string}[]>;
      runLocalChat?: (input:{model:string;prompt:string;port:number;followup?:string;messages?:string[];saveHistory?:boolean;profileId?:string;interactive?:boolean;fixtureTools?:boolean})=>Promise<{outcome:string;sessionId?:string;verified?:false;fixtureRoot?:string}>;
      onLocalChatProgress?: (handler:(progress:unknown)=>void)=>()=>void;
      cancelLocalChat?: (id?:string)=>Promise<void>;
      onLocalChatDelta?: (handler:(delta:string)=>void)=>()=>void;
      runEngineDiagnostic?: () => Promise<{status:string;sessionId?:string}>;
      getEngineStatus?: () => Promise<{selected: "legacy" | "opencode"; engines: Array<{id: "legacy" | "opencode"; available: boolean; version?: string; reason?: string}>}>;
      checkOpenCodeUpdate: () => Promise<{current:string;latest:string|null}>;
      installOpenCodeUpdate: () => Promise<{current:string}>;
      restoreBundledOpenCode: () => Promise<{current:string}>;
      setWindowTheme: (theme: "light" | "dark") => Promise<void>;
      menuAction: (action: string) => Promise<void>;
      openProjectFolder: (projectId?:string) => Promise<void>;
      projectFile: (scope:{projectId:string;threadId:string;taskId?:string},path:string,action:"open"|"menu") => Promise<string|undefined>;
      previewScreenshot: (path: string) => Promise<string>;
      copyText: (text: string) => Promise<{ok: boolean}>;
      notifyRendererReady: () => void;
      getAgentStatus: () => Promise<{
        state: "starting" | "ready" | "error" | "stopped";
        host?: string;
        port?: number;
        version?: string;
        protocol?: string;
        error?: string;
        failure?: { stage: string; code: string; detail: string; exitCode?: number | null };
        logDirectory?: string;
      }>;
      retryAgentStartup: () => ReturnType<Window["localAgent"]["getAgentStatus"]>;
      openAgentLogs: () => Promise<{ ok: boolean }>;
      checkForUpdates: () => Promise<{
        ok: boolean;
        checked_at: string;
        current_version: string;
        latest_version?: string;
        update_available: boolean;
        release_url?: string;
        error?: string;
        automatic: false;
        can_auto_download: false;
        can_auto_install: false;
      }>;
      openReleasePage: (url: string) => Promise<{ ok: boolean }>;
      environment: () => Promise<AgentEnvelope>;
      backupData: () => Promise<AgentEnvelope>;
      downloadUpdate: () => Promise<{ready:boolean;version:string;sha256:string;notes:string}>;
      getUpdateState: () => Promise<import('../electron/updateManager').UpdateState>;
      cancelUpdateDownload: () => Promise<{cancelled:boolean}>;
      openUpdatePackage: () => Promise<{opened:boolean}>;
      openUpdateFolder: () => Promise<{opened:boolean}>;
      onUpdateState: (handler:(state:import('../electron/updateManager').UpdateState)=>void) => ()=>void;
      getDiagnostics: () => Promise<{
        event: AgentEnvelope;
        desktop: {
          app_version: string;
          packaged: boolean;
          platform: string;
          architecture: string;
          electron?: string;
          chrome?: string;
          node?: string;
          secret_storage: "os_protected" | "session_only" | "environment" | "none";
        };
      }>;
      copyDiagnostics: (report: string) => Promise<{ ok: boolean }>;
      getSettings: () => Promise<{
        event: AgentEnvelope;
        secret: {
          configured: boolean;
          stored: boolean;
          mode: "os_protected" | "session_only" | "environment" | "none";
        };
      }>;
      applySettings: (
        settings: Record<string, unknown>,
        secretUpdate?: {
          action?: "keep" | "set" | "clear";
          value?: string;
        }
      ) => Promise<{
        event: AgentEnvelope;
        provider: AgentEnvelope;
        secret: {
          configured: boolean;
          stored: boolean;
          mode: "os_protected" | "session_only" | "environment" | "none";
        };
      }>;
      resetSettings: () => Promise<{
        event: AgentEnvelope;
        provider: AgentEnvelope;
        secret: {
          configured: boolean;
          stored: boolean;
          mode: "os_protected" | "session_only" | "environment" | "none";
        };
      }>;
      listMcpServers: () => Promise<{
        event: AgentEnvelope;
        secrets: Record<
          string,
          {
            configured: boolean;
            keys: string[];
            stored: boolean;
            mode: "os_protected" | "session_only" | "environment" | "none";
          }
        >;
      }>;
      upsertMcpServer: (
        server: Record<string, unknown>,
        secretUpdate?: {
          action?: "keep" | "set" | "clear";
          values?: Record<string, string>;
        }
      ) => Promise<{
        event: AgentEnvelope;
        secrets: Record<
          string,
          {
            configured: boolean;
            keys: string[];
            stored: boolean;
            mode: "os_protected" | "session_only" | "environment" | "none";
          }
        >;
      }>;
      deleteMcpServer: (serverId: string) => Promise<{
        event: AgentEnvelope;
        secrets: Record<
          string,
          {
            configured: boolean;
            keys: string[];
            stored: boolean;
            mode: "os_protected" | "session_only" | "environment" | "none";
          }
        >;
      }>;
      refreshMcpServers: () => Promise<{
        event: AgentEnvelope;
        secrets: Record<
          string,
          {
            configured: boolean;
            keys: string[];
            stored: boolean;
            mode: "os_protected" | "session_only" | "environment" | "none";
          }
        >;
      }>;
      listMcpTools: (
        serverId?: string,
        projectId?: string
      ) => Promise<{
        servers: Array<{
          serverId: string;
          serverName: string;
          error?: string;
          tools: Array<{
            serverId: string;
            serverName: string;
            tool: string;
            action: string;
            description: string;
            inputSchema: unknown;
          }>;
        }>;
        actions: string[];
      }>;
      testMcpServer: (serverId: string, projectId?: string) => Promise<{
        status: "connected" | "failed" | "untrusted" | "disabled";
        message: string;
        tools?: Array<{ tool: string; action: string; description: string }>;
      }>;
      getGitOverview: () => Promise<AgentEnvelope>;
      openManagedWorktree: (
        pathValue: string,
        model?: string
      ) => Promise<AgentEnvelope>;
      getContext: (threadId: string) => Promise<AgentEnvelope>;
      pinContext: (
        threadId: string,
        pathValue: string
      ) => Promise<AgentEnvelope>;
      unpinContext: (
        threadId: string,
        pathValue: string
      ) => Promise<AgentEnvelope>;
      refreshContext: (threadId: string) => Promise<AgentEnvelope>;
      getPromptRules: (threadId?: string) => Promise<AgentEnvelope>;
      setPromptRule: (
        scope: string,
        content: string,
        enabled: boolean,
        projectId?: string,
        threadId?: string
      ) => Promise<AgentEnvelope>;
      togglePromptRule: (
        scope: string,
        enabled: boolean,
        projectId?: string,
        threadId?: string
      ) => Promise<AgentEnvelope>;
      resetPromptRule: (
        scope: string,
        projectId?: string,
        threadId?: string
      ) => Promise<AgentEnvelope>;
      getPermission: () => Promise<AgentEnvelope>;
      setPermission: (mode: string, options?: {scope?:string;target?:string}) => Promise<AgentEnvelope>;
      respondApproval: (
        approvalId: string,
        decision: "allow_once" | "allow_turn" | "deny",
        turnId?: string
      ) => Promise<AgentEnvelope>;
      openProject: (model?: string) => Promise<{ canceled: boolean; event?: AgentEnvelope }>;
      projectCreationDefaults: () => Promise<{parent_path:string}>;
      chooseProjectParent: (defaultPath?:string) => Promise<{canceled:boolean; path?:string}>;
      createProject: (options: {name:string; parent_path:string; initialize_git:boolean; model?:string}) => Promise<AgentEnvelope>;
      getProject: () => Promise<AgentEnvelope>;
      listProjects: () => Promise<AgentEnvelope>;
      removeProject: (projectId:string) => Promise<AgentEnvelope>;
      selectProject: (projectId: string, model?: string) => Promise<AgentEnvelope>;
      listModels: () => Promise<AgentEnvelope>;
      selectModel: (threadId: string, model: string) => Promise<AgentEnvelope>;
      createThread: (model?: string, initialPrompt?:string) => Promise<AgentEnvelope>;
      deleteThread: (threadId:string, projectId:string) => Promise<AgentEnvelope>;
      listThreads: () => Promise<AgentEnvelope>;
      renameThread: (threadId: string, title: string, projectId?:string) => Promise<AgentEnvelope>;
      getThread: (threadId: string) => Promise<AgentEnvelope>;
      taskRequest: (threadId: string, operation: string, payload?: Record<string, unknown>) => Promise<AgentEnvelope>;
      planRequest: (threadId: string, operation: string, payload?: Record<string, unknown>) => Promise<AgentEnvelope>;
      visionCapability:(model?:string,refresh?:boolean)=>Promise<import("./components/ChatImages").VisionStatus>;
      selectChatImages:(current?:import("./components/ChatImages").DraftImage[])=>Promise<import("./components/ChatImages").DraftImage[]>;
      validateChatImages:(files:{name:string;bytes:Uint8Array}[],current?:import("./components/ChatImages").DraftImage[])=>Promise<import("./components/ChatImages").DraftImage[]>;
      getVisionSettings:()=>Promise<import("../electron/visionInput").VisionSettings>;
      saveVisionSettings:(value:import("../electron/visionInput").VisionSettings)=>Promise<import("../electron/visionInput").VisionSettings>;
      getNetworkSettings:()=>Promise<import("../electron/networkPolicy").NetworkSettings&{passwordConfigured:boolean}>;
      saveNetworkSettings:(value:Partial<import("../electron/networkPolicy").NetworkSettings>,action:string,password?:string)=>ReturnType<Window["localAgent"]["getNetworkSettings"]>;
      testNetworkSettings:(profileId?:string)=>Promise<Record<string,{source?:string;auth?:string;status:number;tls?:boolean;elapsed_ms?:number;error?:string}>>;
      chatHistoryImage:(thread:string,id:string)=>Promise<string>;
      startTurn: (threadId: string, prompt: string, model?: string, unified?: boolean, resume?:{run_id:string;confirm_workspace:boolean},routing?:{allow_fallback:boolean},images?:import("./components/ChatImages").DraftImage[]) => Promise<AgentEnvelope>;
      appendTurn:(threadId:string,turnId:string,prompt:string,messageId:string)=>Promise<AgentEnvelope>;
      cancelTurn: (turnId: string) => Promise<{ ok: boolean }>;
      onAgentEvent: (handler: (event: AgentEnvelope) => void) => () => void;
    };
  }
}
