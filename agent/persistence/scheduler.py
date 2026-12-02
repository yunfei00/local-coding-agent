"""SQLite records and calendar rules for the desktop task scheduler."""
from __future__ import annotations

import re
import sqlite3
import json
import hashlib
import os
from contextlib import contextmanager
from datetime import date, datetime, time, timedelta, timezone
from uuid import uuid4
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

SCHEMA = """
CREATE TABLE IF NOT EXISTS scheduled_tasks (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    kind TEXT NOT NULL CHECK(kind IN ('reminder','smart')),
    project_id TEXT,
    profile_id TEXT,
    body TEXT NOT NULL,
    target_file TEXT NOT NULL DEFAULT '',
    expected TEXT NOT NULL DEFAULT '',
    rule TEXT NOT NULL,
    zone TEXT NOT NULL,
    enabled INTEGER NOT NULL,
    next_run_at INTEGER,
    missed TEXT NOT NULL,
    retries INTEGER NOT NULL,
    timeout INTEGER NOT NULL,
    revision INTEGER NOT NULL DEFAULT 1,
    deleted INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS scheduled_tasks_due ON scheduled_tasks(enabled, next_run_at);
CREATE TABLE IF NOT EXISTS scheduled_grants (
    task_id TEXT NOT NULL REFERENCES scheduled_tasks(id),
    revision INTEGER NOT NULL,
    fingerprint TEXT NOT NULL,
    granted_at INTEGER NOT NULL,
    revoked_at INTEGER,
    PRIMARY KEY(task_id, revision)
);
CREATE TABLE IF NOT EXISTS scheduled_runs (
    id TEXT PRIMARY KEY,
    task_id TEXT NOT NULL REFERENCES scheduled_tasks(id),
    scheduled_at INTEGER,
    queued_at INTEGER NOT NULL,
    started_at INTEGER,
    finished_at INTEGER,
    retry_at INTEGER,
    state TEXT NOT NULL,
    attempt INTEGER NOT NULL DEFAULT 0,
    revision INTEGER NOT NULL,
    model TEXT,
    code TEXT,
    result TEXT,
    thread_id TEXT,
    UNIQUE(task_id, scheduled_at)
);
CREATE INDEX IF NOT EXISTS scheduled_runs_queue ON scheduled_runs(state, queued_at);
CREATE INDEX IF NOT EXISTS scheduled_runs_history ON scheduled_runs(task_id, queued_at DESC);
"""


def zone_info(zone: str) -> ZoneInfo:
    if not isinstance(zone, str) or len(zone) > 100:
        raise ValueError("无效 IANA 时区")
    try:
        return ZoneInfo(zone)
    except (ZoneInfoNotFoundError, ValueError) as exc:
        raise ValueError("无效 IANA 时区") from exc


def validate_rule(rule: dict) -> dict:
    if not isinstance(rule, dict):
        raise ValueError("无效时间规则")
    kind = rule.get("type")
    if kind in ("once", "interval"):
        anchor = rule.get("at")
        if type(anchor) is not int or not 0 <= anchor <= 4_102_444_800_000:
            raise ValueError("无效 UTC 时间")
        if kind == "once":
            return {"type": kind, "at": anchor}
        minutes = rule.get("minutes")
        if type(minutes) is not int or not 1 <= minutes <= 10_080:
            raise ValueError("间隔须在 1 到 10080 分钟之间")
        return {"type": kind, "at": anchor, "minutes": minutes}
    clock = rule.get("time")
    if kind not in ("daily", "weekly", "weekdays") or not isinstance(clock, str) or not re.fullmatch(r"(?:[01][0-9]|2[0-3]):[0-5][0-9]", clock):
        raise ValueError("无效本地时间规则")
    days = rule.get("days", [])
    if kind == "weekly" and (not isinstance(days, list) or not days or len(days) > 7 or any(type(x) is not int or not 0 <= x <= 6 for x in days)):
        raise ValueError("至少选择一个有效星期")
    exclude = rule.get("exclude", [])
    if not isinstance(exclude, list) or len(exclude) > 366:
        raise ValueError("排除日期过多")
    for value in exclude:
        if not isinstance(value, str) or not re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}", value):
            raise ValueError("无效排除日期")
        date.fromisoformat(value)
    return {"type": kind, "time": clock, "days": sorted(set(days)) if kind == "weekly" else [], "exclude": sorted(set(exclude))}


def next_after(rule: dict, zone: str, after: int) -> int | None:
    """Compute a strictly later occurrence. DST gaps skip; folds use the first instant."""
    kind = rule["type"]
    if kind == "once":
        return rule["at"] if rule["at"] > after else None
    if kind == "interval":
        period = rule["minutes"] * 60_000
        return rule["at"] + max(0, (after - rule["at"]) // period + 1) * period
    tz = zone_info(zone)
    day = datetime.fromtimestamp(after / 1000, timezone.utc).astimezone(tz).date()
    clock = time.fromisoformat(rule["time"])
    excluded = set(rule["exclude"])
    days = range(7) if kind == "daily" else range(5) if kind == "weekdays" else rule["days"]
    for offset in range(370 * 7):
        candidate = day + timedelta(days=offset)
        if candidate.weekday() not in days or candidate.isoformat() in excluded:
            continue
        wall = datetime.combine(candidate, clock)
        aware = wall.replace(tzinfo=tz, fold=0)
        utc = aware.astimezone(timezone.utc)
        if utc.astimezone(tz).replace(tzinfo=None) != wall:
            continue
        stamp = int(utc.timestamp() * 1000)
        if stamp > after:
            return stamp
    raise ValueError("找不到有效的下一次执行时间")


def migrate(connection: sqlite3.Connection) -> None:
    connection.executescript(SCHEMA)


GRACE_MS = 60_000
LIVE_STATES = ("queued", "running", "retry_wait")
TERMINAL_STATES = {"succeeded", "partial", "failed", "cancelled", "interrupted", "skipped", "waiting_approval"}


class TaskSchedulerStore:
    def __init__(self, store, clock, catalog):
        self.store, self.db, self.clock, self.catalog = store, store.connection, clock, catalog

    @contextmanager
    def transaction(self):
        with self.db:
            self.db.execute("BEGIN IMMEDIATE")
            yield

    def _scope(self, task):
        if task["kind"] == "reminder":
            return None
        row = self.db.execute("SELECT path FROM projects WHERE id=?", (task["project_id"],)).fetchone()
        if not row or self.store.get_setting("project.hidden:" + task["project_id"]) == "1" or not os.path.isdir(row["path"]):
            raise ValueError("已授权工程不可用")
        catalog = self.catalog()
        profile = next((p for p in catalog["profiles"] if p["model_profile_id"] == task["profile_id"]), None)
        connection = profile and next((c for c in catalog["connections"] if c["connection_id"] == profile["connection_id"] and c["enabled"]), None)
        if not connection or connection["provider_type"] != "ollama":
            raise ValueError("无人值守任务需要启用的本地 Ollama 模型配置")
        return [os.path.realpath(row["path"]), profile, connection]

    def local_profile(self, profile_id):
        catalog = self.catalog()
        profile = next((p for p in catalog["profiles"] if p["model_profile_id"] == profile_id), None)
        connection = profile and next((c for c in catalog["connections"] if c["connection_id"] == profile["connection_id"] and c["enabled"]), None)
        if not connection or connection["provider_type"] != "ollama":
            raise ValueError("请选择启用的已保存本地模型")
        return {"profile": profile, "base_url": connection["base_url"]}

    def _fingerprint(self, task):
        fields = [task[key] for key in ("kind", "project_id", "profile_id", "title", "body", "target_file", "expected", "rule", "zone", "missed", "retries", "timeout")]
        return hashlib.sha256(json.dumps([fields, self._scope(task)], sort_keys=True).encode()).hexdigest()

    def _task(self, task_id):
        task = self.db.execute("SELECT * FROM scheduled_tasks WHERE id=? AND deleted=0", (task_id,)).fetchone()
        if not task:
            raise ValueError("任务不存在")
        return dict(task)

    def _authorized(self, task):
        if task["kind"] == "reminder":
            return True
        grant = self.db.execute("SELECT fingerprint FROM scheduled_grants WHERE task_id=? AND revision=? AND revoked_at IS NULL", (task["id"], task["revision"])).fetchone()
        try:
            return bool(grant and grant["fingerprint"] == self._fingerprint(task))
        except ValueError:
            return False

    def _stop_task_runs(self, task_id, now):
        self.db.execute("""UPDATE scheduled_runs SET state='cancelled', code='CONFIG_CHANGED', finished_at=?
                        WHERE task_id=? AND state IN ('queued','running','retry_wait')""", (now, task_id))

    def save(self, data, authorize=False):
        title, body, expected, target = (data.get(key, "") for key in ("title", "body", "expected", "target_file"))
        if not all(isinstance(value, str) for value in (title, body, expected, target)) or not title.strip() or len(title) > 120 or not body.strip() or len(body) > 6000:
            raise ValueError("标题或内容不符合长度要求")
        kind, zone = data.get("kind"), data.get("zone")
        if kind not in ("reminder", "smart"):
            raise ValueError("仅支持提醒与智能任务")
        if kind == "smart" and not re.fullmatch(r"[A-Za-z0-9_.:-]{6,80}", expected):
            raise ValueError("智能任务需要由用户指定的可验证结果标记（6–80 个 ASCII 字符）")
        if kind == "smart" and (len(target) > 500 or any(part in ("", ".", "..") for part in target.split("/")) or re.search(r'[:\\*?<>|"\x00-\x1f]', target)):
            raise ValueError("请输入相对于工程根目录的单个文件路径")
        zone_info(zone)
        rule = validate_rule(data.get("rule"))
        missed, retries, timeout = (data.get(key) for key in ("missed", "retries", "timeout"))
        if missed not in ("skip", "coalesce") or type(retries) is not int or not 0 <= retries <= 3 or type(timeout) is not int or not 5 <= timeout <= 900:
            raise ValueError("无效错过、重试或超时设置")
        if type(data.get("enabled")) is not bool or (kind == "smart" and not all(isinstance(data.get(key), str) and data[key] for key in ("project_id", "profile_id"))):
            raise ValueError("缺少启用状态、工程或模型")
        now = self.clock()
        with self.transaction():
            previous = self._task(data["id"]) if data.get("id") else None
            if previous and data.get("revision") != previous["revision"]:
                raise ValueError("任务已更新，请刷新后再编辑")
            task = dict(
                id=previous["id"] if previous else uuid4().hex, title=title.strip(), kind=kind,
                project_id=data.get("project_id") if kind == "smart" else None,
                profile_id=data.get("profile_id") if kind == "smart" else None,
                body=body.strip(), expected=expected if kind == "smart" else "", target_file=target if kind == "smart" else "",
                rule=json.dumps(rule, sort_keys=True), zone=zone, enabled=int(data["enabled"]),
                next_run_at=next_after(rule, zone, now - 1) if data["enabled"] else None,
                missed=missed, retries=retries, timeout=timeout, revision=previous["revision"] + 1 if previous else 1,
            )
            fingerprint = self._fingerprint(task) if kind == "smart" else None
            if kind == "smart" and not authorize:
                task["enabled"], task["next_run_at"] = 0, None
            self.db.execute("""
                INSERT INTO scheduled_tasks(id,title,kind,project_id,profile_id,body,target_file,expected,rule,zone,enabled,next_run_at,missed,retries,timeout,revision)
                VALUES(:id,:title,:kind,:project_id,:profile_id,:body,:target_file,:expected,:rule,:zone,:enabled,:next_run_at,:missed,:retries,:timeout,:revision)
                ON CONFLICT(id) DO UPDATE SET title=excluded.title,kind=excluded.kind,project_id=excluded.project_id,
                profile_id=excluded.profile_id,body=excluded.body,target_file=excluded.target_file,expected=excluded.expected,rule=excluded.rule,zone=excluded.zone,
                enabled=excluded.enabled,next_run_at=excluded.next_run_at,missed=excluded.missed,retries=excluded.retries,
                timeout=excluded.timeout,revision=excluded.revision
            """, task)
            if previous:
                self.db.execute("UPDATE scheduled_grants SET revoked_at=? WHERE task_id=? AND revoked_at IS NULL", (now, task["id"]))
                self._stop_task_runs(task["id"], now)
            if fingerprint and authorize:
                self.db.execute("INSERT INTO scheduled_grants VALUES(?,?,?,?,NULL)", (task["id"], task["revision"], fingerprint, now))
        return self._public(task)

    def _public(self, task):
        return {**task, "rule": json.loads(task["rule"]), "authorized": self._authorized(task)}

    def toggle(self, task_id, enabled):
        if type(enabled) is not bool:
            raise ValueError("无效任务状态")
        now = self.clock()
        with self.transaction():
            task = self._task(task_id)
            if enabled and not self._authorized(task):
                raise ValueError("任务需要重新授权")
            due = next_after(json.loads(task["rule"]), task["zone"], now - 1) if enabled else None
            self.db.execute("UPDATE scheduled_tasks SET enabled=?,next_run_at=? WHERE id=?", (enabled, due, task_id))
            if not enabled:
                self._stop_task_runs(task_id, now)

    def revoke(self, task_id, *, delete=False):
        now = self.clock()
        with self.transaction():
            self._task(task_id)
            self.db.execute("UPDATE scheduled_grants SET revoked_at=? WHERE task_id=? AND revoked_at IS NULL", (now, task_id))
            self.db.execute("UPDATE scheduled_tasks SET enabled=0,next_run_at=NULL,deleted=? WHERE id=?", (delete, task_id))
            self._stop_task_runs(task_id, now)

    def _queue(self, task, now, scheduled_at=None, state="queued", code=None):
        run_id = uuid4().hex
        finished = now if state in TERMINAL_STATES else None
        self.db.execute("""INSERT OR IGNORE INTO scheduled_runs
            (id,task_id,scheduled_at,queued_at,finished_at,state,revision,code) VALUES(?,?,?,?,?,?,?,?)""",
            (run_id, task["id"], scheduled_at, now, finished, state, task["revision"], code))
        return run_id

    def run_now(self, task_id):
        with self.transaction():
            task = self._task(task_id)
            if not self._authorized(task):
                raise ValueError("任务没有有效授权")
            return self._queue(task, self.clock())

    def claim(self, *, smart_available, paused=False):
        now = self.clock()
        with self.transaction():
            if paused:
                return None
            due = self.db.execute("SELECT * FROM scheduled_tasks WHERE enabled=1 AND deleted=0 AND next_run_at<=?", (now,)).fetchall()
            for task in due:
                stamp = task["next_run_at"]
                future = next_after(json.loads(task["rule"]), task["zone"], now)
                self.db.execute("UPDATE scheduled_tasks SET next_run_at=? WHERE id=?", (future, task["id"]))
                if not self._authorized(task):
                    self._queue(task, now, stamp, "waiting_approval", "AUTHORIZATION_REQUIRED")
                    self.db.execute("UPDATE scheduled_tasks SET enabled=0,next_run_at=NULL WHERE id=?", (task["id"],))
                elif now - stamp >= GRACE_MS and task["missed"] == "skip":
                    self._queue(task, now, stamp, "skipped", "MISSED")
                elif not self.db.execute("SELECT 1 FROM scheduled_runs WHERE task_id=? AND scheduled_at IS NOT NULL AND state IN ('queued','running','retry_wait')", (task["id"],)).fetchone():
                    self._queue(task, now, stamp)
            if self.db.execute("SELECT 1 FROM scheduled_runs WHERE state='running'").fetchone():
                return None
            self.db.execute("""UPDATE scheduled_runs SET state='failed',code='RETRY_EXPIRED',finished_at=?,retry_at=NULL
                WHERE state='retry_wait' AND queued_at+3600000<=?""", (now, now))
            rows = self.db.execute("""SELECT r.id AS run_id,r.attempt,r.revision AS run_revision,t.*
                FROM scheduled_runs r JOIN scheduled_tasks t ON t.id=r.task_id
                WHERE (r.state='queued' OR (r.state='retry_wait' AND r.retry_at<=?)) AND t.deleted=0
                AND (t.kind='reminder' OR ?) ORDER BY r.queued_at,r.id""", (now, smart_available)).fetchall()
            for row in rows:
                if row["revision"] != row["run_revision"] or not self._authorized(row):
                    self.db.execute("UPDATE scheduled_runs SET state='waiting_approval',code='AUTHORIZATION_REQUIRED',finished_at=? WHERE id=?", (now, row["run_id"]))
                    continue
                self.db.execute("UPDATE scheduled_runs SET state='running',started_at=?,attempt=attempt+1 WHERE id=?", (now, row["run_id"]))
                return {**dict(row), "attempt": row["attempt"] + 1, "scope": self._scope(row)}
        return None

    def active(self, run_id):
        row = self.db.execute("""SELECT t.*,r.revision AS run_revision FROM scheduled_runs r
            JOIN scheduled_tasks t ON t.id=r.task_id WHERE r.id=? AND r.state='running' AND t.deleted=0""", (run_id,)).fetchone()
        return bool(row and row["revision"] == row["run_revision"] and self._authorized(row))

    def cancel(self, run_id):
        with self.transaction():
            self.db.execute("""UPDATE scheduled_runs SET state='cancelled',code='USER_CANCELLED',finished_at=?
                WHERE id=? AND state IN ('queued','running','retry_wait')""", (self.clock(), run_id))

    def finish(self, run_id, state, code=None, result=None, *, retryable=False, model=None):
        if state not in TERMINAL_STATES:
            raise ValueError("无效执行终态")
        now = self.clock()
        with self.transaction():
            row = self.db.execute("""SELECT r.attempt,r.queued_at,t.retries,t.timeout FROM scheduled_runs r
                JOIN scheduled_tasks t ON t.id=r.task_id WHERE r.id=? AND r.state='running'""", (run_id,)).fetchone()
            if not row:
                return False
            retry = now + 1000 * 15 * (2 ** (row["attempt"] - 1))
            if retryable and state == "failed" and row["attempt"] <= row["retries"] and retry + row["timeout"] * 1000 <= row["queued_at"] + 3_600_000:
                self.db.execute("UPDATE scheduled_runs SET state='retry_wait',retry_at=?,code=? WHERE id=?", (retry, code, run_id))
            else:
                self.db.execute("UPDATE scheduled_runs SET state=?,code=?,result=?,finished_at=?,retry_at=NULL,model=? WHERE id=?",
                                (state, code, result, now, model, run_id))
            return True

    def recover(self):
        with self.transaction():
            self.db.execute("""UPDATE scheduled_runs SET state='interrupted',code='SERVICE_INTERRUPTED',finished_at=? WHERE state='running'""", (self.clock(),))

    def list(self):
        tasks = [self._public(dict(row)) for row in self.db.execute("SELECT * FROM scheduled_tasks WHERE deleted=0 ORDER BY title,id")]
        runs = [dict(row) for row in self.db.execute("""SELECT r.*,t.title FROM scheduled_runs r JOIN scheduled_tasks t ON r.task_id=t.id
            ORDER BY r.queued_at DESC,r.id LIMIT 200""")]
        return {"tasks": tasks, "runs": runs, "history_days": int(self.store.get_setting("scheduler.history_days") or "0")}

    def retain(self, days):
        if type(days) is not int or days not in (0, 7, 30, 90):
            raise ValueError("无效保留周期")
        self.store.set_setting("scheduler.history_days", str(days))
        self.trim_results(days)

    def trim_results(self, days):
        if days:
            with self.transaction():
                self.db.execute("""UPDATE scheduled_runs SET result=NULL,model=NULL
                    WHERE state IN ('succeeded','skipped','cancelled') AND finished_at<? AND (result IS NOT NULL OR model IS NOT NULL)""",
                    (self.clock()-days*86_400_000,))
