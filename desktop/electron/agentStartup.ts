const stages: Readonly<Record<string, string>> = {
  launch: "启动 Python 数据服务",
  data_lock: "获取应用数据锁",
  database: "打开数据库",
  migration: "备份或迁移数据库",
  initialize: "初始化数据服务",
  listen: "监听本地端口",
  websocket: "连接本地 WebSocket"
};

const details: Readonly<Record<string, string>> = {
  SPAWN_FAILED: "无法启动 Python 后端。请检查安装文件和系统安全软件。",
  MISSING_EXECUTABLE: "找不到 Python 后端可执行文件。请检查安装或开发环境。",
  STARTUP_TIMEOUT: "等待后端启动超时。请检查日志后重试。",
  PROCESS_EXITED: "Python 后端已退出，未报告可识别的异常。",
  DATA_LOCK_FAILED: "无法取得数据锁。请退出其他使用同一数据目录的实例后重试。",
  ACCESS_DENIED: "Windows 或文件系统拒绝访问。请检查应用和数据目录的权限。",
  DATABASE_OPEN_FAILED: "无法打开数据库。请检查磁盘空间和数据目录的访问权限。",
  DATABASE_INTEGRITY: "数据库完整性检查未通过。原数据库已保留，请检查备份。",
  DATABASE_NEWER_SCHEMA: "数据库由较新版本创建。请使用兼容版本打开，原数据库已保留。",
  MIGRATION_BACKUP_FAILED: "迁移前备份失败。请检查磁盘空间与备份目录权限。",
  MIGRATION_FAILED: "数据库迁移失败。请保留原数据库并检查备份和日志。",
  INITIALIZATION_FAILED: "无法初始化数据服务。请检查日志。",
  BIND_FAILED: "无法监听本地端口。请检查系统网络权限和日志。",
  PROTOCOL_MISMATCH: "后端通信协议与当前桌面版本不兼容。",
  CONNECTION_FAILED: "无法连接本地数据服务。请检查日志。"
};

export type AgentStartupFailure = { stage: string; code: string; detail: string; exitCode?: number | null };

export function agentStartupFailure(stage: string, code: string): AgentStartupFailure {
  const sqlite = /^SQLITE_(?:ERROR|CORRUPT|NOTADB|BUSY|LOCKED|IOERR|CANTOPEN|FULL|READONLY)(?:_[A-Z_]+)?$/.test(code);
  return {
    stage: Object.hasOwn(stages, stage) ? stages[stage] : stages.initialize,
    code: Object.hasOwn(details, code) || sqlite ? code : "INITIALIZATION_FAILED",
    detail: Object.hasOwn(details, code) ? details[code] : sqlite ? "SQLite 报告错误。请按错误码检查数据文件与访问权限。" : details.INITIALIZATION_FAILED
  };
}

export function parseAgentStartupFailure(line: string): AgentStartupFailure | undefined {
  const prefix = "LCA_AGENT_STARTUP_ERROR ";
  if (!line.startsWith(prefix) || line.length > 1024) return undefined;
  try {
    const payload = JSON.parse(line.slice(prefix.length));
    if (typeof payload?.stage !== "string" || typeof payload?.code !== "string") return undefined;
    return agentStartupFailure(payload.stage, payload.code);
  } catch {
    return undefined;
  }
}
