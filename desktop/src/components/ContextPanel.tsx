import { useEffect, useMemo, useState } from "react";
import {ProjectKnowledgePanel} from './ProjectKnowledgePanel';

type PinnedFile = {
  path: string;
  status: string;
  size?: number | null;
  truncated?: boolean;
};

type RepositoryMapInfo = {
  revision?: number;
  file_count?: number;
  symbol_count?: number;
  languages?: Record<string, number>;
  truncated?: boolean;
  files?: string[];
};

type ContextPayload = {
  repository_map?: RepositoryMapInfo;
  pinned?: PinnedFile[];
};

function readContext(event: AgentEnvelope): ContextPayload {
  return (event.payload ?? {}) as ContextPayload;
}

export function ContextPanel({
  threadId,
  projectName,
  running,
  onClose
}: {
  threadId: string;
  projectName?: string;
  running: boolean;
  onClose: () => void;
}) {
  const [payload, setPayload] = useState<ContextPayload>({});
  const [pathValue, setPathValue] = useState("");
  const [filter, setFilter] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = async () => {
    setBusy(true);
    setError(null);
    try {
      const event = await window.localAgent.getContext(threadId);
      setPayload(readContext(event));
    } catch (nextError) {
      setError(String(nextError));
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    void load();
  }, [threadId]);

  const files = payload.repository_map?.files ?? [];
  const pinned = payload.pinned ?? [];
  const filteredFiles = useMemo(() => {
    const query = filter.trim().toLowerCase();
    if (!query) {
      return files.slice(0, 80);
    }
    return files
      .filter((path) => path.toLowerCase().includes(query))
      .slice(0, 80);
  }, [files, filter]);

  const pin = async (path: string) => {
    const value = path.trim();
    if (!value || busy || running) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const event = await window.localAgent.pinContext(threadId, value);
      setPayload(readContext(event));
      setPathValue("");
    } catch (nextError) {
      setError(String(nextError));
    } finally {
      setBusy(false);
    }
  };

  const unpin = async (path: string) => {
    if (busy || running) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const event = await window.localAgent.unpinContext(threadId, path);
      setPayload(readContext(event));
    } catch (nextError) {
      setError(String(nextError));
    } finally {
      setBusy(false);
    }
  };

  const refresh = async () => {
    if (busy || running) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const event = await window.localAgent.refreshContext(threadId);
      setPayload(readContext(event));
    } catch (nextError) {
      setError(String(nextError));
    } finally {
      setBusy(false);
    }
  };

  const repo = payload.repository_map ?? {};
  const languages = Object.entries(repo.languages ?? {}).sort(
    (a, b) => b[1] - a[1]
  );

  return (
    <aside className="context-overlay" aria-label="Context panel">
      <div className="context-panel">
        <header className="context-panel-header">
          <div>
            <span className="eyebrow">文件与索引</span>
            <h2>{projectName ?? "工作区"} 上下文</h2>
            <p>
              固定文件对当前会话持续生效。输入 <code>@path/file.ext</code>
              可仅在本轮引用文件。
            </p>
          </div>
          <button type="button" className="panel-close" onClick={onClose}>
            关闭
          </button>
        </header>

        <ProjectKnowledgePanel key={threadId} threadId={threadId} running={running}/>
        {error ? <div className="error-banner">{error}</div> : null}

        <section className="context-repo-summary">
          <div>
            <span>已索引文件</span>
            <strong>{repo.file_count ?? 0}</strong>
          </div>
          <div>
            <span>符号</span>
            <strong>{repo.symbol_count ?? 0}</strong>
          </div>
          <div>
            <span>版本</span>
            <strong>{repo.revision ?? 0}</strong>
          </div>
          <div>
            <span>范围</span>
            <strong>{repo.truncated ? "已截断" : "完整"}</strong>
          </div>
        </section>

        {languages.length ? (
          <div className="context-language-row">
            {languages.map(([name, count]) => (
              <span key={name}>
                {name} {count}
              </span>
            ))}
          </div>
        ) : null}

        <section className="context-section">
          <div className="context-section-heading">
            <div>
              <h3>固定文件</h3>
              <p>每轮在聊天历史之前加载。</p>
            </div>
            <button
              type="button"
              className="settings-secondary"
              disabled={busy || running}
              onClick={() => void refresh()}
            >
              {busy ? "处理中…" : "刷新索引"}
            </button>
          </div>

          <div className="context-pin-input">
            <input
              value={pathValue}
              disabled={busy || running}
              placeholder="输入工程内路径，例如 src/app.ts"
              onChange={(event) => setPathValue(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  void pin(pathValue);
                }
              }}
            />
            <button
              type="button"
              className="context-pin-button"
              disabled={busy || running || !pathValue.trim()}
              onClick={() => void pin(pathValue)}
            >
              固定文件
            </button>
          </div>
          <p className="context-pin-help">
            也可以从下方工程索引中选择并固定文件。
          </p>

          {pinned.length ? (
            <div className="context-pinned-list">
              {pinned.map((item) => (
                <div key={item.path} className="context-pinned-item">
                  <div className="context-pinned-copy">
                    <strong>{item.path}</strong>
                    <span className={"context-file-status status-" + item.status}>
                      {item.status === "ready" ? "就绪" : item.status}
                      {item.truncated ? " · truncated" : ""}
                    </span>
                  </div>
                  <button
                    type="button"
                    className="settings-secondary"
                    disabled={busy || running}
                    onClick={() => void unpin(item.path)}
                  >
                    移除
                  </button>
                </div>
              ))}
            </div>
          ) : (
            <div className="context-empty">
              此会话还没有固定文件。
            </div>
          )}
        </section>

        <section className="context-section context-repo-files">
          <div className="context-section-heading">
            <div>
              <h3>工程索引</h3>
              <p>
                仅索引源码和配置，忽略构建产物和依赖目录，不使用向量数据库。
              </p>
            </div>
          </div>
          <input
            className="context-filter"
            value={filter}
            placeholder="筛选已索引文件…"
            onChange={(event) => setFilter(event.target.value)}
          />
          <div className="context-file-list">
            {filteredFiles.map((path) => {
              const alreadyPinned = pinned.some((item) => item.path === path);
              return (
                <div key={path} className="context-file-row">
                  <code title={path}>{path}</code>
                  <button
                    type="button"
                    className="context-row-pin"
                    disabled={busy || running || alreadyPinned}
                    onClick={() => void pin(path)}
                    title={alreadyPinned ? "已固定" : "Pin " + path}
                  >
                    {alreadyPinned ? "已固定" : "固定"}
                  </button>
                </div>
              );
            })}
          </div>
        </section>
      </div>
    </aside>
  );
}
