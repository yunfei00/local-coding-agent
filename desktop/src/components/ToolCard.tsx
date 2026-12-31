import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode
} from "react";

import {
  diffPreviewState,
  diffStatusLabel,
  resolveSelectedDiffPath
} from "../lib/diffReview";
import { OrderedToolChunk } from "../lib/toolStream";
import {ScreenshotPreview} from "./ScreenshotPreview";
import {isShell,shellSummary} from "../lib/shellGroups";

export type ToolChunk = OrderedToolChunk;

export type DiffLine = {
  type: "add" | "delete" | "context" | "meta";
  content: string;
  old_line?: number | null;
  new_line?: number | null;
};

export type DiffHunk = {
  header: string;
  lines: DiffLine[];
};

export type DiffFile = {
  path: string;
  old_path?: string;
  new_path?: string;
  status?: string;
  binary?: boolean;
  additions?: number;
  deletions?: number;
  truncated?: boolean;
  similarity?: number | null;
  hunk_count?: number;
  preview_line_count?: number;
  hunks?: DiffHunk[];
};

export type DiffReviewMeta = {
  read_only?: boolean;
  mode?: "working_tree" | "staged" | string;
  complete_preview?: boolean;
  status_counts?: Record<string, number>;
  truncated_files?: string[];
  binary_files?: string[];
  renamed_files?: Array<{
    old_path?: string;
    new_path?: string;
    similarity?: number | null;
  }>;
  preview_files_truncated?: boolean;
  path_filter?: string | null;
};

export type ToolView = {
  id: string;
  name: string;
  desktopData?: Record<string, unknown>;
  arguments: Record<string, unknown>;
  status:
    | "requested"
    | "running"
    | "stopping"
    | "completed"
    | "failed"
    | "cancelled"
    | "timed_out";
  summary?: string;
  chunks: ToolChunk[];
  pid?: number;
  processId?: string;
  logPath?: string;
  shell?: string;
  cwd?: string;
  command?: string;
  exitCode?: number;
  durationMs?: number;
  diffFiles?: DiffFile[];
  diffReview?: DiffReviewMeta;
  additions?: number;
  deletions?: number;
  streamTruncated?: boolean;
  droppedOutputChars?: number;
  terminationReason?: string;
  terminationMethod?: string;
  lastSequence?: number;
};

function formatDuration(durationMs?: number): string {
  if (durationMs === undefined) {
    return "";
  }
  if (durationMs < 1000) {
    return durationMs + " ms";
  }
  return (durationMs / 1000).toFixed(durationMs < 10_000 ? 1 : 0) + " s";
}

function statusLabel(tool: ToolView): string {
  if (tool.status === "running") {
    return "运行中";
  }
  if (tool.status === "stopping") {
    return "正在停止…";
  }
  if (tool.status === "cancelled") {
    return "已停止";
  }
  if (tool.status === "timed_out") {
    return "超时";
  }
  if (tool.status === "failed") {
    return "失败";
  }
  if (tool.status === "completed") {
    return tool.exitCode === undefined || tool.exitCode === 0
      ? "已完成"
      : "退出码 " + tool.exitCode;
  }
  return "排队中";
}

function TerminalCard({ tool }: { tool: ToolView }) {
  const outputRef = useRef<HTMLPreElement | null>(null);

  useLayoutEffect(() => {
    const element = outputRef.current;
    if (element) {
      element.scrollTop = element.scrollHeight;
    }
  }, [tool.chunks]);

  return (
    <div className={"tool-card terminal-card tool-" + tool.status}>
      <div className="tool-card-header">
        <div>
          <span className="tool-kind">终端</span>
          <strong>{statusLabel(tool)}</strong>
        </div>
        <div className="tool-meta">
          {tool.pid ? <span>PID {tool.pid}</span> : null}
          {tool.shell ? <span>{tool.shell}</span> : null}
          {tool.streamTruncated ? <span>输出已限制</span> : null}
          {tool.durationMs !== undefined ? (
            <span>{formatDuration(tool.durationMs)}</span>
          ) : null}
        </div>
      </div>

      <div className="terminal-command">
        <span>$</span>
        <code>{tool.command ?? String(tool.arguments.command ?? "")}</code>
      </div>

      {tool.cwd ? <div className="terminal-cwd">{tool.cwd}</div> : null}
      {tool.processId ? <div className="terminal-cwd">进程 {tool.processId}</div> : null}
      {tool.logPath ? <div className="terminal-cwd">输出日志 {tool.logPath}</div> : null}

      {tool.chunks.length ? (
        <pre ref={outputRef} className="terminal-output">
          {tool.chunks.map((chunk) => (
            <span
              key={chunk.sequence}
              className={
                chunk.stream === "stderr"
                  ? "terminal-stderr"
                  : "terminal-stdout"
              }
            >
              {chunk.text}
            </span>
          ))}
        </pre>
      ) : tool.status === "running" ? (
        <div className="terminal-empty">正在等待输出…</div>
      ) : null}

      {tool.streamTruncated || (tool.droppedOutputChars ?? 0) > 0 ? (
        <div className="terminal-truncated">
          为保持界面流畅，已限制实时输出。
          {(tool.droppedOutputChars ?? 0) > 0
            ? "较早的输出已折叠。"
            : ""}
        </div>
      ) : null}

      {tool.terminationReason ? (
        <div className="terminal-termination">
          进程树 {tool.status === "stopping" ? "正在停止" : "已停止"}
          {" · " + tool.terminationReason}
          {tool.terminationMethod ? " · " + tool.terminationMethod : ""}
        </div>
      ) : null}

      {tool.summary ? (
        <div className="tool-summary">{tool.summary}</div>
      ) : null}
    </div>
  );
}

function DiffLineRow({ line }: { line: DiffLine }) {
  const marker =
    line.type === "add"
      ? "+"
      : line.type === "delete"
        ? "-"
        : line.type === "meta"
          ? ""
          : " ";

  return (
    <div className={"diff-line diff-line-" + line.type}>
      <span className="diff-line-number">
        {line.old_line ?? ""}
      </span>
      <span className="diff-line-number">
        {line.new_line ?? ""}
      </span>
      <span className="diff-marker">{marker}</span>
      <code>{line.content}</code>
    </div>
  );
}

function DiffReview({ tool }: { tool: ToolView }) {
  const files = tool.diffFiles ?? [];
  const review = tool.diffReview;
  const [selectedPath, setSelectedPath] = useState(() =>
    resolveSelectedDiffPath(files, null)
  );

  useEffect(() => {
    setSelectedPath((current) =>
      resolveSelectedDiffPath(files, current)
    );
  }, [files]);

  const selectedFile = useMemo(
    () =>
      files.find((file) => file.path === selectedPath) ??
      files[0],
    [files, selectedPath]
  );

  const statusCounts = Object.entries(review?.status_counts ?? {}).filter(
    ([, count]) => count > 0
  );

  return (
    <div className={"tool-card diff-card tool-" + tool.status}>
      <div className="tool-card-header">
        <div>
          <span className="tool-kind">变更审查</span>
          <strong>
            {files.length} 个文件
          </strong>
          <span className="diff-readonly">只读</span>
          {review?.complete_preview === false ? (
            <span className="diff-partial">部分预览</span>
          ) : files.length > 0 ? (
            <span className="diff-complete">可审查</span>
          ) : null}
        </div>
        <div className="diff-totals">
          <span className="diff-plus">+{tool.additions ?? 0}</span>
          <span className="diff-minus">-{tool.deletions ?? 0}</span>
        </div>
      </div>

      {files.length === 0 ? (
        <div className="diff-empty">没有文件变更。</div>
      ) : (
        <>
          <div className="diff-review-toolbar">
            <span>
              {review?.mode === "staged" ? "已暂存" : "工作目录"}
            </span>
            {statusCounts.map(([status, count]) => (
              <span key={status}>
                {diffStatusLabel(status)} {count}
              </span>
            ))}
            {(review?.binary_files?.length ?? 0) > 0 ? (
              <span>{review?.binary_files?.length} 二进制文件</span>
            ) : null}
            {(review?.truncated_files?.length ?? 0) > 0 ? (
              <span>{review?.truncated_files?.length} 已截断</span>
            ) : null}
          </div>

          <div className="diff-review-layout">
            <aside className="diff-file-list" aria-label="Changed files">
              {files.map((file, fileIndex) => {
                const states = diffPreviewState(file);
                const active = file.path === selectedFile?.path;
                return (
                  <button
                    type="button"
                    className={
                      "diff-file-button" + (active ? " active" : "")
                    }
                    key={file.path + ":" + fileIndex}
                    onClick={() => setSelectedPath(file.path)}
                  >
                    <span
                      className={
                        "diff-status-badge diff-status-" +
                        (file.status ?? "modified")
                      }
                    >
                      {diffStatusLabel(file.status)}
                    </span>
                    <span className="diff-file-button-main">
                      <span className="diff-file-path">{file.path}</span>
                      {file.status === "renamed" && file.old_path ? (
                        <span className="diff-file-origin">
                          原路径 {file.old_path}
                        </span>
                      ) : null}
                    </span>
                    <span className="diff-file-stats">
                      <span className="diff-plus">
                        +{file.additions ?? 0}
                      </span>
                      <span className="diff-minus">
                        -{file.deletions ?? 0}
                      </span>
                    </span>
                    {states.length ? (
                      <span className="diff-file-flags">
                        {states.join(" · ")}
                      </span>
                    ) : null}
                  </button>
                );
              })}
            </aside>

            <section className="diff-preview">
              {selectedFile ? (
                <>
                  <div className="diff-preview-header">
                    <div>
                      <strong>{selectedFile.path}</strong>
                      <span>
                        {selectedFile.status ?? "modified"}
                        {selectedFile.similarity !== null &&
                        selectedFile.similarity !== undefined
                          ? " · " + selectedFile.similarity + "% similarity"
                          : ""}
                      </span>
                    </div>
                    <div className="diff-file-stats">
                      <span className="diff-plus">
                        +{selectedFile.additions ?? 0}
                      </span>
                      <span className="diff-minus">
                        -{selectedFile.deletions ?? 0}
                      </span>
                    </div>
                  </div>

                  {selectedFile.status === "renamed" &&
                  selectedFile.old_path &&
                  selectedFile.new_path ? (
                    <div className="diff-rename">
                      <code>{selectedFile.old_path}</code>
                      <span>→</span>
                      <code>{selectedFile.new_path}</code>
                    </div>
                  ) : null}

                  {selectedFile.binary ? (
                    <div className="diff-binary">
                      二进制文件已更改，无法预览文本差异。
                    </div>
                  ) : (selectedFile.hunks ?? []).length === 0 ? (
                    <div className="diff-empty">
                      此文件没有文本差异。
                    </div>
                  ) : (
                    <div className="diff-hunks">
                      {(selectedFile.hunks ?? []).map((hunk, hunkIndex) => (
                        <div
                          className="diff-hunk"
                          key={hunk.header + ":" + hunkIndex}
                        >
                          <div className="diff-hunk-header">
                            {hunk.header}
                          </div>
                          {hunk.lines.map((line, lineIndex) => (
                            <DiffLineRow
                              key={hunkIndex + ":" + lineIndex}
                              line={line}
                            />
                          ))}
                        </div>
                      ))}
                    </div>
                  )}

                  {selectedFile.truncated ? (
                    <div className="diff-truncated">
                      此文件仅显示部分内容，Git 统计仍覆盖全部变更。
                    </div>
                  ) : null}
                </>
              ) : null}
            </section>
          </div>
        </>
      )}

      {tool.summary ? (
        <div className="tool-summary">{tool.summary}</div>
      ) : null}
    </div>
  );
}

function mcpServerName(name: string): string | null {
  if (!name.startsWith("mcp__")) {
    return null;
  }
  const parts = name.split("__");
  return parts.length >= 3 ? parts[1] : "MCP";
}

function GenericToolCard({ tool }: { tool: ToolView }) {
  return (
    <div className={"tool-card generic-tool-card tool-" + tool.status}>
      <div className="tool-card-header">
        <div>
          <span className="tool-kind">
            {mcpServerName(tool.name)
              ? "MCP · " + mcpServerName(tool.name)
              : "工具"}
          </span>
          <strong>{tool.name}</strong>
        </div>
        <span>{statusLabel(tool)}{tool.durationMs!==undefined ? " · "+formatDuration(tool.durationMs) : ""}</span>
      </div>
      {Object.keys(tool.arguments).length>0 && <pre aria-label="Tool arguments">{JSON.stringify(tool.arguments, null, 2)}</pre>}
      {tool.chunks.length>0 && <pre aria-label="Tool output">{tool.chunks.map(chunk=>chunk.text).join("")}</pre>}
      {tool.summary ? (
        <div className="tool-summary">{tool.summary}</div>
      ) : null}
    </div>
  );
}

export function ToolCard({ tool, shells, children }: { tool: ToolView; shells?:ToolView[]; children?: ReactNode }) {
  const [expanded, setExpanded] = useState<boolean>();
  const running = ["running", "requested", "stopping"].includes(tool.status);
  const foregroundShell = isShell(tool.name);
  const open = expanded ?? (running && !foregroundShell);
  if(shells && shells.length>1){
    const summary=shellSummary(shells);
    return <section className="tool-disclosure shell-group" data-failed={summary.failed>0}>
      <button type="button" className="tool-toggle" aria-expanded={open} onClick={()=>setExpanded(!open)}>
        <span aria-hidden="true">{open?"⌄":"›"}</span> 终端 · {summary.label}
      </button>
      {open&&<div className="shell-group-details">{shells.map(entry=><TerminalCard key={entry.id} tool={entry}/>)}</div>}
    </section>;
  }
  const file = tool.arguments.filePath ?? tool.arguments.file_path ?? tool.arguments.path;
  const summary=foregroundShell&&tool.summary?.includes("[SHELL_POLICY_SYSTEM]")?"SHELL_POLICY_SYSTEM":tool.summary;
  return <section className="tool-disclosure">
    <button type="button" className="tool-toggle" aria-expanded={open}
      onClick={() => setExpanded(!open)}>{open ? "⌄" : "›"} {tool.name} · {statusLabel(tool)}{typeof file==="string" ? " · "+file : ""}{tool.durationMs!==undefined ? " · "+formatDuration(tool.durationMs) : ""}{summary ? " · " + summary : ""}</button>
    {open && <><ToolDetails tool={tool} />{children}</>}
  </section>;
}

function ToolDetails({ tool }: { tool: ToolView }) {
  if (tool.name.startsWith("desktop_")) {
    return <div className={"tool-card tool-" + tool.status}>
      <div className="tool-card-header"><strong>Windows 桌面 · {tool.name}</strong><span>{statusLabel(tool)}</span></div>
      <pre>{JSON.stringify(tool.arguments, null, 2)}</pre>
      {tool.desktopData ? <pre aria-label="Desktop execution result">{JSON.stringify(tool.desktopData, null, 2)}</pre> : null}
      {tool.name === "desktop_screenshot" && typeof tool.desktopData?.path === "string" ? <ScreenshotPreview path={tool.desktopData.path} /> : null}
      {tool.summary ? <div className="tool-summary">{tool.summary}</div> : null}
    </div>;
  }
  if (["run_command", "start_process", "read_process", "stop_process","shell","bash"].includes(tool.name)) {
    return <TerminalCard tool={tool} />;
  }
  if (tool.name === "git_diff" && tool.diffFiles) {
    return <DiffReview tool={tool} />;
  }
  return <GenericToolCard tool={tool} />;
}
