"""SQLite records and calendar rules for the desktop task scheduler."""
from __future__ import annotations

import re
import sqlite3
from datetime import date, datetime, time, timedelta, timezone
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

SCHEMA = """
CREATE TABLE IF NOT EXISTS scheduled_tasks (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    kind TEXT NOT NULL CHECK(kind IN ('reminder','smart')),
    project_id TEXT,
    profile_id TEXT,
    body TEXT NOT NULL,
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
