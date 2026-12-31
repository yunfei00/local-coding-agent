from __future__ import annotations

import json
import os
import sqlite3
from pathlib import Path
from typing import Any

from agent.task_plans import TaskPlanStore
from agent.core.task_runtime import TaskRuntimeStore
from agent.server.startup import StartupFailure, startup_stage
from agent.persistence.scheduler import migrate as migrate_scheduler


SCHEMA_VERSION = 13


def default_data_dir() -> Path:
    configured = os.getenv("LCA_DATA_DIR")
    if configured:
        directory = Path(configured).expanduser()
        if not directory.is_absolute():
            raise ValueError("LCA_DATA_DIR 必须是绝对路径，避免把数据写到进程工作目录。")
        return directory.resolve(strict=False)
    return (Path.home() / ".local-coding-agent").resolve(strict=False)


class SQLiteStore:
    def __init__(self, data_dir: str | Path | None = None) -> None:
        self.data_dir = (
            Path(data_dir).expanduser().resolve(strict=False)
            if data_dir is not None
            else default_data_dir()
        )
        self.data_dir.mkdir(parents=True, exist_ok=True)
        self.path = self.data_dir / "local-coding-agent.sqlite3"
        self.connection = sqlite3.connect(self.path)
        self.connection.row_factory = sqlite3.Row
        try:
            if self.connection.execute('PRAGMA quick_check').fetchone()[0] != 'ok':
                raise StartupFailure("database", "DATABASE_INTEGRITY", "数据库完整性检查失败；原文件保留，请恢复备份")
            version = self.connection.execute('PRAGMA user_version').fetchone()[0]
            if version > SCHEMA_VERSION:
                raise StartupFailure("database", "DATABASE_NEWER_SCHEMA", "数据库来自较新版本，未修改；请使用匹配的软件版本。")
            if 0<version<SCHEMA_VERSION:
                with startup_stage("migration", "MIGRATION_BACKUP_FAILED"):
                    from agent.persistence.backup import create_backup
                    create_backup(self.connection,self.data_dir,reason='before-schema-'+str(SCHEMA_VERSION),credential_dir=os.getenv('LCA_DESKTOP_DATA_DIR'))
            self.connection.execute("PRAGMA foreign_keys = ON")
            self.connection.execute("PRAGMA journal_mode = WAL")
            self.connection.execute("PRAGMA synchronous = NORMAL")
            with startup_stage("migration", "MIGRATION_FAILED"):
                self._migrate()
                self.task_plans = TaskPlanStore(self.connection)
                self.task_runtime = TaskRuntimeStore(self.task_plans)
        except Exception:
            self.connection.close()
            raise

    def _migrate(self) -> None:
        if self.connection.execute('PRAGMA user_version').fetchone()[0]>SCHEMA_VERSION:
            raise ValueError('数据库来自较新版本，未修改；请使用匹配的软件版本。')
        self.connection.executescript(
            """
            CREATE TABLE IF NOT EXISTS projects (
                id TEXT PRIMARY KEY,
                path TEXT NOT NULL UNIQUE,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                active_thread_id TEXT
            );

            CREATE TABLE IF NOT EXISTS threads (
                id TEXT PRIMARY KEY,
                project_id TEXT NOT NULL,
                title TEXT NOT NULL,
                active_model TEXT,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                FOREIGN KEY(project_id) REFERENCES projects(id) ON DELETE CASCADE
            );

            CREATE INDEX IF NOT EXISTS idx_threads_project_updated
            ON threads(project_id, updated_at DESC);

            CREATE TABLE IF NOT EXISTS messages (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                thread_id TEXT NOT NULL,
                role TEXT NOT NULL,
                content TEXT NOT NULL,
                created_at TEXT NOT NULL,
                FOREIGN KEY(thread_id) REFERENCES threads(id) ON DELETE CASCADE
            );

            CREATE INDEX IF NOT EXISTS idx_messages_thread_id
            ON messages(thread_id, id);

            CREATE TABLE IF NOT EXISTS tool_calls (
                id TEXT PRIMARY KEY,
                thread_id TEXT,
                turn_id TEXT,
                tool_name TEXT NOT NULL,
                arguments_json TEXT NOT NULL,
                result_json TEXT,
                status TEXT NOT NULL,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS approvals (
                id TEXT PRIMARY KEY,
                thread_id TEXT,
                turn_id TEXT,
                tool_name TEXT NOT NULL,
                decision TEXT,
                risk TEXT,
                created_at TEXT NOT NULL,
                resolved_at TEXT
            );

            CREATE TABLE IF NOT EXISTS settings (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS prompt_rules (
                rule_key TEXT PRIMARY KEY,
                scope TEXT NOT NULL,
                scope_id TEXT,
                content TEXT NOT NULL,
                enabled INTEGER NOT NULL DEFAULT 1,
                updated_at TEXT NOT NULL
            );

            CREATE INDEX IF NOT EXISTS idx_prompt_rules_scope
            ON prompt_rules(scope, scope_id);

            CREATE TABLE IF NOT EXISTS mcp_servers (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL UNIQUE,
                transport TEXT NOT NULL,
                command TEXT,
                args_json TEXT NOT NULL DEFAULT '[]',
                url TEXT,
                cwd TEXT,
                env_json TEXT NOT NULL DEFAULT '{}',
                secret_env_keys_json TEXT NOT NULL DEFAULT '[]',
                enabled INTEGER NOT NULL DEFAULT 1,
                trusted INTEGER NOT NULL DEFAULT 0,
                timeout_seconds REAL NOT NULL DEFAULT 30,
                scope TEXT NOT NULL DEFAULT 'global',
                project_id TEXT,
                updated_at TEXT NOT NULL
            );

            CREATE INDEX IF NOT EXISTS idx_mcp_servers_name
            ON mcp_servers(name);

            CREATE TABLE IF NOT EXISTS pinned_context (
                thread_id TEXT NOT NULL,
                path TEXT NOT NULL,
                created_at TEXT NOT NULL,
                PRIMARY KEY(thread_id, path),
                FOREIGN KEY(thread_id) REFERENCES threads(id) ON DELETE CASCADE
            );

            CREATE INDEX IF NOT EXISTS idx_pinned_context_thread
            ON pinned_context(thread_id, created_at);
            """
        )
        from agent.core.project_knowledge import SCHEMA as KNOWLEDGE_SCHEMA
        self.connection.executescript(KNOWLEDGE_SCHEMA)
        columns = {row[1] for row in self.connection.execute("PRAGMA table_info(threads)")}
        if "deleted_at" not in columns:
            self.connection.execute("ALTER TABLE threads ADD COLUMN deleted_at TEXT")
        # v2.1 adds MCP working directory and global/project scope. Existing rows keep
        # global scope, and no legacy trust record is promoted to a process launch grant.
        mcp_columns = {row[1] for row in self.connection.execute("PRAGMA table_info(mcp_servers)")}
        if "cwd" not in mcp_columns:
            self.connection.execute("ALTER TABLE mcp_servers ADD COLUMN cwd TEXT")
        if "scope" not in mcp_columns:
            self.connection.execute("ALTER TABLE mcp_servers ADD COLUMN scope TEXT NOT NULL DEFAULT 'global'")
        if "project_id" not in mcp_columns:
            self.connection.execute("ALTER TABLE mcp_servers ADD COLUMN project_id TEXT")
        self.connection.execute(
            "CREATE INDEX IF NOT EXISTS idx_mcp_servers_scope ON mcp_servers(scope, project_id)"
        )
        migrate_scheduler(self.connection)
        self.connection.execute("""CREATE TABLE IF NOT EXISTS message_images (
            message_id INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
            binding TEXT NOT NULL, attachments TEXT NOT NULL
        )""")
        self.connection.execute("""CREATE TABLE IF NOT EXISTS message_receipts (
            message_id INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
            receipt TEXT NOT NULL
        )""")
        self.connection.execute("PRAGMA user_version = " + str(SCHEMA_VERSION))
        self.connection.commit()

    def close(self) -> None:
        self.connection.close()

    def get_setting(self, key: str) -> str | None:
        row = self.connection.execute(
            "SELECT value FROM settings WHERE key = ?",
            (key,),
        ).fetchone()
        return str(row["value"]) if row else None

    def set_setting(self, key: str, value: str) -> None:
        self.connection.execute(
            """
            INSERT INTO settings(key, value)
            VALUES(?, ?)
            ON CONFLICT(key) DO UPDATE SET value = excluded.value
            """,
            (key, value),
        )
        self.connection.commit()

    def save_mcp_server(
        self,
        *,
        server_id: str,
        name: str,
        transport: str,
        command: str | None,
        args_json: str,
        url: str | None,
        env_json: str,
        secret_env_keys_json: str,
        enabled: bool,
        trusted: bool,
        timeout_seconds: float,
        updated_at: str,
        cwd: str | None = None,
        scope: str = "global",
        project_id: str | None = None,
    ) -> None:
        self.connection.execute(
            """
            INSERT INTO mcp_servers(
                id, name, transport, command, args_json, url, cwd, env_json,
                secret_env_keys_json, enabled, trusted, timeout_seconds, scope,
                project_id, updated_at
            )
            VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET
                name = excluded.name,
                transport = excluded.transport,
                command = excluded.command,
                args_json = excluded.args_json,
                url = excluded.url,
                cwd = excluded.cwd,
                env_json = excluded.env_json,
                secret_env_keys_json = excluded.secret_env_keys_json,
                enabled = excluded.enabled,
                trusted = excluded.trusted,
                timeout_seconds = excluded.timeout_seconds,
                scope = excluded.scope,
                project_id = excluded.project_id,
                updated_at = excluded.updated_at
            """,
            (
                server_id,
                name,
                transport,
                command,
                args_json,
                url,
                cwd,
                env_json,
                secret_env_keys_json,
                1 if enabled else 0,
                1 if trusted else 0,
                float(timeout_seconds),
                scope,
                project_id,
                updated_at,
            ),
        )
        self.connection.commit()

    def project_exists(self, project_id: str) -> bool:
        return (
            self.connection.execute(
                "SELECT 1 FROM projects WHERE id = ?",
                (project_id,),
            ).fetchone()
            is not None
        )

    def list_mcp_servers(self) -> list[dict[str, Any]]:
        rows = self.connection.execute(
            """
            SELECT
                id, name, transport, command, args_json, url, cwd, env_json,
                secret_env_keys_json, enabled, trusted, timeout_seconds, scope,
                project_id, updated_at
            FROM mcp_servers
            ORDER BY name COLLATE NOCASE ASC
            """
        ).fetchall()
        return [dict(row) for row in rows]

    def delete_mcp_server(self, server_id: str) -> None:
        self.connection.execute(
            "DELETE FROM mcp_servers WHERE id = ?",
            (server_id,),
        )
        self.connection.commit()

    def pin_context(
        self,
        *,
        thread_id: str,
        path: str,
        created_at: str,
    ) -> None:
        self.connection.execute(
            """
            INSERT INTO pinned_context(thread_id, path, created_at)
            VALUES(?, ?, ?)
            ON CONFLICT(thread_id, path) DO NOTHING
            """,
            (thread_id, path, created_at),
        )
        self.connection.commit()

    def unpin_context(self, *, thread_id: str, path: str) -> None:
        self.connection.execute(
            "DELETE FROM pinned_context WHERE thread_id = ? AND path = ?",
            (thread_id, path),
        )
        self.connection.commit()

    def list_pinned_context(self, thread_id: str) -> list[dict[str, Any]]:
        rows = self.connection.execute(
            """
            SELECT thread_id, path, created_at
            FROM pinned_context
            WHERE thread_id = ?
            ORDER BY created_at ASC, path COLLATE NOCASE ASC
            """,
            (thread_id,),
        ).fetchall()
        return [dict(row) for row in rows]

    def save_project(
        self,
        *,
        project_id: str,
        path: str,
        created_at: str,
        updated_at: str,
        active_thread_id: str | None,
    ) -> None:
        self.connection.execute(
            """
            INSERT INTO projects(
                id, path, created_at, updated_at, active_thread_id
            )
            VALUES(?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET
                path = excluded.path,
                updated_at = excluded.updated_at,
                active_thread_id = excluded.active_thread_id
            """,
            (
                project_id,
                path,
                created_at,
                updated_at,
                active_thread_id,
            ),
        )
        self.connection.commit()

    def list_projects(self) -> list[dict[str, Any]]:
        rows = self.connection.execute(
            """
            SELECT id, path, created_at, updated_at, active_thread_id
            FROM projects
            ORDER BY updated_at DESC
            """
        ).fetchall()
        return [dict(row) for row in rows]

    def save_thread(
        self,
        *,
        thread_id: str,
        project_id: str,
        title: str,
        active_model: str | None,
        created_at: str,
        updated_at: str,
    ) -> None:
        self.connection.execute(
            """
            INSERT INTO threads(
                id, project_id, title, active_model, created_at, updated_at
            )
            VALUES(?, ?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET
                title = excluded.title,
                active_model = excluded.active_model,
                updated_at = excluded.updated_at
            """,
            (
                thread_id,
                project_id,
                title,
                active_model,
                created_at,
                updated_at,
            ),
        )
        self.connection.commit()

    def import_chat(self, project_id: str, thread: dict, messages: list[dict[str, str]]) -> None:
        # Insert only. An existing or soft-deleted thread must never be overwritten.
        with self.connection:
            self.connection.execute(
                "INSERT INTO threads (id, project_id, title, active_model, created_at, updated_at) "
                "VALUES (?, ?, ?, ?, ?, ?)",
                (thread["id"], project_id, thread["title"], thread["active_model"],
                 thread["created_at"], thread["updated_at"]),
            )
            for message in messages:
                self.append_message(thread_id=thread["id"], role=message["role"], content=message["content"],
                                    receipt=message.get("receipt"), created_at=thread["created_at"], commit=False)

    def list_threads(self, project_id: str) -> list[dict[str, Any]]:
        rows = self.connection.execute(
            """
            SELECT id, project_id, title, active_model, created_at, updated_at
            FROM threads
            WHERE project_id = ? AND deleted_at IS NULL
            ORDER BY updated_at DESC
            """,
            (project_id,),
        ).fetchall()
        return [dict(row) for row in rows]

    def delete_thread(self, project_id: str, thread_id: str, deleted_at: str) -> None:
        # Keep task/checkpoint/usage audit records and project files intact.
        # One transaction removes the conversation from navigation and repairs its pointer.
        with self.connection:
            self.connection.execute("UPDATE threads SET deleted_at = ? WHERE id = ? AND project_id = ? AND deleted_at IS NULL", (deleted_at, thread_id, project_id))
            self.connection.execute("""UPDATE projects SET active_thread_id = (
                SELECT id FROM threads WHERE project_id = ? AND deleted_at IS NULL ORDER BY updated_at DESC LIMIT 1
            ) WHERE id = ? AND active_thread_id = ?""", (project_id, project_id, thread_id))
            rows = self.connection.execute("""SELECT message_images.message_id, attachments FROM message_images
                JOIN messages ON messages.id=message_images.message_id JOIN threads ON threads.id=messages.thread_id
                WHERE thread_id=? AND project_id=? AND deleted_at IS NOT NULL""", (thread_id, project_id)).fetchall()
        root = self.data_dir / "message-images"
        if root.is_symlink() or (root.exists() and root.resolve() != self.data_dir.resolve() / root.name):
            return
        from re import fullmatch
        for row in rows:
            try:
                for image in json.loads(row["attachments"]):
                    if fullmatch(r"[a-f0-9]{32}", image["id"]):
                        (root / image["id"]).unlink(missing_ok=True)
            except (ValueError, KeyError, TypeError, OSError):
                continue
            with self.connection:
                self.connection.execute("DELETE FROM message_images WHERE message_id=?", (row["message_id"],))

    def thread_is_deleted(self, project_id: str, thread_id: str) -> bool:
        row = self.connection.execute("SELECT deleted_at FROM threads WHERE project_id=? AND id=?", (project_id, thread_id)).fetchone()
        return bool(row and row[0] is not None)

    def append_message(
        self,
        *,
        thread_id: str,
        role: str,
        content: str,
        created_at: str,
        commit: bool = True,
        attachments=None,
        vision_binding=None,
        receipt=None,
    ) -> None:
        result = self.connection.execute(
            """
            INSERT INTO messages(thread_id, role, content, created_at)
            VALUES(?, ?, ?, ?)
            """,
            (thread_id, role, content, created_at),
        )
        if attachments:
            self.connection.execute("INSERT INTO message_images VALUES (?, ?, ?)",
                                    (result.lastrowid, vision_binding, json.dumps(attachments, ensure_ascii=False)))
        if receipt:
            self.connection.execute("INSERT INTO message_receipts VALUES (?, ?)",
                                    (result.lastrowid, json.dumps(receipt, ensure_ascii=False)))
        if commit:self.connection.commit()

    def list_messages(self, thread_id: str) -> list[dict]:
        rows = self.connection.execute(
            """
            SELECT role, content, attachments, binding, receipt
            FROM messages LEFT JOIN message_images ON message_images.message_id=messages.id
            LEFT JOIN message_receipts ON message_receipts.message_id=messages.id
            WHERE thread_id = ?
            ORDER BY id ASC
            """,
            (thread_id,),
        ).fetchall()
        return [
            {
                "role": str(row["role"]),
                "content": str(row["content"]),
                **({"receipt":json.loads(row["receipt"])} if row["receipt"] else {}),
                **({"attachments":json.loads(row["attachments"]), "vision_binding":row["binding"]} if row["attachments"] else {}),
            }
            for row in rows
        ]

    def save_prompt_rule(
        self,
        *,
        rule_key: str,
        scope: str,
        scope_id: str | None,
        content: str,
        enabled: bool,
        updated_at: str,
    ) -> None:
        self.connection.execute(
            """
            INSERT INTO prompt_rules(
                rule_key, scope, scope_id, content, enabled, updated_at
            )
            VALUES(?, ?, ?, ?, ?, ?)
            ON CONFLICT(rule_key) DO UPDATE SET
                scope = excluded.scope,
                scope_id = excluded.scope_id,
                content = excluded.content,
                enabled = excluded.enabled,
                updated_at = excluded.updated_at
            """,
            (
                rule_key,
                scope,
                scope_id,
                content,
                1 if enabled else 0,
                updated_at,
            ),
        )
        self.connection.commit()

    def get_prompt_rule(self, rule_key: str) -> dict[str, Any] | None:
        row = self.connection.execute(
            """
            SELECT rule_key, scope, scope_id, content, enabled, updated_at
            FROM prompt_rules
            WHERE rule_key = ?
            """,
            (rule_key,),
        ).fetchone()
        return dict(row) if row else None

    def delete_prompt_rule(self, rule_key: str) -> None:
        self.connection.execute(
            "DELETE FROM prompt_rules WHERE rule_key = ?",
            (rule_key,),
        )
        self.connection.commit()

    def delete_project(self, project_id: str) -> None:
        self.connection.execute(
            """
            DELETE FROM prompt_rules
            WHERE (scope = 'project' AND scope_id = ?)
               OR (
                    scope = 'thread'
                    AND scope_id IN (
                        SELECT id FROM threads WHERE project_id = ?
                    )
               )
            """,
            (project_id, project_id),
        )
        self.connection.execute(
            "DELETE FROM projects WHERE id = ?",
            (project_id,),
        )
        self.connection.commit()
