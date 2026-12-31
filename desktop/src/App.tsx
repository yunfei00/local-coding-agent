import {lazy,Suspense} from "react";
import {ConversationRail} from "./components/ConversationRail";
import {PersonalChat,usePersonalChat} from "./components/PersonalChat";
import {projectMessages} from "./lib/chatHistory";
import {groupShells} from "./lib/shellGroups";
import {PersonalNav} from "./components/PersonalNav";
import {Finance} from "./components/Finance";
import {PersonalSpace,Plugins} from "./components/PersonalSpace";
import {saveReply} from "./lib/personal";
const ProjectTerminal=lazy(()=>import("./components/ProjectTerminal"));
import {ComputerPanel,type PanelEvent} from "./components/ComputerPanel";
import {ChatImageTile, IMAGE_PROMPT, type DraftImage, type HistoryImage, type VisionStatus} from "./components/ChatImages";
import {ProjectDiffDialog} from "./components/ProjectDiffDialog";
import {readTurnFileChanges, TurnFileList, type TurnFileChanges} from "./components/TurnFileList";
import {ProjectSearchDialog} from "./components/ProjectSearchDialog";
import {FirstRunCard} from './components/FirstRunCard';
import {UnifiedProgress,useUnifiedProgress} from './components/UnifiedProgress';
import {
  FormEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState
} from "react";

import { ContextPanel } from "./components/ContextPanel";
import { AutonomousTaskPanel } from "./components/AutonomousTaskPanel";
import { TaskSnapshot } from "./lib/autonomousTask";
import {ConversationTask,useConversationTasks} from './components/ConversationTask';
import { PlanPanel } from "./components/PlanPanel";
import { ExecutionSummary, TurnTrace } from "./components/ExecutionSummary";
import { MessageContent } from "./components/MessageContent";
import {FileScopeContext} from "./components/ProjectFileLink";
import { DiagnosticsPanel } from "./components/DiagnosticsPanel";
import { GitPanel } from "./components/GitPanel";
import { SettingsPanel } from "./components/SettingsPanel";
import { SkillsSettingsSection } from "./components/SkillsSettingsSection";
import { ThreadItem } from "./components/ThreadItem";
import { RenameThreadDialog } from "./components/RenameThreadDialog";
import { NewProjectDialog } from "./components/NewProjectDialog";
import { Modal } from "./components/Modal";
import { blankProgram, blankWorkflow, TaskCenter, type Task as ScheduledTask } from "./components/TaskCenter";
import { ActionMenu } from "./components/ActionMenu";
import { Icon } from "./components/Icon";
import {
  DiffFile,
  DiffReviewMeta,
  ToolCard,
  ToolView
} from "./components/ToolCard";
import { appendOrderedToolChunk } from "./lib/toolStream";
import { shouldSubmitComposer } from "./lib/composer";
import { AgentState } from "./lib/status";

type Status = {
  state: AgentState;
  host?: string;
  port?: number;
  version?: string;
  protocol?: string;
  error?: string;
  failure?: { stage: string; code: string; detail: string; exitCode?: number | null };
  logDirectory?: string;
};

type ModelInfo = {
  name: string;
  model_id?:string; display_name?:string; connection_id?:string; connection_name?:string; enabled?:boolean; supports_vision?:boolean; legacy_alias?:string; context_window?:number|null; max_output_tokens?:number|null;
  size?: number | null;
  family?: string | null;
  parameter_size?: string | null;
  quantization_level?: string | null;
};

type ProviderStatus = {
  provider: string;
  online: boolean;
  base_url: string;
  models: ModelInfo[];
  default_model?: string | null;
  preferred_model?: string | null;
  context_window: number;
  error?: { code?: string; message?: string } | null;
};

type PermissionMode = "read_only" | "workspace" | "full_access";

type ContextUsage = {
  context_window_tokens: number;
  reserved_output_tokens: number;
  input_budget_tokens: number;
  estimated_input_tokens: number;
  usage_source?: "provider" | "estimated";
  last_output_tokens?: number;
  history_messages_total: number;
  history_messages_included: number;
  omitted_history_messages: number;
  runtime_messages_omitted: number;
  truncated_messages: number;
  context_sources?: Record<string, number>;
  utilization: number;
};

type ApprovalRequest = {
  id: string;
  turnId: string;
  tool: string;
  arguments: Record<string, unknown>;
  reason: string;
  risk: string;
  onceOnly: boolean;
  expiresAt?: number;
  responding?: boolean;
};

type ProjectInfo = {
  id: string;
  path: string;
  name: string;
  tools: string[];
  thread_count: number;
  created_at?: string;
  updated_at?: string;
  active?: boolean;
  threads?: ThreadRecord[];
};

type ThreadRecord = {
  id: string;
  title: string;
  active_model?: string | null;
  created_at: string;
  updated_at: string;
};

type ChatLocation = {projectId:string; threadId:string | null};
const sameChat = (a:ChatLocation | undefined, b:ChatLocation) => a?.projectId === b.projectId && a.threadId === b.threadId;
const isScheduleIntent=(value:string)=>/^(?:请(?:帮我)?\s*)?(?:每(?:隔|天|周|个工作日)|工作日|以后每|从明天起每|(?:添加|创建|设置)(?:一个)?定时|.{1,60}完成后[，, ]*以后每)/.test(value)
  && /提醒|运行|执行|生成|重复|定时/.test(value);
function completedScripts(tool?:ToolView){
  if(tool?.status!=="completed"||!["write","edit","multiedit","write_file","apply_patch"].includes(tool.name))return [];
  return Object.entries(tool.arguments).flatMap(([key,value])=>
    ["filePath","file_path","path"].includes(key)&&typeof value==="string"&&/\.(py|ps1|bat|cmd|exe|mjs|cjs|js|sh)$/i.test(value)?[value]:[]);
}

type ChatItem = {
  id: string;
  personalOrigin?: boolean;
  taskId?: string;
  turnId?: string;
  role: "user" | "agent" | "system" | "tool" | "reasoning";
  text: string;
  tool?: ToolView;
  trace?: TurnTrace;
  fileChanges?: TurnFileChanges;
  images?: (DraftImage|HistoryImage)[];
  schedule?:Partial<ScheduledTask>;
  skillDraft?:{name:string;manifest:string;model_requests:number};
  scheduleRequests?:number;
};

function discardAssistantTail(items: ChatItem[], turnId: string, remaining: number): ChatItem[] {
  const retained = items.slice();
  for (let index = retained.length - 1; index >= 0 && remaining > 0; index--) {
    const item = retained[index];
    if (item.role !== "agent" || item.turnId !== turnId) continue;
    const characters = [...item.text];
    if (characters.length <= remaining) retained.splice(index, 1);
    else retained[index] = { ...item, text: characters.slice(0, characters.length - remaining).join("") };
    remaining -= characters.length;
  }
  return retained;
}

type StoredMessage = {
  role: "user" | "assistant";
  content: string;
  attachments?:HistoryImage[];
  receipt?:{tools:Pick<ToolView,"name"|"status"|"durationMs"|"exitCode">[];file_changes?:TurnFileChanges;outcome?:string;task_id?:string;source?:string};
};

type ProjectSessionPayload = {
  project: ProjectInfo;
  threads: ThreadRecord[];
  activeThread: ThreadRecord | null;
  messages: StoredMessage[];
};

const initialStatus: Status = { state: "starting" };

function readThread(event: AgentEnvelope): ThreadRecord | null {
  const value = event.payload?.thread;
  if (!value || typeof value !== "object") {
    return null;
  }
  return value as ThreadRecord;
}

function readProvider(event: AgentEnvelope): ProviderStatus | null {
  const payload = event.payload;
  if (!payload || typeof payload.provider !== "string") {
    return null;
  }
  return payload as unknown as ProviderStatus;
}

function readPermission(event: AgentEnvelope): PermissionMode | null {
  const mode = event.payload?.mode;
  return mode === "read_only" || mode === "workspace" || mode === "full_access"
    ? mode
    : null;
}

function readProjectList(event: AgentEnvelope): ProjectInfo[] {
  const value = event.payload?.projects;
  return Array.isArray(value) ? sortProjectsByActivity(value as ProjectInfo[]) : [];
}

function sortProjectsByActivity(projects: ProjectInfo[]): ProjectInfo[] {
  const timestamp = (value?:string) => {const parsed = Date.parse(value ?? ""); return Number.isFinite(parsed) ? parsed : 0;};
  const activity = (project:ProjectInfo) => Math.max(timestamp(project.updated_at) || timestamp(project.created_at),
    ...(project.threads ?? []).map(thread => timestamp(thread.updated_at)));
  // Stable ties retain the server order. Never fall back to alphabetical sorting.
  return [...projects].sort((a, b) => activity(b) - activity(a));
}

function readProjectSession(event: AgentEnvelope): ProjectSessionPayload | null {
  const project = event.payload?.project;
  if (!project || typeof project !== "object") {
    return null;
  }

  const rawThreads = event.payload?.threads;
  const activeThread = event.payload?.active_thread;
  const rawMessages = event.payload?.messages;

  return {
    project: project as ProjectInfo,
    threads: Array.isArray(rawThreads) ? (rawThreads as ThreadRecord[]) : [],
    activeThread:
      activeThread && typeof activeThread === "object"
        ? (activeThread as ThreadRecord)
        : null,
    messages: Array.isArray(rawMessages)
      ? (rawMessages as StoredMessage[])
      : []
  };
}

function historyItems(
  projectId: string,
  threadId: string,
  messages: StoredMessage[]
): ChatItem[] {
  return messages.flatMap((message, index) => {
    const id="history:"+projectId+":"+threadId+":"+index;
    const receipt=message.receipt;
    const rows:ChatItem[]=[];
    receipt?.tools.forEach((tool,i)=>{
      const key=id+":tool:"+i;
      rows.push({id:key,turnId:id,role:"tool",text:"",tool:{...tool,id:key,arguments:{},chunks:[]}});
    });
    if(message.content || !receipt)rows.push({id,role:message.role==="assistant"?"agent":"user",
      text:message.content,images:message.attachments,taskId:receipt?.task_id,personalOrigin:receipt?.source==="personal_chat"});
    const fileChanges=readTurnFileChanges(receipt?.file_changes);
    if(fileChanges || receipt?.outcome==="turn.failed" || receipt?.outcome==="turn.cancelled" || receipt?.outcome==="unverified"){
      rows.push({id:id+":end",role:"system",taskId:receipt?.task_id,fileChanges,text:receipt?.outcome==="turn.failed"?"本轮执行未通过。":
        receipt?.outcome==="turn.cancelled"?"本轮已取消。":receipt?.outcome==="unverified"?"本轮结果未验证。":"本轮执行已结束。"});
    }
    return rows;
  });
}

function stringifyArguments(value: unknown): string {
  try {
    const text = JSON.stringify(value ?? {}, null, 0);
    return text.length > 500 ? text.slice(0, 500) + "…" : text;
  } catch {
    return String(value);
  }
}

function resultObject(value: unknown): Record<string, unknown> {
  return value && typeof value === "object"
    ? (value as Record<string, unknown>)
    : {};
}

function App() {
  const [taskCenterOpen, setTaskCenterOpen] = useState(false);
  const [skillsCenterOpen,setSkillsCenterOpen]=useState(false);
  const [skillEditorDraft,setSkillEditorDraft]=useState<{name:string;manifest:string}>();
  const [scheduleEdit,setScheduleEdit]=useState<Partial<ScheduledTask>>();
  const [scheduleDraftBusy,setScheduleDraftBusy]=useState(false);
  const [skillDraftBusy,setSkillDraftBusy]=useState(false);
  const [projectDiffOpen,setProjectDiffOpen]=useState(false);
  const [projectSearchOpen,setProjectSearchOpen]=useState(false);
  const [engineStatus, setEngineStatus] = useState<Awaited<ReturnType<NonNullable<Window["localAgent"]["getEngineStatus"]>>> | null>(null);
  useEffect(() => {
    let disposed = false;
    const refresh = async () => {
      try {
        const result = await window.localAgent.getEngineStatus?.();
        if (!disposed && result) setEngineStatus(result);
      } catch {
        if (!disposed) setEngineStatus(null);
      }
    };
    void refresh();
    const timer = window.setInterval(() => void refresh(), 5000);
    return () => { disposed = true; window.clearInterval(timer); };
  }, []);

  const [status, setStatus] = useState<Status>(initialStatus);
  const [provider, setProvider] = useState<ProviderStatus | null>(null);
  const [permissionMode, setPermissionMode] =
    useState<PermissionMode>("workspace");
  const [approvals, setApprovals] = useState<ApprovalRequest[]>([]);
  const approvalReplies = useRef(new Set<string>());
  const [renamingThread, setRenamingThread] = useState<{ projectId: string; thread: ThreadRecord; trigger:HTMLElement } | null>(null);
  const [newProjectOpen, setNewProjectOpen] = useState(false);
  const [deletingThread, setDeletingThread] = useState<{projectId:string; thread:ThreadRecord} | null>(null);
  const [deletingBusy, setDeletingBusy] = useState(false);
  const [deleteError, setDeleteError] = useState("");
  const [removingProject, setRemovingProject] = useState<ProjectInfo | null>(null);
  const [removingBusy, setRemovingBusy] = useState(false);
  const [removeError, setRemoveError] = useState("");
  const [projects, setProjects] = useState<ProjectInfo[]>([]);
  const [expandedProjectIds, setExpandedProjectIds] = useState<string[]>(() => {
    try { const saved: unknown = JSON.parse(localStorage.getItem("lca-expanded-projects") ?? "[]");
      return Array.isArray(saved) ? saved.filter((id): id is string => typeof id === "string") : [];
    } catch { return []; }
  });
  const [theme, setTheme] = useState(() => localStorage.getItem("lca-theme") ?? "dark");
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => localStorage.getItem("lca-sidebar-collapsed") === "true");
  const chatHistory = useRef<{entries:ChatLocation[]; index:number; target:ChatLocation | null}>({entries:[], index:-1, target:null});
  const [, setHistoryRevision] = useState(0);
  const [historyBusy, setHistoryBusy] = useState(false);
  const lastEditorRef = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const remember = (event:FocusEvent) => {
      const element = event.target;
      if (element instanceof HTMLElement && (element.matches("input, textarea") || element.isContentEditable)) lastEditorRef.current = element;
    };
    document.addEventListener("focusin", remember);
    return () => document.removeEventListener("focusin", remember);
  }, []);
  const [projectThreadCache, setProjectThreadCache] = useState<Record<string, ThreadRecord[]>>({});
  const [workspace, setWorkspace] = useState<ProjectInfo | null>(null);
  const [selectedModel, setSelectedModel] = useState("");
  const [modelSearch,setModelSearch] = useState("");
  const [modelIdentity,setModelIdentity] = useState("");
  const [threads, setThreads] = useState<ThreadRecord[]>([]);
  const [activeThread, setActiveThread] = useState<ThreadRecord | null>(null);
  const [items, setItems] = useState<ChatItem[]>([]);
  const [input, setInput] = useState("");
  const inputDrafts = useRef(new Map<string, string>());
  const imageDrafts = useRef(new Map<string,DraftImage[]>());
  const loadingImages=useRef(new Set<string>());
  const [draftImages,setDraftImages]=useState<DraftImage[]>([]);
  const [visionState,setVisionState]=useState<VisionStatus>("unknown");
  const visionSequence=useRef(0);
  const activeInputOwner=useRef("");
  const imageSend=useRef<{thread:string;owner:string;prompt:string;images:DraftImage[]} | null>(null);
  const inputOwner = workspace ? workspace.id + ":" + (activeThread?.id ?? "draft") : "";
  useLayoutEffect(() => {
    activeInputOwner.current=inputOwner;
    setInput(inputDrafts.current.get(inputOwner) ?? "");
    setDraftImages(imageDrafts.current.get(inputOwner) ?? []);
  }, [inputOwner]);
  const [runningTurnId, setRunningTurnId] = useState<string | null>(null);
  const [uiError, setUiError] = useState<string | null>(null);
  const [followupNotice,setFollowupNotice]=useState<string | null>(null);
  const [showJumpToBottom, setShowJumpToBottom] = useState(false);
  const [contextUsage, setContextUsage] = useState<ContextUsage | null>(null);
  const [contextCompaction,setContextCompaction]=useState<string|null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsStart,startSettings]=useState<"models"|"mcp"|"credentials">();
  const personal=usePersonalChat();
  const inProject=personal.area==="project";
  function personalSettings(tab:"models"|"mcp"|"credentials"){
    startSettings(tab);setSettingsOpen(true);
  }
  useEffect(()=>{if(!settingsOpen)startSettings(undefined);},[settingsOpen]);
  function openChat(draft=""){
    if(runningTurnId||personal.sending)return;
    personal.create(selectedModel==="auto"?"":selectedModel,draft);
  }
  const refreshVision=(force=false)=>{
    const seq=++visionSequence.current;
    setVisionState("unknown");
    if(status.state!=="ready" || !selectedModel)return;
    void window.localAgent.visionCapability(selectedModel,force).then(result=>{
      if(seq===visionSequence.current)setVisionState(result);
    }).catch(()=>{});
  };
  useEffect(()=>{refreshVision();},[selectedModel,status.state,settingsOpen]);
  const [diagnosticsOpen, setDiagnosticsOpen] = useState(false);
  const [contextOpen, setContextOpen] = useState(false);
  const [gitOpen, setGitOpen] = useState(false);
  const [planOpen, setPlanOpen] = useState(false);
  const [taskOpen, setTaskOpen] = useState(false);

  const conversationTasks = useConversationTasks(activeThread?.id ?? '',status.state==='ready');
  const unifiedRun = useUnifiedProgress(activeThread?.id || '',status.state === 'ready');
  const conversationRef = useRef<HTMLElement | null>(null);
  const autoFollowRef = useRef(true);
  const navigationInitializedRef = useRef(localStorage.getItem("lca-expanded-projects") !== null);
  const [computerPacket,setComputerPacket]=useState<PanelEvent>();
  const [computerMode,setComputerMode]=useState(false);
  const [computerBusy,setComputerBusy]=useState(false);
  const [computerStatus,setComputerStatus]=useState("");
  const [computerFrame,setComputerFrame]=useState("");
  const [computerLog,setComputerLog]=useState<string[]>([]);
  const computerOwner=useRef<string|null>(null);
  const sendingRef = useRef(false);
  const followupRetryRef=useRef<{owner:string;prompt:string;id:string}|undefined>(undefined);
  const streamSegments=useRef(new Map<string,number>());
  const appliedFollowups=useRef(new Set<string>());
  useEffect(()=>setFollowupNotice(null),[inputOwner]);

  useEffect(() => {localStorage.setItem("lca-sidebar-collapsed", String(sidebarCollapsed));}, [sidebarCollapsed]);
  useEffect(() => {
    if (!workspace) return;
    const current = {projectId:workspace.id, threadId:activeThread?.id ?? null};
    const history = chatHistory.current;
    if (history.target && !sameChat(history.target, current)) return;
    history.target = null;
    if (sameChat(history.entries[history.index], current)) return;
    history.entries = [...history.entries.slice(0, history.index + 1), current].slice(-50);
    history.index = history.entries.length - 1;
    setHistoryRevision(revision => revision + 1);
  }, [workspace?.id, activeThread?.id, historyBusy]);

  useEffect(() => { localStorage.setItem("lca-expanded-projects", JSON.stringify(expandedProjectIds)); }, [expandedProjectIds]);
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    document.documentElement.dataset.platform = window.localAgent.platform;
    localStorage.setItem("lca-theme", theme);
    void window.localAgent.setWindowTheme(theme === "light" ? "light" : "dark").catch(cause => setUiError(String(cause)));
  }, [theme]);
  useEffect(() => {
    setProjectThreadCache(cache => ({ ...cache, ...Object.fromEntries(projects
      .filter(project => project.threads).map(project => [project.id, project.threads!])) }));
  }, [projects]);
  useEffect(() => {
    if (workspace) setProjectThreadCache(cache => ({...cache, [workspace.id]: threads}));
  }, [workspace?.id, threads]);

  const scrollConversationToBottom = useCallback(
    (smooth = false) => {
      const element = conversationRef.current;
      autoFollowRef.current = true;
      setShowJumpToBottom(false);
      if (!element) {
        return;
      }
      element.scrollTo({
        top: element.scrollHeight,
        behavior: smooth ? "smooth" : "auto"
      });
    },
    []
  );

  const handleConversationScroll = useCallback(() => {
    const element = conversationRef.current;
    if (!element) {
      return;
    }
    const distance =
      element.scrollHeight - element.scrollTop - element.clientHeight;
    const nearBottom = distance <= 72;
    autoFollowRef.current = nearBottom;
    setShowJumpToBottom(!nearBottom);
  }, []);

  const applyProjectSession = useCallback((event: AgentEnvelope) => {
    const session = readProjectSession(event);
    if (!session) {
      return;
    }

    const activeProject = { ...session.project, active: true };
    setWorkspace(activeProject);
    setThreads(session.threads);
    setProjectThreadCache((cache) => ({ ...cache, [activeProject.id]: session.threads }));
    if (!navigationInitializedRef.current) {
      setExpandedProjectIds((ids) => ids.includes(activeProject.id) ? ids : [...ids, activeProject.id]);
      navigationInitializedRef.current = true;
    }
    setActiveThread(session.activeThread);
    setItems(
      session.activeThread
        ? historyItems(
            activeProject.id,
            session.activeThread.id,
            session.messages
          )
        : []
    );

    if (session.activeThread?.active_model) {
      setSelectedModel(session.activeThread.active_model);
    }

    setProjects((current) => {
      const next = current
        .filter((project) => project.id !== activeProject.id)
        .map((project) => ({ ...project, active: false }));
      return sortProjectsByActivity([...next, activeProject]);
    });
  }, []);

  useEffect(() => {
    window.localAgent.notifyRendererReady();
  }, []);

  useLayoutEffect(() => {
    if (!autoFollowRef.current) {
      return;
    }
    const element = conversationRef.current;
    if (!element) {
      return;
    }
    element.scrollTop = element.scrollHeight;
    setShowJumpToBottom(false);
  }, [items, approvals,conversationTasks.task?.revision,unifiedRun?.revision]);

  useEffect(() => {
    autoFollowRef.current = true;
    const frame = window.requestAnimationFrame(() => {
      scrollConversationToBottom(false);
    });
    return () => window.cancelAnimationFrame(frame);
  }, [workspace?.id, activeThread?.id, scrollConversationToBottom]);

  useEffect(() => {
    let active = true;

    const refresh = async () => {
      try {
        const next = await window.localAgent.getAgentStatus();
        if (active) {
          setStatus(next);
        }
      } catch (error) {
        if (active) {
          setStatus({ state: "error", error: String(error) });
        }
      }
    };

    void refresh();
    const timer = window.setInterval(() => void refresh(), 1000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, []);

  useEffect(() => {
    return window.localAgent.onAgentEvent((event) => {
      const taskId=typeof event.payload?.task_id==="string"?event.payload.task_id:undefined;
      if (event.type === 'connection.restored') {
        void window.localAgent.getAgentStatus().then(setStatus).catch(()=>{});
        void window.localAgent.getProject().then(async session=>{
          applyProjectSession(session);
          const thread=(session.payload?.active_thread as ThreadRecord|undefined)?.id;
          if(!thread){setRunningTurnId(null);return;}
          const state=await window.localAgent.taskRequest(thread,'task.runtime.list');
          setRunningTurnId((state.payload?.active_turn_ids as string[]|undefined)?.[0] || null);
        }).catch(error=>setUiError(String(error)));
      }
      if (["thread.created", "thread.updated", "thread.deleted", "turn.started", "turn.completed", "turn.cancelled", "turn.failed"].includes(event.type)) {
        void window.localAgent.listProjects().then(list => setProjects(readProjectList(list))).catch(cause => setUiError(String(cause)));
      }
      const pendingImage=imageSend.current;
      if(pendingImage && pendingImage.thread===event.thread_id && ["turn.completed","turn.cancelled","turn.failed"].includes(event.type)){
        imageSend.current=null;
        if(event.type!=="turn.completed" && !imageDrafts.current.get(pendingImage.owner)?.length){
          imageDrafts.current.set(pendingImage.owner,pendingImage.images);
          if(!inputDrafts.current.get(pendingImage.owner))inputDrafts.current.set(pendingImage.owner,pendingImage.prompt);
          if(activeInputOwner.current===pendingImage.owner){
            setDraftImages(pendingImage.images);
            setInput(previous=>previous||pendingImage.prompt);
          }
        }
      }
      if (
        event.type === "project.opened" ||
        event.type === "project.selected"
      ) {
        applyProjectSession(event);
        return;
      }

      if (event.type === "thread.updated") {
        const thread = readThread(event);
        if (thread) {
          setThreads((current) => current.map((item) =>
            item.id === thread.id ? thread : item));
          setActiveThread((current) =>
            current?.id === thread.id ? thread : current);
        }
        return;
      }

      if (event.type === "thread.created") {
        const thread = readThread(event);
        if (thread) {
          setThreads((current) => [
            thread,
            ...current.filter((item) => item.id !== thread.id)
          ]);
          setActiveThread(thread);
          setSelectedModel(thread.active_model ?? "");
          setItems([]);
          setProjects((current) =>
            current.map((project) =>
              project.active
                ? { ...project, thread_count: project.thread_count + 1 }
                : project
            )
          );
        }
        return;
      }

      if (
        event.type === "permission.loaded" ||
        event.type === "permission.changed"
      ) {
        const mode = readPermission(event);
        if (mode) {
          setPermissionMode(mode);
        }
        return;
      }

      if (event.type === "approval.requested" && event.turn_id) {
        const approvalId = String(event.payload?.approval_id ?? "");
        if (!approvalId) {
          return;
        }
        setApprovals((current) => [
          ...current.filter((item) => item.id !== approvalId),
          {
            id: approvalId,
            turnId: event.turn_id ?? "",
            tool: String(event.payload?.tool ?? "tool"),
            arguments:
              event.payload?.arguments &&
              typeof event.payload.arguments === "object"
                ? (event.payload.arguments as Record<string, unknown>)
                : {},
            reason: String(event.payload?.reason ?? "需要审批。"),
            risk: String(event.payload?.risk ?? "sensitive"),
            onceOnly: event.payload?.engine === "opencode",
            expiresAt: typeof event.payload?.expires_at === "number" ? event.payload.expires_at : undefined
          }
        ]);
        return;
      }

      if (event.type === "approval.resolved") {
        const approvalId = String(event.payload?.approval_id ?? "");
        setApprovals((current) =>
          current.filter((item) => item.id !== approvalId)
        );
        return;
      }

      if (event.type === "model.identity" || event.type === "vision.observed") {
        setModelIdentity(`${event.type === "vision.observed" ? "视觉" : "当前"}: ${String(event.payload?.connection_id || "Task")} / ${String(event.payload?.model_id || "")} · ${event.payload?.image_attached ? "已附图片" : "无图片"}`);
      }
      if (event.type === "model.selected") {
        const thread = readThread(event);
        if (thread) {
          setThreads((current) =>
            current.map((item) => (item.id === thread.id ? thread : item))
          );
          setActiveThread((current) =>
            current?.id === thread.id ? thread : current
          );
          setSelectedModel(thread.active_model ?? "");
        }
        return;
      }

      if (event.type === "turn.started" && event.turn_id) {
        streamSegments.current.set(event.turn_id,0);
        setRunningTurnId(event.turn_id);
        setContextUsage(null);
        setContextCompaction(null);
        return;
      }

      if(event.type === "context.compaction") {
        const phase=event.payload?.phase;
        if(phase==="started"||phase==="ended"||phase==="failed")setContextCompaction(phase);
        if(phase==="ended")setContextUsage(null);
        return;
      }
      if (event.type === "context.updated") {
        const payload = event.payload;
        if (
          payload && 
          typeof payload.estimated_input_tokens === "number" &&
          typeof payload.input_budget_tokens === "number"
        ) {
          setContextUsage(payload as unknown as ContextUsage);
        }
        return;
      }

      if(event.type==='turn.followup.applied' && event.turn_id){
        const key=(event.payload?.message_ids as string[] || []).join(':');
        if(!appliedFollowups.current.has(key)){
          appliedFollowups.current.add(key);
          streamSegments.current.set(event.turn_id,(streamSegments.current.get(event.turn_id)??0)+1);
          setItems(current=>[...current,{id:'followup-boundary:'+key,role:'system',text:'追加需求已生效：从此处继续原任务，已完成操作不重放。'}]);
        }
        setFollowupNotice('追加需求已生效');
        return;
      }
      if (event.type === "turn.delta" && event.turn_id) {
        const delta = String(event.payload?.delta ?? "");
        if (!delta) return;
        const turnId = event.turn_id;
        const segment = streamSegments.current.get(turnId) ?? 0;
        const id = `agent:${turnId}:${segment}`;
        setItems((current) => {
          const existing = current.find((item) => item.id === id);
          if (existing) {
            return current.map((item) =>
              item.id === id ? { ...item, text: item.text + delta } : item
            );
          }
          return [...current, { id, turnId, taskId, role: "agent", text: delta }];
        });
        return;
      }
      if (event.type === "turn.reasoning.delta" && event.turn_id) {
        const id = "reasoning:"+event.turn_id;
        const delta = String(event.payload?.delta ?? "");
        setItems(current => current.some(item=>item.id===id)
          ? current.map(item=>item.id===id ? {...item,text:(item.text+delta).slice(0,16000)} : item)
          : [...current,{id,role:"reasoning",text:delta.slice(0,16000)}]);
        return;
      }

      if (event.type === "tool.requested" && event.turn_id) {
        const turnId = event.turn_id;
        const callId = String(event.payload?.tool_call_id ?? "");
        if (!callId) return;
        streamSegments.current.set(turnId, (streamSegments.current.get(turnId) ?? 0) + 1);
        const name = String(event.payload?.name ?? "tool");
        const rawArguments = event.payload?.arguments;
        const args =
          rawArguments && typeof rawArguments === "object"
            ? (rawArguments as Record<string, unknown>)
            : {};

        setItems((current) => current.some(item=>item.id==="tool:"+callId) ? current : [
          ...current,
          {
            id: "tool:" + callId,
            turnId,
            role: "tool",
            text: "",
            tool: {
              id: callId,
              name,
              arguments: args,
              status: "requested",
              chunks: [],
              command:
                ["run_command", "start_process","shell","bash"].includes(name)
                  ? String(args.command ?? "")
                  : undefined,
              cwd:
                ["run_command", "start_process","shell","bash"].includes(name)
                  ? String(args.cwd ?? args.workdir ?? ".")
                  : undefined
            }
          }
        ]);
        return;
      }

      if (event.type === "tool.started") {
        const callId = String(event.payload?.tool_call_id ?? "");
        setItems((current) =>
          current.map((item) =>
            item.id === "tool:" + callId && item.tool
              ? {
                  ...item,
                  tool: {
                    ...item.tool,
                    status: "running"
                  }
                }
              : item
          )
        );
        return;
      }

      if (event.type === "tool.output") {
        const callId = String(event.payload?.tool_call_id ?? "");
        const stream = String(event.payload?.stream ?? "");
        const eventName = String(event.payload?.event ?? "");

        setItems((current) =>
          current.map((item) => {
            if (item.id !== "tool:" + callId || !item.tool) {
              return item;
            }

            const sequenceValue = event.payload?.sequence;
            const sequence =
              typeof sequenceValue === "number"
                ? sequenceValue
                : (item.tool.lastSequence ?? 0) + 1;

            if (stream === "meta") {
              const pidValue = event.payload?.pid;
              const exitValue = event.payload?.exit_code;
              const durationValue = event.payload?.duration_ms;
              const reason =
                typeof event.payload?.reason === "string"
                  ? event.payload.reason
                  : undefined;
              const method =
                typeof event.payload?.method === "string"
                  ? event.payload.method
                  : undefined;

              let nextStatus = item.tool.status;
              if (eventName === "process_started") {
                nextStatus = "running";
              } else if (eventName === "process_terminating") {
                nextStatus = "stopping";
              } else if (eventName === "process_terminated") {
                nextStatus =
                  reason === "timeout" ? "timed_out" : "cancelled";
              } else if (eventName === "process_exited") {
                nextStatus =
                  Number(exitValue ?? 0) === 0 ? "completed" : "failed";
              }

              return {
                ...item,
                tool: {
                  ...item.tool,
                  status: nextStatus,
                  summary: item.tool.name === "start_process" && ["process_exited", "process_terminated"].includes(eventName)
                    ? `Process ${String(event.payload?.process_id ?? item.tool.processId ?? "")}: ${nextStatus}; exit=${String(exitValue ?? "unknown")}`
                    : item.tool.summary,
                  pid:
                    typeof pidValue === "number"
                      ? pidValue
                      : item.tool.pid,
                  cwd:
                    typeof event.payload?.cwd === "string"
                      ? event.payload.cwd
                      : item.tool.cwd,
                  command:
                    typeof event.payload?.command === "string"
                      ? event.payload.command
                      : item.tool.command,
                  exitCode:
                    typeof exitValue === "number"
                      ? exitValue
                      : item.tool.exitCode,
                  durationMs:
                    typeof durationValue === "number"
                      ? durationValue
                      : item.tool.durationMs,
                  streamTruncated:
                    eventName === "stream_truncated"
                      ? true
                      : item.tool.streamTruncated,
                  terminationReason:
                    reason ?? item.tool.terminationReason,
                  terminationMethod:
                    method ?? item.tool.terminationMethod,
                  lastSequence: Math.max(
                    item.tool.lastSequence ?? 0,
                    sequence
                  )
                }
              };
            }

            const output = String(event.payload?.text ?? "");
            if (!output || (stream !== "stdout" && stream !== "stderr")) {
              return item;
            }

            const merged = appendOrderedToolChunk(
              item.tool.chunks,
              {
                stream,
                text: output,
                sequence
              }
            );

            return {
              ...item,
              tool: {
                ...item.tool,
                chunks: merged.chunks,
                droppedOutputChars:
                  (item.tool.droppedOutputChars ?? 0) +
                  merged.droppedChars,
                streamTruncated:
                  item.tool.streamTruncated || merged.droppedChars > 0,
                lastSequence: Math.max(
                  item.tool.lastSequence ?? 0,
                  sequence
                )
              }
            };
          })
        );
        return;
      }

      if (event.type === "tool.completed") {
        const callId = String(event.payload?.tool_call_id ?? "");
        const rawResult = resultObject(event.payload?.result);
        const summary = String(rawResult.summary ?? "");
        const ok = Boolean(rawResult.ok);
        const data = resultObject(rawResult.data);
        const stdout = String(rawResult.stdout ?? "");
        const stderr = String(rawResult.stderr ?? "");
        const rawFiles = data.files;
        const diffFiles = Array.isArray(rawFiles)
          ? (rawFiles as DiffFile[])
          : undefined;
        const rawReview = data.review;
        const diffReview =
          rawReview && typeof rawReview === "object"
            ? (rawReview as DiffReviewMeta)
            : undefined;

        setItems((current) =>
          current.map((item) => {
            if (item.id !== "tool:" + callId || !item.tool) {
              return item;
            }

            let chunks = item.tool.chunks;
            let droppedOutputChars = item.tool.droppedOutputChars ?? 0;
            let lastSequence = item.tool.lastSequence ?? 0;

            if (chunks.length === 0) {
              if (stdout) {
                lastSequence += 1;
                const merged = appendOrderedToolChunk(chunks, {
                  stream: "stdout",
                  text: stdout,
                  sequence: lastSequence
                });
                chunks = merged.chunks;
                droppedOutputChars += merged.droppedChars;
              }
              if (stderr) {
                lastSequence += 1;
                const merged = appendOrderedToolChunk(chunks, {
                  stream: "stderr",
                  text: stderr,
                  sequence: lastSequence
                });
                chunks = merged.chunks;
                droppedOutputChars += merged.droppedChars;
              }
            }

            const rawError = resultObject(rawResult.error);
            const errorCode = String(rawError.code ?? "");
            const streamData = resultObject(data.stream);
            const timedOut = ["COMMAND_TIMEOUT", "DESKTOP_TIMEOUT", "DESKTOP_WAIT_TIMEOUT"].includes(errorCode) || data.state === "timed_out";

            return {
              ...item,
              tool: {
                ...item.tool,
                name: typeof event.payload?.name === "string"? event.payload.name : item.tool.name,
                arguments: event.payload?.arguments ? resultObject(event.payload.arguments) : item.tool.arguments,
                status: timedOut
                  ? "timed_out"
                  : data.state === "stopped"
                    ? "cancelled"
                  : item.tool.name === "start_process" && data.state === "running"
                    ? "running"
                  : ok
                    ? "completed"
                    : "failed",
                summary,
                processId: typeof data.process_id === "string" ? data.process_id : item.tool.processId,
                desktopData: item.tool.name.startsWith("desktop_") ? data : undefined,
                logPath: typeof data.log_path === "string" ? data.log_path : item.tool.logPath,
                shell: typeof data.shell === "string" ? data.shell : item.tool.shell,
                chunks,
                exitCode:
                  typeof rawResult.exit_code === "number"
                    ? rawResult.exit_code
                    : item.tool.exitCode,
                durationMs:
                  typeof rawResult.duration_ms === "number"
                    ? rawResult.duration_ms
                    : item.tool.durationMs,
                cwd:
                  typeof data.cwd === "string"
                    ? data.cwd
                    : item.tool.cwd,
                command:
                  typeof data.command === "string"
                    ? data.command
                    : item.tool.command,
                pid:
                  typeof data.pid === "number"
                    ? data.pid
                    : item.tool.pid,
                diffFiles,
                diffReview,
                additions:
                  typeof data.additions === "number"
                    ? data.additions
                    : undefined,
                deletions:
                  typeof data.deletions === "number"
                    ? data.deletions
                    : undefined,
                droppedOutputChars,
                streamTruncated:
                  item.tool.streamTruncated ||
                  droppedOutputChars > 0 ||
                  streamData.truncated === true,
                lastSequence
              }
            };
          })
        );
        return;
      }

      if (event.type === "file.changed" && event.turn_id) {
        const path = String(event.payload?.path ?? "");
        setItems((current) => [
          ...current,
          {
            id: "changed:" + event.turn_id + ":" + path + ":" + Date.now(),
            role: "system",
            text: "文件变更 · " + path
          }
        ]);
        return;
      }

      if (event.type === "task.updated") {
        const task = event.payload?.task as TaskSnapshot | undefined;
        if (task) setItems(current => [...current.filter(item => item.id !== "task:" + task.id), {
          id:"task:" + task.id, role:"system", text:`Task · ${task.status} · API ${task.usage.api_calls} · Tokens reserved ${task.usage.reserved_tokens} · ${task.reason}`
        }]);
        return;
      }

      if (event.type === "turn.notice") {
        const message = String(event.payload?.message ?? "").trim();
        if (!message) return;
        const id = "notice:" + event.turn_id + ":" + Date.now() + ":" + Math.random().toString(36).slice(2, 8);
        setItems((current) => [...current, { id, role: "system", text: message }]);
        return;
      }

      if (event.type === "turn.status" && event.turn_id) {
        const message = String(event.payload?.message ?? "正在处理…");
        const id = "status:" + event.turn_id;
        const turnId = event.turn_id;
        const discarded = Number(event.payload?.discard_response_characters ?? 0);
        setItems((current) => {
          const retained = Number.isInteger(discarded) && discarded > 0
            ? discardAssistantTail(current, turnId, discarded) : current;
          const existing = retained.find((item) => item.id === id);
          if (existing) {
            return retained.map((item) =>
              item.id === id ? { ...item, text: message } : item
            );
          }
          return [...retained, { id, role: "system", text: message }];
        });
        return;
      }

      if (event.type === "turn.metrics" && event.turn_id) {
        setItems(current => [...current.filter(item => item.id !== "metrics:" + event.turn_id),
          {id: "metrics:" + event.turn_id, role: "system", text: "", trace: event.payload as TurnTrace}]);
        return;
      }
      if (event.type === "turn.completed" && event.turn_id) {
        const turnId = event.turn_id;
        const fileChanges = readTurnFileChanges(event.payload?.file_changes);
        streamSegments.current.delete(turnId);
        setFollowupNotice(null);
        setApprovals((current) =>
          current.filter((item) => item.turnId !== event.turn_id)
        );
        setRunningTurnId((current) =>
          current === event.turn_id ? null : current
        );

        const verification = event.payload?.verification;
        if (
          verification &&
          typeof verification === "object" &&
          "complete" in verification &&
          !(verification as { complete?: boolean }).complete
        ) {
          const missingValue = (verification as { missing?: unknown }).missing;
          const missing = Array.isArray(missingValue)
            ? missingValue.map(String)
            : [];
          setItems((current) => [
            ...current,
            {
              id: "verification:" + event.turn_id,
              role: "system",
              taskId,
              fileChanges,
              text:
                "未验证 · " +
                (missing.length ? missing.join(", ") : "unknown checks")
            }
          ]);
        } else {
          setItems(current => fileChanges || current.some(item => item.turnId === turnId && item.role === "tool")
            ? [...current, {id:"terminal:"+turnId, role:"system", taskId,text:String(event.payload?.presentation??"本轮执行已结束。"),fileChanges}] : current);
        }
        return;
      }

      if (event.type === "turn.cancelled" && event.turn_id) {
        streamSegments.current.delete(event.turn_id);
        setFollowupNotice(null);
        setApprovals((current) =>
          current.filter((item) => item.turnId !== event.turn_id)
        );
        setRunningTurnId((current) =>
          current === event.turn_id ? null : current
        );
        setItems((current) => [
          ...current,
          {
            id: "system:" + event.turn_id,
            role: "system",
            fileChanges: readTurnFileChanges(event.payload?.file_changes),
            taskId,
            text: "本轮已取消。"
          }
        ]);
        return;
      }

      if (event.type === "turn.failed" && event.turn_id) {
        streamSegments.current.delete(event.turn_id);
        setFollowupNotice(null);
        setApprovals((current) =>
          current.filter((item) => item.turnId !== event.turn_id)
        );
        const message = String(event.payload?.message ?? "本轮执行失败。");
        setRunningTurnId((current) =>
          current === event.turn_id ? null : current
        );
        const systemPolicyStop = event.payload?.code === "SHELL_POLICY_SYSTEM";
        if (!systemPolicyStop) setUiError(message);
        setItems((current) => [
          ...current,
          {
            id: "system:" + event.turn_id,
            role: "system",
            fileChanges: readTurnFileChanges(event.payload?.file_changes),
            taskId,
            text: systemPolicyStop || event.payload?.partial === true ? message : "执行失败：" + message
          }
        ]);
        return;
      }

      if (event.type === "error") {
        // The approval IPC reply closes this specific card and explains the stale click.
        if (event.payload?.code === "APPROVAL_NOT_FOUND") return;
        setUiError(String(event.payload?.message ?? "执行错误"));
      }
    });
  }, [applyProjectSession]);

  useEffect(() => {
    if (status.state !== "ready") {
      return;
    }

    const load = async () => {
      try {
        const [projectEvent, projectListEvent, modelEvent, permissionEvent] =
          await Promise.all([
            window.localAgent.getProject(),
            window.localAgent.listProjects(),
            window.localAgent.listModels(),
            window.localAgent.getPermission()
          ]);

        setProjects(readProjectList(projectListEvent));
        applyProjectSession(projectEvent);
        const loadedPermission = readPermission(permissionEvent);
        if (loadedPermission) {
          setPermissionMode(loadedPermission);
        }

        const providerStatus = readProvider(modelEvent);
        if (providerStatus) {
          setProvider(providerStatus);
          const modelNames = providerStatus.models.map((item) => item.name);
          setSelectedModel((current) => {
            if (current) {
              return providerStatus.models.find(m=>m.legacy_alias===current)?.name || current;
            }
            return providerStatus.default_model ?? "";
          });
        }
      } catch (error) {
        setUiError(String(error));
      }
    };

    void load();
  }, [status.state, applyProjectSession]);

  const selectedProfile = provider?.models.find(model => model.name === selectedModel);
  const contextLabel = useMemo(() => {
    const capacity = contextUsage?.context_window_tokens ?? (selectedModel === 'auto' ? null : selectedProfile?.context_window ?? (selectedProfile ? 32768 : provider?.context_window));
    if (!capacity) {
      return "";
    }
    const windowLabel = capacity >= 1000000 ? (capacity / 1000000).toFixed(capacity===1000000?0:2) + "M" : Math.round(capacity / 1024) + "K";
    if (!contextUsage) {
      return "— / " + windowLabel;
    }
    const used = Math.max(contextUsage.estimated_input_tokens, 0);
    const usedLabel =
      used >= 1024
        ? (used / 1024).toFixed(1) + "K"
        : String(used);
    return usedLabel + " / " + windowLabel;
  }, [provider, contextUsage, selectedProfile, selectedModel]);
  useEffect(() => { setContextUsage(null); setContextCompaction(null); }, [selectedModel, activeThread?.id]);
  const contextPercent = contextUsage && contextUsage.context_window_tokens > 0 ? Math.max(0, Math.min(100, contextUsage.estimated_input_tokens / contextUsage.context_window_tokens * 100)) : null;
  const selectedLabel = selectedModel==='auto' ? `自动选择 · ${unifiedRun?.model || '按任务能力匹配'}` : selectedProfile ? `${selectedProfile.connection_name || ""} / ${selectedProfile.display_name || selectedProfile.model_id || selectedProfile.name}` : selectedModel;
  const modelAvailable = selectedModel==='auto' ? Boolean(provider?.models.some(m=>m.enabled!==false)) : Boolean(selectedModel && selectedProfile && selectedProfile.enabled !== false);
  const providerReady = Boolean(provider?.online && modelAvailable);
  useEffect(() => {
    if (!selectedModel || selectedModel.startsWith("profile:")) return;
    const migrated = provider?.models.find(m=>m.legacy_alias===selectedModel);
    if (migrated) {
      setSelectedModel(migrated.name);
      if (activeThread) void window.localAgent.selectModel(activeThread.id,migrated.name).catch(cause=>setUiError(String(cause)));
    }
  },[selectedModel,provider,activeThread?.id]);

  const openProject = async () => {
    if(personal.sending)return;
    if (runningTurnId) {
      return;
    }
    setUiError(null);
    try {
      const result = await window.localAgent.openProject(
        selectedModel || undefined
      );
      if (result.canceled || !result.event) {
        return;
      }
      applyProjectSession(result.event);
      const openedId = readProjectSession(result.event)?.project.id;
      if(openedId)personal.show("project");
      if (openedId) setExpandedProjectIds(ids => ids.includes(openedId) ? ids : [...ids, openedId]);

      const listEvent = await window.localAgent.listProjects();
      setProjects(readProjectList(listEvent));
    } catch (error) {
      setUiError(String(error));
    }
  };

  const toggleProject = (project: ProjectInfo) => {
    if(personal.sending)return;
    if(!inProject){
      personal.show("project");void selectProject(project);
      setExpandedProjectIds(ids=>ids.includes(project.id)?ids:[...ids,project.id]);return;
    }
    const isExpanded = expandedProjectIds.includes(project.id);
    setExpandedProjectIds((ids) => isExpanded
      ? ids.filter((id) => id !== project.id)
      : [...ids, project.id]);
    if (!isExpanded && workspace?.id !== project.id) {
      void selectProject(project);
    }
  };

  const selectProject = async (project: ProjectInfo) => {
    if (runningTurnId || project.id === workspace?.id) {
      return;
    }

    setUiError(null);
    try {
      const event = await window.localAgent.selectProject(
        project.id,
        selectedModel || undefined
      );
      applyProjectSession(event);

      const listEvent = await window.localAgent.listProjects();
      setProjects(readProjectList(listEvent));
    } catch (error) {
      setUiError(String(error));
    }
  };

  const refreshModels = async () => {
    setUiError(null);
    try {
      const event = await window.localAgent.listModels();
      const next = readProvider(event);
      if (!next) {
        return;
      }
      setProvider(next);
      const names = next.models.map((item) => item.name);
      setSelectedModel((current) => {
        if (current) {
          return next.models.find(m=>m.legacy_alias===current)?.name || current;
        }
        return next.default_model ?? "";
      });
    } catch (error) {
      setUiError(String(error));
    }
  };

  async function addChatToProject(projectId:string) {
    const chat=personal.chat;
    if(!chat?.lines.length||personal.sending||runningTurnId||historyBusy)throw new Error("请等当前对话结束");
    setHistoryBusy(true);
    try{
      const event=await window.localAgent.importChat(projectId,chat.id,chat.model,projectMessages(chat));
      const session=readProjectSession(event);
      if(!session?.activeThread||session.project.id!==projectId||session.messages.length!==chat.lines.length)
        throw new Error("未确认写入目标项目，原聊天已保留");
      if(chat.draft)inputDrafts.current.set(projectId+":"+session.activeThread.id,chat.draft);
      applyProjectSession(event);
      setContextUsage(null);
      setExpandedProjectIds(ids=>ids.includes(projectId)?ids:[...ids,projectId]);
      try{await personal.remove(chat.id);}
      catch{setUiError("已添加到项目，独立聊天副本未能删除。请检查本机存储。");}
      personal.show("project");
    }finally{setHistoryBusy(false);}
  }

  const createThread = async (project: ProjectInfo) => {
    if(personal.sending)return;
    personal.show("project");
    if (runningTurnId || status.state !== "ready") return;
    setUiError(null);
    chatHistory.current.target = {projectId:project.id, threadId:null};
    try {
      if (workspace?.id !== project.id) applyProjectSession(await window.localAgent.selectProject(project.id));
      setExpandedProjectIds(ids => ids.includes(project.id) ? ids : [...ids, project.id]);
      setActiveThread(null);
      setItems([]);
      setContextUsage(null);
      requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>(".composer textarea")?.focus());
    } catch (error) {setUiError(String(error));}
    finally {chatHistory.current.target = null;}
  };

  const ensureConversation = async (prompt:string): Promise<ThreadRecord> => {
    if (activeThread) return activeThread;
    if (!workspace || !prompt.trim()) throw new Error("请输入内容后再创建会话。");
    const event = await window.localAgent.createThread(selectedModel || undefined, prompt);
    const thread = readThread(event);
    if (!thread) throw new Error("服务未确认新会话。");
    return thread;
  };

  const deleteConversation = async () => {
    if (!deletingThread) return;
    const target = deletingThread;
    setDeletingBusy(true); setDeleteError("");
    try {
      if (typeof window.localAgent.deleteThread !== "function") {
        throw new Error("删除接口尚未加载。请完整退出并重新启动更新后的桌面程序；仅刷新页面不会更新后台和预加载进程。模型配置会保留。");
      }
      const event = await window.localAgent.deleteThread(target.thread.id, target.projectId);
      const history = chatHistory.current;
      const retainedBeforeCurrent = history.entries.slice(0, history.index + 1).filter(entry => entry.threadId !== target.thread.id).length;
      history.entries = history.entries.filter(entry => entry.threadId !== target.thread.id);
      history.index = retainedBeforeCurrent - 1;
      setHistoryRevision(revision => revision + 1);
      setThreads(current => current.filter(thread => thread.id !== target.thread.id));
      setProjectThreadCache(cache => ({...cache, [target.projectId]:(cache[target.projectId] ?? []).filter(thread => thread.id !== target.thread.id)}));
      inputDrafts.current.delete(target.projectId + ":" + target.thread.id);
      if (workspace?.id === target.projectId && activeThread?.id === target.thread.id) applyProjectSession(event);
      setDeletingThread(null);
      try {setProjects(readProjectList(await window.localAgent.listProjects()));}
      catch {setUiError("会话已删除，项目列表刷新失败。重新打开项目列表可恢复显示。");}
    } catch (cause) {
      const message = String(cause);
      setDeleteError(/No handler registered|UNKNOWN_MESSAGE_TYPE|Unsupported message type: thread.delete/.test(message)
        ? "当前桌面进程或后台尚未加载删除接口。请完整退出本应用，重新构建并启动更新后的源码版本；无需重填模型配置。"
        : message);
    }
    finally {setDeletingBusy(false);}
  };

  const removeProject = async () => {
    if (!removingProject) return;
    const target = removingProject;
    setRemovingBusy(true); setRemoveError("");
    try {
      if (typeof window.localAgent.removeProject !== "function") throw new Error("移出接口尚未加载，请完整退出并重启更新后的应用；仅刷新页面不够。");
      const event = await window.localAgent.removeProject(target.id);
      setProjects(readProjectList(event));
      setExpandedProjectIds(ids => ids.filter(id => id !== target.id));
      setProjectThreadCache(cache => {const next = {...cache}; delete next[target.id]; return next;});
      const history = chatHistory.current;
      const retainedBeforeCurrent = history.entries.slice(0, history.index + 1).filter(entry => entry.projectId !== target.id).length;
      history.entries = history.entries.filter(entry => entry.projectId !== target.id);
      history.index = retainedBeforeCurrent - 1;
      if (history.target?.projectId === target.id) history.target = null;
      setHistoryRevision(revision => revision + 1);
      if (event.payload?.active_changed === true || workspace?.id === target.id) {
        if (readProjectSession(event)) applyProjectSession(event);
        else {
          setWorkspace(null); setActiveThread(null); setThreads([]); setItems([]); setContextUsage(null);
        }
        setGitOpen(false); setTaskOpen(false); setPlanOpen(false); setContextOpen(false); setDiagnosticsOpen(false);
      }
      setRemovingProject(null);
      requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>(".composer textarea:not(:disabled)")?.focus());
    } catch (cause) {
      const message = String(cause);
      setRemoveError(/No handler registered|UNKNOWN_MESSAGE_TYPE|Unsupported message type: project.remove/.test(message)
        ? "后台尚未加载移出接口，请完整退出并重启更新后的源码版应用。配置和项目文件会保留。" : message);
    } finally {setRemovingBusy(false);}
  };

  const loadThread = async (thread: ThreadRecord) => {
    if (runningTurnId || !workspace) {
      return;
    }

    setUiError(null);
    try {
      const event = await window.localAgent.getThread(thread.id);
      const loadedThread = readThread(event) ?? thread;
      const rawMessages = event.payload?.messages;
      const messages = Array.isArray(rawMessages)
        ? (rawMessages as StoredMessage[])
        : [];

      setActiveThread(loadedThread);
      setSelectedModel(
        loadedThread.active_model ?? provider?.default_model ?? ""
      );
      setItems(historyItems(workspace.id, loadedThread.id, messages));
    } catch (error) {
      setUiError(String(error));
    }
  };

  const openProjectThread = async (project: ProjectInfo, thread: ThreadRecord) => {
    if(personal.sending)return;
    personal.show("project");
    if (runningTurnId) return;
    chatHistory.current.target = {projectId:project.id, threadId:thread.id};
    try {
      if (workspace?.id !== project.id) {
        const selected = await window.localAgent.selectProject(project.id);
        applyProjectSession(selected);
      }
      const event = await window.localAgent.getThread(thread.id);
      const loaded = readThread(event) ?? thread;
      setActiveThread(loaded);
      setSelectedModel(loaded.active_model ?? provider?.default_model ?? "");
      setItems(historyItems(project.id, loaded.id, (event.payload?.messages ?? []) as StoredMessage[]));
      setContextUsage(null);
    } catch (error) {setUiError(String(error));}
    finally {chatHistory.current.target = null;}
  };

  const navigateChat = async (direction:-1 | 1) => {
    if (historyBusy || runningTurnId || status.state !== "ready") return;
    if (settingsOpen && direction === -1) {setSettingsOpen(false); void refreshModels(); return;}
    if(!inProject){if(!personal.sending)personal.show("project");return;}
    const history = chatHistory.current;
    const index = history.index + direction;
    const target = history.entries[index];
    if (!target) return;
    setHistoryBusy(true); setUiError(null);
    history.target = target;
    const previousIndex = history.index;
    history.index = index;
    try {
      let selected:AgentEnvelope | null = null;
      if (workspace?.id !== target.projectId) selected = await window.localAgent.selectProject(target.projectId);
      if (target.threadId) {
        const event = await window.localAgent.getThread(target.threadId);
        const thread = readThread(event);
        if (!thread) throw new Error("会话已不可用。");
        if (selected) applyProjectSession(selected);
        setActiveThread(thread);
        setSelectedModel(thread.active_model ?? provider?.default_model ?? "");
        setItems(historyItems(target.projectId, thread.id, (event.payload?.messages ?? []) as StoredMessage[]));
      } else {
        if (selected) applyProjectSession(selected);
        setActiveThread(null); setItems([]);
      }
      setContextUsage(null); setSettingsOpen(false);
    } catch (error) {history.index = previousIndex; history.target = null; setUiError(String(error));}
    finally {setHistoryBusy(false); setHistoryRevision(revision => revision + 1);}
  };

  const commitThreadRename = async (title:string) => {
    if (!renamingThread) return;
    const target = renamingThread;
    if (!title || title === target.thread.title) return;
    const event = await window.localAgent.renameThread(target.thread.id, title, target.projectId);
    const updated = readThread(event);
    if (!updated) throw new Error("服务未确认新的会话名称。");
    setThreads((items) => items.map((item) => item.id === updated.id ? updated : item));
    setProjectThreadCache((cache) => ({
      ...cache,
      [target.projectId]: (cache[target.projectId] ?? []).map((item) =>
        item.id === updated.id ? updated : item)
    }));
    setActiveThread((item) => item?.id === updated.id ? updated : item);
  };

  const changePermission = async (mode: PermissionMode) => {
    setUiError(null);
    try {
      const event = await window.localAgent.setPermission(mode,{scope:"current"});
      const next = readPermission(event);
      if (next) {
        setPermissionMode(next);
      }
    } catch (error) {
      setUiError(String(error));
    }
  };

  const respondApproval = async (
    approval: ApprovalRequest,
    decision: "allow_once" | "allow_turn" | "deny"
  ) => {
    if (approvalReplies.current.has(approval.id)) return;
    approvalReplies.current.add(approval.id);
    setApprovals(current=>current.map(item=>item.id===approval.id?{...item,responding:true}:item));
    setUiError(null);
    try {
      const reply = await window.localAgent.respondApproval(
        approval.id,
        decision,
        approval.turnId
      );
      setApprovals((current) =>
        current.filter((item) => item.id !== approval.id)
      );
      if (reply.payload?.status === "closed")
        setUiError("这条审批已结束，本次点击没有再次执行命令。请查看对应工具的执行结果。");
    } catch {
      setApprovals(current=>current.map(item=>item.id===approval.id?{...item,responding:false}:item));
      setUiError("无法确认审批是否送达，请先核对任务状态和工具执行结果。");
    } finally {
      approvalReplies.current.delete(approval.id);
    }
  };

  const changeModel = async (model: string) => {
    setSelectedModel(model);
    setUiError(null);
    if (!activeThread) {
      return;
    }
    try {
      await window.localAgent.selectModel(activeThread.id, model);
    } catch (error) {
      setUiError(String(error));
    }
  };

  const replaceImages=(images:DraftImage[],owner=inputOwner)=>{
    if(images.length)imageDrafts.current.set(owner,images);
    else imageDrafts.current.delete(owner);
    if(activeInputOwner.current===owner)setDraftImages(images);
  };
  const addImages=async(load:(current:DraftImage[])=>Promise<DraftImage[]>)=>{
    const owner=inputOwner;
    if(!owner || sendingRef.current || loadingImages.current.has(owner))return;
    const current=imageDrafts.current.get(owner);
    loadingImages.current.add(owner);
    try{
      const images=await load(current??[]);
      if(imageDrafts.current.get(owner)===current && !sendingRef.current) replaceImages(images,owner);
    }catch(error){setUiError(String(error));}
    finally {loadingImages.current.delete(owner);}
  };
  const addImageFiles=(files:File[])=>addImages(async current=>{
    if(files.some(file=>file.size>50*1024*1024) || files.length+current.length>4 ||
      files.reduce((bytes,file)=>bytes+file.size,current.reduce((bytes,file)=>bytes+file.source.size,0))>80*1024*1024)
      throw new Error("最多四张，单张原图不得超过 50 MiB，合计不得超过 80 MiB");
    return window.localAgent.validateChatImages(await Promise.all(files.map(async file=>({
      name:file.name||"clipboard.png",bytes:new Uint8Array(await file.arrayBuffer()),
    }))),current);
  });
  useEffect(()=>{
    if(computerOwner.current!==null && computerOwner.current!==inputOwner){
      computerOwner.current=null;
      setComputerPacket(undefined);setComputerMode(false);
      setComputerFrame("");
      setComputerLog([]);
      setComputerStatus("");
      if(computerBusy) void window.localAgent.computerStop();
    }
  },[inputOwner,computerBusy]);

  const startComputer=async()=>{
    if(computerBusy || sendingRef.current || runningTurnId || conversationTasks.active || !input.trim())return;
    computerOwner.current=inputOwner;
    setComputerFrame("");
    setComputerLog([]);
    setComputerPacket(undefined);
    setComputerBusy(true);
    setComputerStatus("正在读取当前模型配置…");
    const unsubscribe=window.localAgent.computerProgress(line=>{
      if(computerOwner.current!==inputOwner)return;
      if(line.startsWith("@panel:")){
        const packet=JSON.parse(line.slice(7)) as PanelEvent;
        setComputerPacket(packet);
        if(packet.event==="select")setComputerFrame("");
        return;
      }
      if(line.startsWith("data:image/jpeg;base64,")){
        setComputerFrame(line);
        return;
      }
      setComputerStatus(line);
      setComputerLog(entries=>[...entries.slice(-99),line]);
    });
    try {
      const result=await window.localAgent.computerStart(selectedModel,input.trim());
      if(computerOwner.current===inputOwner)setComputerStatus(result);
    } catch(error) {
      if(computerOwner.current===inputOwner)setComputerStatus(String(error));
    } finally {
      unsubscribe();
      setComputerPacket(old=>old?.event==="report"?old:undefined);
      setComputerBusy(false);
    }
  };
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if(computerBusy)return;
    if(computerMode){
      if(draftImages.length || !modelAvailable || scheduleDraftBusy || skillDraftBusy || status.state!=="ready")return;
      await startComputer();return;
    }
    const attached=draftImages;
    const original=input.trim();
    const prompt = original || (attached.length ? IMAGE_PROMPT : "");
    if(/(?:保存|整理|封装|生成|制作).{0,32}(?:技能|\bSkill\b)/i.test(original)&&workspace&&
      !attached.length&&!runningTurnId&&!conversationTasks.active&&!sendingRef.current){
      if(skillDraftBusy||scheduleDraftBusy)return;
      setUiError(null);
      setSkillDraftBusy(true);
      try{
        const thread=await ensureConversation(prompt);
        const result=await window.localAgent.draftSkill({goal:prompt,profileId:selectedModel,projectId:workspace.id,threadId:thread.id});
        if(activeInputOwner.current!==workspace.id+":"+thread.id)return;
        setItems(previous=>[...previous,{id:crypto.randomUUID(),role:"user",text:prompt},
          {id:crypto.randomUUID(),role:"agent",text:"技能草稿待确认",skillDraft:result}]);
        setInput("");inputDrafts.current.delete(inputOwner);
      }catch(error){setUiError(String(error));}
      finally{setSkillDraftBusy(false);}
      return;
    }
    if(isScheduleIntent(original)&&workspace&&!attached.length&&!runningTurnId&&!conversationTasks.active&&!sendingRef.current){
      if(scheduleDraftBusy)return;
      setScheduleDraftBusy(true);
      try{
        const thread=await ensureConversation(prompt);
        const result=await window.localAgent.scheduler("draft",{text:prompt,profile_id:selectedModel,
          project_id:workspace.id,source_thread_id:thread.id,script_candidates:items.slice(-40).flatMap(item=>completedScripts(item.tool))});
        setItems(previous=>[...previous,{id:crypto.randomUUID(),role:"user",text:prompt},
          {id:crypto.randomUUID(),role:"agent",text:"定时任务草稿待确认",schedule:result.task as Partial<ScheduledTask>,
            scheduleRequests:typeof result.model_requests==="number"?result.model_requests:undefined}]);
        setInput("");
        inputDrafts.current.delete(inputOwner);
      }catch(error){setUiError(String(error));}
      finally{setScheduleDraftBusy(false);}
      return;
    }
    if (
      !workspace ||
      !prompt ||
      historyBusy ||
      !providerReady
      || sendingRef.current
      || loadingImages.current.has(inputOwner)
      || Boolean(attached.length && (visionState!=="supported" || runningTurnId || conversationTasks.active))
    ) {
      return;
    }

    setUiError(null);
    sendingRef.current = true;
    const userItemId = "user:" + Date.now();
    const appending=Boolean(runningTurnId || conversationTasks.active);
    autoFollowRef.current = true;
    setShowJumpToBottom(false);
    inputDrafts.current.delete(inputOwner);
    let boundThread = activeThread;
    try {
      boundThread = await ensureConversation(prompt);
      const owner=workspace.id+":"+boundThread.id;
      setItems(current => [...current, {id:userItemId, role:"user", text:prompt,images:attached}]);
      if(appending){
        const retry=followupRetryRef.current;
        const id=retry?.owner===inputOwner && retry.prompt===prompt ? retry.id : crypto.randomUUID();
        followupRetryRef.current={owner:inputOwner,prompt,id};
        setFollowupNotice('追加需求已提交，等待 OpenCode 确认送达。');
        if(conversationTasks.active)await window.localAgent.taskRequest(boundThread.id,'task.append',{task_id:conversationTasks.active.id,prompt,message_id:id});
        else await window.localAgent.appendTurn(boundThread.id,runningTurnId!,prompt,id);
        followupRetryRef.current=undefined;
      }else{
        if(attached.length){
          imageSend.current={thread:boundThread.id,owner,prompt:original,images:attached};
          replaceImages([],inputOwner);
        }
        await window.localAgent.startTurn(boundThread.id,prompt,selectedModel,true,undefined,undefined,attached.length?attached:undefined);
      }
      setInput(current => current.trim() === original ? "" : current);
    } catch (error) {
      const owner=workspace.id + ":" + (boundThread?.id ?? "draft");
      inputDrafts.current.set(owner, original);
      setInput(current => current || original);
      if(attached.length){imageSend.current=null;replaceImages(attached,owner);}
      setUiError(String(error));
      if(appending)setFollowupNotice(null);
      else setRunningTurnId(null);
      setItems(current => current.filter(item => item.id !== userItemId));
    } finally {
      sendingRef.current = false;
    }
  };

  const stop = async () => {
    if (conversationTasks.active && activeThread) {
      await window.localAgent.taskRequest(activeThread.id,'task.cancel',{task_id:conversationTasks.active.id}).catch(error=>setUiError(String(error)));
      return;
    }
    if (!runningTurnId) {
      return;
    }
    try {
      await window.localAgent.cancelTurn(runningTurnId);
    } catch (error) {
      setUiError(String(error));
    }
  };

  const [terminalProject,setTerminalProject]=useState("");
  const [terminalOpen,setTerminalOpen]=useState(false);
  const [modelSearchOpen,setModelSearchOpen]=useState(false);
  const questions=useMemo(()=>items.filter(item=>item.role==="user"),[items]);
  useEffect(()=>{
    setTerminalProject("");setTerminalOpen(false);
  },[workspace?.id]);
  const toggleTerminal=()=>{
    if(!workspace||settingsOpen||!inProject)return;
    setGitOpen(false);setTaskOpen(false);setPlanOpen(false);setContextOpen(false);setDiagnosticsOpen(false);
    setTerminalProject(workspace.id);setTerminalOpen(value=>!value);
  };
  useEffect(()=>{
    function shortcut(event:KeyboardEvent){
      if(event.ctrlKey&&event.code==="Backquote"&&!event.repeat&&!document.querySelector("dialog[open]")){
        event.preventDefault();toggleTerminal();
      }
    }
    window.addEventListener("keydown",shortcut);
    return ()=>window.removeEventListener("keydown",shortcut);
  },[workspace?.id,settingsOpen,inProject]);

  const togglePanel = (panel: "git" | "task" | "plan" | "context" | "diagnostics" | "settings") => {
    setTerminalOpen(false);
    setGitOpen(panel === "git" && !gitOpen);
    setTaskOpen(panel === "task" && !taskOpen);
    setPlanOpen(panel === "plan" && !planOpen);
    setContextOpen(panel === "context" && !contextOpen);
    setDiagnosticsOpen(panel === "diagnostics" && !diagnosticsOpen);
    setSettingsOpen(panel === "settings" && !settingsOpen);
    if (settingsOpen) void refreshModels();
  };

  const editAction = (action:string) => {
    if (lastEditorRef.current?.isConnected) lastEditorRef.current.focus({preventScroll:true});
    void window.localAgent.menuAction(action).catch(cause => setUiError(String(cause)));
  };

  return (
    <div className={"app-shell" + (sidebarCollapsed ? " sidebar-collapsed" : "")}>
      {skillsCenterOpen&&<SkillsSettingsSection running={runningTurnId!==null} initialDraft={skillEditorDraft}
        onClose={()=>{setSkillsCenterOpen(false);setSkillEditorDraft(undefined);}} onAddTask={(name,scope,website)=>{
          setScheduleEdit({title:name,kind:"smart",body:website?"执行已授权的网站工作流":"使用技能 "+name+" 分析所选范围并生成报告",
            timeout:0,project_id:workspace?.id,source_thread_id:activeThread?.id,
            options:{...blankProgram(),...(website?{workflow:blankWorkflow(name,scope)}:{skills:[name],native_skill:{name,scope}})}});
          setSkillsCenterOpen(false);setSkillEditorDraft(undefined);setTaskCenterOpen(true);
        }} />}
      {taskCenterOpen && <TaskCenter initialTask={scheduleEdit}
        onNavigate={async(projectId,threadId)=>{
          if(personal.sending)return;
          personal.show("project");
          if(runningTurnId)throw new Error("请先结束当前聊天回合");
          const project=projects.find(item=>item.id===projectId);
          if(!project)throw new Error("关联工程已不可用");
          if(!threadId){await selectProject(project);return;}
          const thread=readThread(await window.localAgent.getThread(threadId));
          if(!thread)throw new Error("来源会话已不可用");
          await openProjectThread(project,thread);
        }}
        onClose={()=>{setTaskCenterOpen(false);setScheduleEdit(undefined);}} />}
        <header className="topbar" aria-label="Window title bar">
          <div className="window-navigation">
            <button type="button" aria-label="Go back" title="后退" disabled={historyBusy || Boolean(runningTurnId||personal.sending) || status.state !== "ready" || (!settingsOpen && inProject && chatHistory.current.index <= 0)} onClick={() => void navigateChat(-1)}><Icon name="back" /></button>
            <button type="button" aria-label="Go forward" title="前进" disabled={historyBusy || Boolean(runningTurnId) || status.state !== "ready" || chatHistory.current.index >= chatHistory.current.entries.length - 1} onClick={() => void navigateChat(1)}><Icon name="forward" /></button>
            <button type="button" aria-label="Toggle sidebar" title="切换侧栏" aria-controls="project-sidebar" aria-expanded={!sidebarCollapsed} onClick={() => setSidebarCollapsed(value => !value)}><Icon name="sidebar" /></button>
          </div>
          <nav className="app-menubar" role="menubar" aria-label="Application menu">
            <ActionMenu label="引擎" className="app-menu-button" menuBarItem actions={[
              {label:"工程 Git 差异",disabled:!inProject||!window.localAgent.readProjectDiff||Boolean(runningTurnId),onSelect:()=>setProjectDiffOpen(true)},
              {label:"工程搜索",disabled:!inProject||!window.localAgent.searchProject||Boolean(runningTurnId),onSelect:()=>setProjectSearchOpen(true)},
              {label:"OpenCode " + (engineStatus?.engines.find(engine=>engine.id==="opencode")?.version ?? "v2.2.6") + (engineStatus ? "（当前）" : "（状态未确认）"), disabled:true, onSelect:()=>{}}
            ]}>引擎</ActionMenu>
            <ActionMenu label="文件" className="app-menu-button" menuBarItem actions={[
              {label:"新聊天",disabled:Boolean(runningTurnId||personal.sending)||settingsOpen,onSelect:()=>openChat()},
              {label:"添加现有文件夹…", disabled:status.state !== "ready" || Boolean(runningTurnId||personal.sending), onSelect:() => void openProject()},
              {label:"新建项目…", disabled:status.state !== "ready" || Boolean(runningTurnId||personal.sending), onSelect:() => setNewProjectOpen(true)},
              {label:"新建会话", disabled:!workspace || Boolean(runningTurnId||personal.sending) || status.state !== "ready", onSelect:() => {if (workspace) void createThread(workspace);}},
              {label:"退出", onSelect:() => void window.localAgent.menuAction("quit").catch(cause => setUiError(String(cause)))}
            ]}>文件</ActionMenu>
            <ActionMenu label="编辑" className="app-menu-button" menuBarItem actions={[
              {label:"撤销", onSelect:() => editAction("undo")},
              {label:"重做", onSelect:() => editAction("redo")},
              {label:"剪切", onSelect:() => editAction("cut")},
              {label:"复制", onSelect:() => editAction("copy")},
              {label:"粘贴", onSelect:() => editAction("paste")},
              {label:"全选", onSelect:() => editAction("selectAll")}
            ]}>编辑</ActionMenu>
            <ActionMenu label="视图" className="app-menu-button" menuBarItem actions={[
              {label:"切换终端",disabled:!workspace||settingsOpen||!inProject,onSelect:toggleTerminal},
              {label:"浅色模式", onSelect:() => setTheme("light")},
              {label:"深色模式", onSelect:() => setTheme("dark")},
              {label:"放大", onSelect:() => void window.localAgent.menuAction("zoomIn")},
              {label:"缩小", onSelect:() => void window.localAgent.menuAction("zoomOut")},
              {label:"实际大小", onSelect:() => void window.localAgent.menuAction("zoomReset")}
            ]}>视图</ActionMenu>
            <ActionMenu label="帮助" className="app-menu-button" menuBarItem actions={[
              {label:"使用文档", onSelect:() => void window.localAgent.menuAction("guide").catch(cause => setUiError(String(cause)))},
              {label:"诊断", onSelect:() => togglePanel("diagnostics")},
              {label:"关于 Local Coding Agent", onSelect:() => void window.localAgent.menuAction("about").catch(cause => setUiError(String(cause)))}
            ]}>帮助</ActionMenu>
          </nav>
        </header>

      <aside className="sidebar" id="project-sidebar">
        <div className="brand">
          <span className="brand-mark" aria-hidden="true">LC</span>
          <span className="brand-copy"><strong>Local Coding Agent</strong></span>
        </div>

        <div className="sidebar-scroll">
          <PersonalNav state={personal} blocked={Boolean(runningTurnId||historyBusy||computerBusy||skillDraftBusy||scheduleDraftBusy)}
            newChat={()=>openChat()} tasks={()=>setTaskCenterOpen(true)} skills={()=>setSkillsCenterOpen(true)}
            settings={personalSettings} threads={projects.flatMap(project=>
              (workspace?.id===project.id?threads:projectThreadCache[project.id]??project.threads??[]).map(thread=>({
                title:thread.title,detail:project.name,select:()=>void openProjectThread(project,thread)
              })))}/>
          <div className="project-section" inert={!!personal.sending}>
          <div className="projects-heading">
            <span>工程</span>
            <ActionMenu label="添加工程" className="icon-button" disabled={status.state !== "ready" || Boolean(runningTurnId)}
              actions={[
                {label:"打开已有目录", onSelect:() => void openProject()},
                {label:"新建工程", onSelect:() => setNewProjectOpen(true)}
              ]}><Icon name="folder" /></ActionMenu>
          </div>
          <div className="project-tree">
            {projects.length === 0 ? (
              <div className="empty-list">还没有打开工程</div>
            ) : projects.map((project) => (
              <div className="project-group" key={project.id}>
                <div className="project-row">
                <button className={"project-tree-header " + (inProject&&workspace?.id === project.id ? "active" : "")}
                  disabled={Boolean(runningTurnId)} title={project.path}
                  aria-expanded={expandedProjectIds.includes(project.id)}
                  onClick={() => toggleProject(project)}>
                  <Icon name="folder" />
                  <span className="project-tree-name">{project.name}</span>
                  <span className="project-tree-chevron" aria-hidden="true">{expandedProjectIds.includes(project.id) ? "⌄" : "›"}</span>
                </button>
                <ActionMenu label={"项目操作：" + project.name} className="icon-button project-actions" actions={[
                  {label:"新建会话", disabled:status.state !== "ready" || Boolean(runningTurnId) || historyBusy, onSelect:() => void createThread(project)},
                  {label:window.localAgent.platform === "win32" ? "在文件资源管理器中打开" : "在文件管理器中打开", disabled:status.state !== "ready", onSelect:() => void window.localAgent.openProjectFolder(project.id).catch(cause => setUiError(String(cause)))},
                  {label:"复制项目路径", onSelect:() => void window.localAgent.copyText(project.path).catch(cause => setUiError(String(cause)))},
                  {label:expandedProjectIds.includes(project.id) ? "折叠会话" : "展开会话", onSelect:() => setExpandedProjectIds(ids => ids.includes(project.id) ? ids.filter(id => id !== project.id) : [...ids,project.id])},
                  {label:"移出项目", danger:true, separatorBefore:true, disabled:status.state !== "ready" || historyBusy || (Boolean(runningTurnId) && workspace?.id === project.id), onSelect:() => {setRemoveError(""); setRemovingProject(project);}}
                ]}><Icon name="more" /></ActionMenu>
                <button type="button" className="icon-button project-new-chat" aria-label={"New chat in " + project.name} title="新建会话"
                  disabled={status.state !== "ready" || Boolean(runningTurnId)} onClick={() => void createThread(project)}><Icon name="compose" /></button>
                </div>
                {expandedProjectIds.includes(project.id) && (
                  <div className="project-tree-threads">
                    {(workspace?.id === project.id ? threads : (projectThreadCache[project.id] ?? [])).length === 0 ? (
                      <div className="empty-list">暂无会话</div>
                    ) : (workspace?.id === project.id ? threads : (projectThreadCache[project.id] ?? [])).map((thread) => (
                      <ThreadItem key={thread.id} title={thread.title} active={inProject&&workspace?.id === project.id && activeThread?.id === thread.id}
                        disabled={Boolean(runningTurnId)} onOpen={() => void openProjectThread(project, thread)}
                        onRename={trigger => setRenamingThread({projectId:project.id, thread, trigger})}
                        onDelete={() => {setDeleteError(""); setDeletingThread({projectId:project.id, thread});}} />
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>
          </div>
        </div>

        <div className="sidebar-footer">
          <button type="button" className={"sidebar-settings" + (settingsOpen ? " active" : "")} disabled={!!personal.sending}
            onClick={() => togglePanel("settings")}><Icon name="settings" />设置</button>
        </div>
      </aside>

      <main className={"workspace"+(!inProject?" personal-active":"")}>
        {!inProject&&!settingsOpen&&(personal.area==="chat"&&personal.chat?
          <PersonalChat state={personal} models={provider?.models??[]} defaultModel={selectedModel||""} ready={status.state==="ready"&&!historyBusy}
            projects={projects} addToProject={addChatToProject}
            settings={()=>personalSettings("models")} saveNote={saveReply}/>:
          <div className="personal-page personal-scroll">
            {personal.area==="finance"?<Finance ask={openChat}/>:personal.area==="space"?<PersonalSpace ask={openChat}/>:
              <Plugins mcp={()=>personalSettings("mcp")}/>}
          </div>)}
        <header className="chat-header" aria-label="Conversation toolbar">
          <div className="chat-header-title">
            <Icon name="folder" />
            <strong title={activeThread?.title ?? "Local Coding Agent"}>{activeThread?.title ?? "新会话"}</strong>
            {workspace ? <span title={workspace.path}>{workspace.name}</span> : null}
          </div>
          <div className="chat-header-actions">
            <ActionMenu label="打开" className="header-open" disabled={!workspace}
              actions={[{label:window.localAgent.platform === "win32" ? "在文件资源管理器中打开" : "在文件管理器中打开",
                onSelect:() => {void window.localAgent.openProjectFolder().catch(cause => setUiError(String(cause)));}}]}>
              <Icon name="open" /><span>打开</span><Icon name="chevron" />
            </ActionMenu>
            <button type="button" className={"icon-button" + (gitOpen ? " active" : "")} aria-label="Git" title="查看变更"
              disabled={!workspace} onClick={() => togglePanel("git")}><Icon name="changes" /></button>
            <button type="button" className={"icon-button" + (taskOpen ? " active" : "")} aria-label="Task" title="自主任务"
              disabled={!workspace} onClick={() => togglePanel("task")}><Icon name="task" /></button>
            <button type="button" className={"icon-button" + (contextOpen ? " active" : "")} aria-label="Context" title="上下文"
              disabled={!activeThread} onClick={() => togglePanel("context")}><Icon name="context" /></button>
            <button type="button" className={"icon-button"+(terminalOpen?" active":"")} title="终端 (Ctrl + 反引号)" aria-label="终端"
              disabled={!workspace} aria-pressed={terminalOpen} onClick={toggleTerminal}><Icon name="terminal"/></button>
            <ActionMenu label="更多" className="icon-button" actions={[
              ...(window.localAgent.computerAvailable?[{label:computerMode?"退出电脑操作":"电脑操作（调试）",
                disabled:computerBusy||!!draftImages.length||!!runningTurnId||!!conversationTasks.active||skillDraftBusy||scheduleDraftBusy,
                onSelect:()=>setComputerMode(v=>!v)}]:[]),
              {label:"任务计划", disabled:!activeThread, onSelect:() => togglePanel("plan")},
              {label:"运行诊断", onSelect:() => togglePanel("diagnostics")},
              {label:"刷新模型", onSelect:() => void refreshModels()},
              {label:"切换明暗主题", onSelect:() => setTheme(theme === "dark" ? "light" : "dark")}
            ]}><Icon name="more" /></ActionMenu>
          </div>
        </header>


        <div className={"conversation-shell" + (gitOpen || planOpen || taskOpen || contextOpen || diagnosticsOpen ? " with-panel" : "")}>
          <section
            ref={conversationRef}
            className={"conversation"+(questions.length?" has-questions":"")}
            onScroll={handleConversationScroll}
          >
          {items.length === 0 && approvals.length === 0 ? (
            <div className="welcome-card">
              <h1>{workspace?"今天想做什么？":"打开一个工程"}</h1>
              {!workspace&&<>
                <FirstRunCard ready={status.state==='ready'} onModels={()=>setSettingsOpen(true)}/>
                <div className="welcome-actions">
                  <ActionMenu label="添加工程" className="welcome-add-project" disabled={status.state !== "ready"}
                    actions={[
                      {label:"打开已有目录", onSelect:() => void openProject()},
                      {label:"新建工程", onSelect:() => setNewProjectOpen(true)}
                    ]}><Icon name="folder" />添加工程</ActionMenu>
                </div>
              </>}

              {status.state === "ready" && !provider?.online ? (
                <div className="provider-warning">
                  <strong>模型服务不可用</strong>
                  <span>
                    {provider?.error?.message ??
                      "请在设置的「模型与连接」中检查服务地址和模型。"}
                  </span>
                </div>
              ) : null}
            </div>
          ) : (
            <div className="message-list">
              {groupShells(items).map((item) =>
                item.trace ? <ExecutionSummary key={item.id} trace={item.trace} /> : item.role === "reasoning" ? (
                  <details key={item.id} className="message system message-reasoning">
                    <summary>模型思考</summary>
                    <MessageContent text={item.text} markdown={false} />
                  </details>
                ) : item.role === "tool" && item.tool ? (
                  <ToolCard key={item.id} tool={item.tool} shells={item.shells}>
                    {workspace&&[...new Set(completedScripts(item.tool))].slice(0,3).map(file=><div key={file} className="scheduler-row">
                        <button type="button" onClick={()=>void window.localAgent.scheduler("script_draft",{
                          file,project_id:workspace.id,source_thread_id:activeThread?.id,
                        }).then(result=>{setScheduleEdit(result.task as Partial<ScheduledTask>);setTaskCenterOpen(true);}).catch(error=>setUiError(String(error)))}>
                          添加到任务中心
                        </button>
                        <button type="button" onClick={()=>void window.localAgent.scheduler("script_skill_draft",{
                          file,project_id:workspace.id,source_thread_id:activeThread?.id,
                        }).then(result=>{
                          if(activeInputOwner.current!==workspace.id+":"+activeThread?.id)return;
                          setSkillEditorDraft({name:String(result.name),manifest:String(result.manifest)});setSkillsCenterOpen(true);
                        }).catch(error=>setUiError(String(error)))}>从已写入脚本创建技能草稿</button>
                        </div>)}
                  </ToolCard>
                ) : (
                  <div key={item.id} data-question={item.role==="user"?item.id:undefined} className={"message " + item.role + (item.fileChanges ? " turn-file-result" : "")}>
                    {item.role!=="user" && <div className="message-role">{item.role==="agent"?"助手":"系统"}</div>}
                    <FileScopeContext.Provider value={workspace&&activeThread?{projectId:workspace.id,threadId:activeThread.id,taskId:item.taskId}:undefined}>
                    <MessageContent text={item.text} markdown={item.role === "agent"} privateChat={item.personalOrigin}/>
                      {item.fileChanges && <TurnFileList changes={item.fileChanges} />}
                    </FileScopeContext.Provider>
                    {item.skillDraft&&<section className="scheduler-item" data-model-requests={item.skillDraft.model_requests}>
                      <strong>{item.skillDraft.name}</strong>
                      <details><summary>查看生成的 SKILL.md</summary><pre>{item.skillDraft.manifest}</pre></details>
                      <button type="button" onClick={()=>{setSkillEditorDraft(item.skillDraft);setSkillsCenterOpen(true);}}>编辑并确认技能</button>
                      <button type="button" onClick={()=>setItems(previous=>previous.filter(value=>value.id!==item.id))}>取消技能草稿</button>
                    </section>}
                    {item.schedule&&<section className="scheduler-item" data-model-requests={item.scheduleRequests}>
                      <strong>{item.schedule.title}</strong><p>{item.schedule.body}</p>
                      <p>{item.schedule.rule?.time??(item.schedule.rule?.minutes?item.schedule.rule.minutes+" 分钟间隔":"")}
                        {item.schedule.next_run_at?" · 下次 "+new Date(item.schedule.next_run_at).toLocaleString():""}</p>
                      <button type="button" onClick={()=>{setScheduleEdit({...item.schedule,enabled:true});setTaskCenterOpen(true);}}>编辑并确认任务</button>
                      <button type="button" onClick={()=>setItems(previous=>previous.filter(value=>value.id!==item.id))}>取消草稿</button>
                    </section>}
                    {item.images?.length?<div className="chat-image-list">{item.images.map((image,index)=>
                      <ChatImageTile key={"id" in image?image.id:index} image={image} thread={activeThread?.id}/>)}</div>:null}
                  </div>
                )
              )}
              {approvals.map((approval) => (
                <div key={approval.id} className="approval-card">
                  <div className="approval-header">
                    <strong>等待审批</strong>
                    <span>{approval.risk}</span>
                  </div>
                  <div className="approval-tool">{approval.tool}</div>
                  <pre>{stringifyArguments(approval.arguments)}</pre>
                  <p>{approval.reason}</p>
                  {approval.expiresAt && <p>有效期至 {new Date(approval.expiresAt).toLocaleTimeString("zh-CN")}</p>}
                  <div className="approval-actions">
                    <button
                      type="button"
                      disabled={approval.responding}
                      onClick={() =>
                        void respondApproval(approval, "allow_once")
                      }
                    >
                      允许一次
                    </button>
                    {!approval.onceOnly && <button
                      type="button"
                      disabled={approval.responding}
                      onClick={() =>
                        void respondApproval(approval, "allow_turn")
                      }
                    >
                      本轮允许
                    </button>}
                    <button
                      type="button"
                      disabled={approval.responding}
                      className="deny-button"
                      onClick={() => void respondApproval(approval, "deny")}
                    >
                      拒绝
                    </button>
                  </div>
                </div>
              ))}
          {unifiedRun ? <UnifiedProgress run={unifiedRun} onPause={()=>{
            if(activeThread)void window.localAgent.taskRequest(activeThread.id,'task.runtime.pause',{run_id:unifiedRun.id}).catch(error=>setUiError(String(error)));
          }} onPlan={()=>togglePanel('plan')} onDiagnostics={()=>togglePanel('diagnostics')} onExport={async()=>{
            if(!activeThread)throw new Error('没有当前会话');
            return (await window.localAgent.taskRequest(activeThread.id,'task.runtime.diagnostics',{run_id:unifiedRun.id})).payload || {};
          }} onResume={()=>{
            const planId=unifiedRun.recovery_plan_id || unifiedRun.plan_id;
            if (!activeThread || runningTurnId ||
                !window.confirm('请先核对项目文件、Diff 和中断日志。确认继续原任务的未完成步骤？已完成操作不会自动重放。')) return;
            void (async()=>{
              if(!planId) throw new Error('没有可绑定的历史计划，请先核对工作区和执行记录。');
              await window.localAgent.startTurn(activeThread.id,'继续原始需求，只完成当前未完成步骤；先检查现状，保留已完成操作，重新验证并用中文报告。',selectedModel,true,{run_id:planId,confirm_workspace:true});
            })().catch(error=>setUiError(String(error)));
          }}/>:null}
          {!taskOpen && conversationTasks.task ? <ConversationTask task={conversationTasks.task}
            onDetails={()=>togglePanel('task')} onAction={operation=>{
              if (!activeThread || (operation==='task.resume' && !window.confirm('确认检查开发工作区后继续？'))) return;
              void window.localAgent.taskRequest(activeThread.id,operation,{task_id:conversationTasks.task.id,confirm_workspace:true}).catch(error=>setUiError(String(error)));
            }}/>:null}
            </div>
          )}
          </section>
          {questions.length>0&&<ConversationRail key={activeThread?.id} scroll={conversationRef} questions={questions}/>}
          {showJumpToBottom ? (
            <button
              type="button"
              className="jump-to-bottom"
              aria-label="Jump to latest"
              title="跳到最新消息"
              onClick={() => scrollConversationToBottom(true)}
            >
              ↓
            </button>
          ) : null}

          {gitOpen && workspace ? (
            <GitPanel
              projectName={workspace.name}
              selectedModel={selectedModel}
              running={runningTurnId !== null}
              onProjectOpened={(event) => {
                applyProjectSession(event);
                void window.localAgent.listProjects().then((listed) => {
                  setProjects(readProjectList(listed));
                });
              }}
              onClose={() => setGitOpen(false)}
            />
          ) : null}

          {taskOpen && workspace ? <AutonomousTaskPanel key={workspace.id} threadId={activeThread?.id ?? ""} ensureThread={async goal => (await ensureConversation(goal)).id} running={runningTurnId !== null}
            onClose={() => setTaskOpen(false)} onSettings={() => {setTaskOpen(false); setSettingsOpen(true);}} /> : null}
          {planOpen && activeThread ? (
            <PlanPanel threadId={activeThread.id} selectedModel={selectedModel} onClose={() => setPlanOpen(false)} />
          ) : null}
          {contextOpen && activeThread ? (
            <ContextPanel
              threadId={activeThread.id}
              projectName={workspace?.name}
              running={runningTurnId !== null}
              onClose={() => setContextOpen(false)}
            />
          ) : null}
          {diagnosticsOpen ? <DiagnosticsPanel threadId={activeThread?.id} onClose={() => setDiagnosticsOpen(false)} /> : null}
        </div>

        {workspace&&workspace.id===terminalProject&&<Suspense fallback={null}>
          <ProjectTerminal key={workspace.id} projectId={workspace.id} light={theme==="light"} visible={terminalOpen&&!settingsOpen&&inProject}
            hide={()=>setTerminalOpen(false)} close={()=>{setTerminalOpen(false);setTerminalProject("");}}/>
        </Suspense>}
        <form className="composer" onSubmit={submit}
          onDragOver={event=>{if(event.dataTransfer.types.includes("Files"))event.preventDefault();}}
          onDrop={event=>{const files=Array.from(event.dataTransfer.files);if(files.length){event.preventDefault();void addImageFiles(files);}}}>
          {status.state === "error" || status.state === "stopped" ? <div className="error-banner" role="alert">
            <div>{status.failure ? status.failure.stage + "失败 · " + status.failure.code : "本地数据服务未就绪"}
              {status.failure?.exitCode != null ? " · 退出代码 " + status.failure.exitCode : ""}
            </div>
            <div>{status.error ?? "请检查日志，或重试启动数据服务。"}</div>
            {status.logDirectory ? <div>日志目录 {status.logDirectory}</div> : null}
            <button type="button" onClick={() => void window.localAgent.retryAgentStartup().then(setStatus).catch(() => setUiError("无法请求重试。"))}>重试数据服务</button>
            <button type="button" onClick={() => void window.localAgent.openAgentLogs().then(result => { if (!result.ok) setUiError("无法打开应用日志目录。"); }).catch(() => setUiError("无法打开应用日志目录。"))}>打开日志目录</button>
            <button type="button" onClick={() => void window.localAgent.copyText(status.failure
              ? [status.failure.stage, status.failure.code, status.failure.detail, `退出代码 ${status.failure.exitCode ?? "未知"}`].join("\n")
              : "本地数据服务未就绪").catch(() => setUiError("无法复制诊断。"))}>复制诊断</button>
          </div> : null}
          {uiError ? <div className="error-banner">{uiError}</div> : null}
          {followupNotice?<div className="composer-hints" role="status">{followupNotice}</div>:null}
          {computerStatus && computerOwner.current===inputOwner && <ComputerPanel
            packet={computerPacket} status={computerStatus} frame={computerFrame} log={computerLog}
            busy={computerBusy} onClear={()=>{setComputerStatus("");setComputerFrame("");setComputerLog([]);setComputerPacket(undefined);}}
            onSent={token=>{
              setComputerPacket(old=>old&&old.event!=="report"&&old.token===token?undefined:old);
              setComputerStatus("正在处理…");
            }}/>}
          {draftImages.length>0?<section className="composer-images" aria-label="待发送图片">
            <div className="chat-image-list">{draftImages.map((image,index)=><ChatImageTile key={index} image={image}
              onRemove={()=>replaceImages(draftImages.filter((_item,itemIndex)=>itemIndex!==index))}/>)}</div>
            <span>{draftImages.length} 张 · {(draftImages.reduce((size,image)=>size+image.bytes.length,0)/1024).toFixed(0)} KiB</span>
            <button type="button" onClick={()=>replaceImages([])}>清除所有图片</button>
            {visionState!=="supported"&&<p role="status">{visionState==="unsupported"?
              "当前模型不支持图片输入，请移除图片或选择支持视觉的模型。":
              "尚未确认当前模型是否支持图片输入，请先检测模型能力。"}</p>}
          </section>:null}
          <textarea
            value={input}
            onPaste={event=>{
              const images=Array.from(event.clipboardData.files).filter(file=>file.type.startsWith("image/") || /\.(?:png|jpg|jpeg|webp|bmp)$/i.test(file.name));
              if(images.length){event.preventDefault();if(!computerMode)void addImageFiles(images);}
            }}
            onChange={(event) => {setInput(event.target.value); inputDrafts.current.set(inputOwner, event.target.value);}}
            onKeyDown={(event) => {
              if (
                shouldSubmitComposer({
                  key: event.key,
                  shiftKey: event.shiftKey,
                  isComposing: event.nativeEvent.isComposing
                })
              ) {
                event.preventDefault();
                event.currentTarget.form?.requestSubmit();
              }
            }}
            disabled={!workspace||computerBusy}
            placeholder={computerMode?"描述电脑操作目标，例如：在记事本中输入测试记录并核对…":
              !workspace
                ? "请先打开工程"
                : !provider?.online
                  ? "模型服务未连接"
                  : !modelAvailable
                    ? "请在下方选择可用模型"
                  : "描述你的需求，输入 @ 引用文件…"
            }
          />
          <div className="composer-row">
            <div className="model-controls">
              {computerMode&&<button type="button" disabled={computerBusy} onClick={()=>setComputerMode(false)}>退出电脑操作</button>}
              <button type="button" disabled={computerMode||!workspace||status.state!=="ready"} onClick={()=>void addImages(window.localAgent.selectChatImages)}>添加图片</button>
              {visionState==="supported" ? <span className="composer-hints">支持图片识别</span> :
                <button type="button" onClick={()=>{refreshVision(true); if(visionState==="unknown" && selectedModel) setSettingsOpen(true);}}
                  disabled={!selectedModel || status.state!=="ready"}>检测图片能力</button>}

              <select
                className={
                  "permission-select permission-" + permissionMode
                }
                value={permissionMode}
                onChange={(event) =>
                  void changePermission(
                    event.target.value as PermissionMode
                  )
                }
                title="当前任务或项目权限（可随时撤销）"
              >
                <option value="read_only">只读</option>
                <option value="workspace">工作区</option>
                <option value="full_access">完全访问</option>
              </select>
              <button type="button" className="search-models" title="搜索模型" aria-label="搜索模型" aria-pressed={modelSearchOpen}
                onClick={()=>{setModelSearchOpen(!modelSearchOpen);setModelSearch("");}}><Icon name="search"/></button>
              {modelSearchOpen&&<input autoFocus aria-label="Search chat models" placeholder="搜索模型或连接" value={modelSearch} onChange={e=>setModelSearch(e.target.value)} style={{maxWidth:180,minWidth:100}} />}
              <select
                className="model-select"
                aria-label="Chat model"
                title={modelIdentity||selectedLabel||"聊天模型"}
                value={selectedModel}
                disabled={
                  !provider?.online ||
                  runningTurnId !== null ||
                  Boolean(conversationTasks.active) ||
                  provider.models.length === 0
                }
                onChange={(event) => void changeModel(event.target.value)}
              >
                <option value="auto">自动选择（按已确认能力）</option>
                {selectedModel && !modelAvailable ? <option value={selectedModel} disabled>{selectedModel}（不可用，请重新选择）</option> : null}
                {provider?.models.length ? (
                  [...new Set(provider.models.map(m=>m.connection_name || "原有连接"))].map(group=><optgroup key={group} label={group}>{provider.models.filter(m=>(m.connection_name || "原有连接")===group && (m.name===selectedModel || `${m.display_name} ${m.model_id} ${group}`.toLowerCase().includes(modelSearch.toLowerCase()))).map(m=><option key={m.name} value={m.name} disabled={m.enabled===false}>{m.display_name || m.model_id || m.name}{m.supports_vision ? " · 视觉" : ""}</option>)}</optgroup>)
                ) : (
                  <option value="">{status.state === "ready" ? "暂无模型" : "等待本地数据服务"}</option>
                )}
              </select>
              <span className="composer-hints">

                {contextLabel ? (
                  <span className="context-chip" tabIndex={0} title={contextUsage ? `${contextUsage.usage_source==='provider'?'服务商实测':'估算'}输入：${contextUsage.estimated_input_tokens.toLocaleString()} Tokens；总容量：${contextUsage.context_window_tokens.toLocaleString()}；预留输出：${contextUsage.reserved_output_tokens.toLocaleString()}；可用输入余额：${Math.max(0,contextUsage.input_budget_tokens-contextUsage.estimated_input_tokens).toLocaleString()}` : "当前模型配置容量；尚未收到上下文用量，不能视为零。"}>
                    <svg width="16" height="16" viewBox="0 0 20 20" aria-hidden="true" style={{verticalAlign:"middle",marginRight:4}}>
                      <circle cx="10" cy="10" r="7" fill="none" stroke="currentColor" strokeOpacity=".2" strokeWidth="3"/>
                      {contextPercent!==null && <circle cx="10" cy="10" r="7" fill="none" stroke={contextPercent>=90?"#dc2626":contextPercent>=75?"#d97706":"currentColor"} strokeWidth="3" pathLength="100" strokeDasharray={`${contextPercent} 100`} transform="rotate(-90 10 10)"/>}
                    </svg>
                    上下文 {contextLabel}{contextPercent!==null ? ` · ${contextUsage?.usage_source==='provider'?'实测':'估算'} ${Math.round(contextPercent)}%` : " · 待统计"}
                  </span>
                ) : null}
                {contextCompaction && <span role="status">{contextCompaction==='started'?'上下文压缩中…':contextCompaction==='ended'?'上下文已压缩':'上下文压缩失败'}</span>}

              </span>
            </div>
            {runningTurnId || conversationTasks.active ? (
              <>
              <button type="submit" className="followup-send-button" disabled={!input.trim() || !!draftImages.length || status.state!=='ready' || !providerReady}>追加需求</button>
              <button
                type="button"
                className="stop-button"
                onClick={() => void stop()}
              >
                停止
              </button>
              </>
            ) : skillDraftBusy ? (
              <button type="button" className="stop-button" onClick={()=>void window.localAgent.cancelSkillDraft()}>取消技能草稿</button>
            ) : (
              <button
                type="submit"
                className="send-button"
                disabled={
                  !workspace ||
                  computerBusy || (!input.trim() && !draftImages.length) ||
                  (draftImages.length>0 && visionState!=="supported") ||
                  status.state !== "ready" ||
                  (computerMode ? !modelAvailable : !providerReady && !isScheduleIntent(input.trim())) || scheduleDraftBusy
                }
              >
                {computerMode?(computerBusy?"操作中…":"选择窗口"):scheduleDraftBusy?"生成任务草稿…":"发送"}
              </button>
            )}
          </div>
        </form>


        {settingsOpen ? (
          <SettingsPanel
            initialTab={settingsStart}
            theme={theme} onTheme={setTheme}
            agentReady={status.state === "ready"}
            projectId={workspace?.id}
            threadId={activeThread?.id}
            permissionMode={permissionMode}
            running={runningTurnId !== null||!!personal.sending}
            onClose={() => {setSettingsOpen(false); void refreshModels();}}
            onPermissionChanged={(mode) => setPermissionMode(mode)}
            onProviderChanged={(event) => {
              const next = readProvider(event);
              if (!next) {
                return;
              }
              setProvider(next);
              const names = next.models.map((item) => item.name);
              setSelectedModel((current) => {
                if (current && names.includes(current)) {
                  return current;
                }
                return next.default_model ?? "";
              });
            }}
          />
        ) : null}
      </main>
      {projectDiffOpen ? <ProjectDiffDialog onClose={()=>setProjectDiffOpen(false)}/> : null}
      {projectSearchOpen ? <ProjectSearchDialog onClose={()=>setProjectSearchOpen(false)}/> : null}
      {renamingThread ? <RenameThreadDialog title={renamingThread.thread.title} onSave={commitThreadRename} onClose={() => {
        const trigger = renamingThread.trigger;
        setRenamingThread(null);
        requestAnimationFrame(() => trigger.focus());
      }} /> : null}
      {removingProject ? <Modal title="移出项目？" busy={removingBusy} onClose={() => setRemovingProject(null)}>
        <p className="modal-description">将“{removingProject.name}”从项目列表移出？磁盘文件、Git Worktree、会话、任务、检查点和用量记录都会保留。重新添加同一路径可恢复。正在执行的项目需先停止。</p>
        {removeError ? <div role="alert" className="error-banner">{removeError}</div> : null}
        <div className="modal-actions">
          <button type="button" disabled={removingBusy} onClick={() => setRemovingProject(null)}>取消</button>
          <button type="button" className="delete-conversation" disabled={removingBusy} onClick={() => void removeProject()}>{removingBusy ? "正在移出…" : "移出项目"}</button>
        </div>
      </Modal> : null}
      {deletingThread ? <Modal title="删除会话？" busy={deletingBusy} onClose={() => setDeletingThread(null)}>
        <p className="modal-description">删除“{deletingThread.thread.title}”将停止未完成的任务并移除会话。工程文件、工作树、检查点和用量记录将保留。</p>
        {deleteError ? <div role="alert" className="error-banner">{deleteError}</div> : null}
        <div className="modal-actions">
          <button type="button" disabled={deletingBusy} onClick={() => setDeletingThread(null)}>取消</button>
          <button type="button" className="delete-conversation" disabled={deletingBusy} onClick={() => void deleteConversation()}>删除会话</button>
        </div>
      </Modal> : null}
      {newProjectOpen ? <NewProjectDialog model={selectedModel || undefined} onClose={() => setNewProjectOpen(false)} onCreated={async event => {
        personal.show("project");
        applyProjectSession(event);
        const id = readProjectSession(event)?.project.id;
        if (id) setExpandedProjectIds(ids => ids.includes(id) ? ids : [...ids, id]);
        setUiError(event.payload?.warning ? String(event.payload.warning) : null);
        try {setProjects(readProjectList(await window.localAgent.listProjects()));}
        catch (cause) {setUiError("工程已创建，侧栏刷新失败 · " + String(cause));}
      }} /> : null}
    </div>
  );
}

export default App;
