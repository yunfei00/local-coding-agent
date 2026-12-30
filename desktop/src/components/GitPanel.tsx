import { useEffect, useMemo, useState } from "react";

type GitStatus = {
  branch?: string | null;
  detached?: boolean;
  staged?: string[];
  unstaged?: string[];
  untracked?: string[];
  staged_count?: number;
  unstaged_count?: number;
  untracked_count?: number;
  clean?: boolean;
};

type GitBranch = {
  name: string;
  sha?: string;
  upstream?: string | null;
  current?: boolean;
};

type GitWorktree = {
  path: string;
  head?: string;
  branch?: string;
  detached?: boolean;
  bare?: boolean;
  locked?: boolean | string;
  prunable?: boolean | string;
  managed?: boolean;
  current?: boolean;
};

type GitOverview = {
  project_id?: string;
  project_path?: string;
  status?: GitStatus;
  branches?: {
    current_branch?: string | null;
    branches?: GitBranch[];
  };
  worktrees?: {
    worktrees?: GitWorktree[];
  };
  errors?: Array<{ tool?: string; message?: string }>;
};

function readOverview(event: AgentEnvelope): GitOverview {
  return (event.payload ?? {}) as GitOverview;
}

function FileList({
  title,
  items
}: {
  title: string;
  items: string[];
}) {
  return (
    <section className="git-file-group">
      <div className="git-file-group-title">
        <strong>{title}</strong>
        <span>{items.length}</span>
      </div>
      {items.length ? (
        <div className="git-file-group-list">
          {items.map((path) => (
            <code key={path}>{path}</code>
          ))}
        </div>
      ) : (
        <div className="git-empty-small">无</div>
      )}
    </section>
  );
}

export function GitPanel({
  projectName,
  selectedModel,
  running,
  onProjectOpened,
  onClose
}: {
  projectName?: string;
  selectedModel?: string;
  running: boolean;
  onProjectOpened: (event: AgentEnvelope) => void;
  onClose: () => void;
}) {
  const [overview, setOverview] = useState<GitOverview>({});
  const [busy, setBusy] = useState(false);
  const [openingPath, setOpeningPath] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = async () => {
    setBusy(true);
    setError(null);
    try {
      const event = await window.localAgent.getGitOverview();
      setOverview(readOverview(event));
    } catch (nextError) {
      setError(String(nextError));
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    void load();
  }, [projectName]);

  const status = overview.status ?? {};
  const branches = overview.branches?.branches ?? [];
  const worktrees = overview.worktrees?.worktrees ?? [];
  const errors = overview.errors ?? [];

  const sourceWorktree = useMemo(
    () => worktrees.find((item) => !item.managed) ?? null,
    [worktrees]
  );

  const openWorktree = async (path: string) => {
    if (running || busy || openingPath) {
      return;
    }
    setOpeningPath(path);
    setError(null);
    try {
      const event = await window.localAgent.openManagedWorktree(
        path,
        selectedModel || undefined
      );
      onProjectOpened(event);
      onClose();
    } catch (nextError) {
      setError(String(nextError));
    } finally {
      setOpeningPath(null);
    }
  };

  return (
    <aside className="git-overlay" aria-label="Git workflow panel">
      <div className="git-panel">
        <header className="git-panel-header">
          <div>
            <span className="eyebrow">版本控制</span>
            <h2>{projectName ?? "工作区"}</h2>
            <p>
              查看分支、文件差异和工作树状态。
            </p>
          </div>
          <div className="settings-inline-actions">
            <button
              type="button"
              className="settings-secondary"
              disabled={busy || running}
              onClick={() => void load()}
            >
              {busy ? "刷新中…" : "刷新"}
            </button>
            <button type="button" className="panel-close" onClick={onClose}>
              关闭
            </button>
          </div>
        </header>

        {error ? <div className="error-banner">{error}</div> : null}

        {errors.length ? (
          <div className="settings-warning">
            {errors.map((item, index) => (
              <div key={(item.tool ?? "git") + ":" + index}>
                <strong>{item.tool ?? "Git"}</strong>
                <span>{item.message ?? "Git 操作失败。"}</span>
              </div>
            ))}
          </div>
        ) : null}

        <section className="git-summary-grid">
          <div>
            <span>分支</span>
            <strong>{status.branch ?? (status.detached ? "已分离" : "—")}</strong>
          </div>
          <div>
            <span>已暂存</span>
            <strong>{status.staged_count ?? 0}</strong>
          </div>
          <div>
            <span>未暂存</span>
            <strong>{status.unstaged_count ?? 0}</strong>
          </div>
          <div>
            <span>未跟踪</span>
            <strong>{status.untracked_count ?? 0}</strong>
          </div>
        </section>

        <section className="git-section">
          <div className="git-section-heading">
            <div>
              <h3>工作目录</h3>
              <p>
                工作区或完全访问模式允许暂存和取消暂存。
              </p>
            </div>
            <span className={"git-clean-badge " + (status.clean ? "clean" : "dirty")}>
              {status.clean ? "无变更" : "有变更"}
            </span>
          </div>
          <div className="git-file-grid">
            <FileList title="已暂存" items={status.staged ?? []} />
            <FileList title="未暂存" items={status.unstaged ?? []} />
            <FileList title="未跟踪" items={status.untracked ?? []} />
          </div>
        </section>

        <section className="git-section">
          <div className="git-section-heading">
            <div>
              <h3>本地分支</h3>
              <p>当前分支已标记。</p>
            </div>
          </div>
          <div className="git-branch-list">
            {branches.length ? (
              branches.map((branch) => (
                <div
                  key={branch.name}
                  className={"git-branch-row" + (branch.current ? " current" : "")}
                >
                  <div>
                    <strong>{branch.name}</strong>
                    <small>{branch.sha ?? ""}</small>
                  </div>
                  <span>
                    {branch.current
                      ? "当前"
                      : branch.upstream
                        ? branch.upstream
                        : "本地"}
                  </span>
                </div>
              ))
            ) : (
              <div className="git-empty-small">没有本地分支。</div>
            )}
          </div>
        </section>

        <section className="git-section">
          <div className="git-section-heading">
            <div>
              <h3>工作树</h3>
              <p>
                任务工作树创建在源工程目录之外。
              </p>
            </div>
          </div>

          {sourceWorktree ? (
            <div className="git-source-worktree">
              <span>源工作树</span>
              <code>{sourceWorktree.path}</code>
            </div>
          ) : null}

          <div className="git-worktree-list">
            {worktrees.length ? (
              worktrees.map((item) => (
                <div
                  key={item.path}
                  className={
                    "git-worktree-row" +
                    (item.current ? " current" : "") +
                    (item.managed ? " managed" : "")
                  }
                >
                  <div className="git-worktree-copy">
                    <div>
                      <strong>
                        {item.branch ??
                          (item.detached ? "分离指针" : "工作树")}
                      </strong>
                      {item.current ? <span>当前</span> : null}
                      {item.managed ? <span>受管</span> : null}
                    </div>
                    <code title={item.path}>{item.path}</code>
                  </div>
                  {item.managed && !item.current ? (
                    <button
                      type="button"
                      disabled={running || busy || openingPath !== null}
                      onClick={() => void openWorktree(item.path)}
                    >
                      {openingPath === item.path ? "打开中…" : "打开"}
                    </button>
                  ) : null}
                </div>
              ))
            ) : (
              <div className="git-empty-small">没有工作树。</div>
            )}
          </div>
        </section>

        <div className="git-safety-note">
          <strong>Git 安全提示</strong>
          <p>
            暂存操作会修改 Git 索引。提交、推送和增删工作树需要明确指令，并遵循当前审批策略。
          </p>
        </div>
      </div>
    </aside>
  );
}
