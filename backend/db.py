from __future__ import annotations

import json
import sqlite3
import threading
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Optional


def utc_now() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


class Database:
    def __init__(self, path: Path):
        self.path = path
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self._lock = threading.Lock()
        self._conn = sqlite3.connect(str(self.path), check_same_thread=False)
        self._conn.row_factory = sqlite3.Row
        with self._lock:
            self._conn.execute("PRAGMA journal_mode=WAL")
            self._conn.execute("PRAGMA foreign_keys=ON")

    def close(self) -> None:
        with self._lock:
            self._conn.close()

    def _execute(self, sql: str, params: tuple[Any, ...] = ()) -> None:
        with self._lock:
            self._conn.execute(sql, params)
            self._conn.commit()

    def _fetchone(self, sql: str, params: tuple[Any, ...] = ()) -> Optional[dict[str, Any]]:
        with self._lock:
            cur = self._conn.execute(sql, params)
            row = cur.fetchone()
            return dict(row) if row else None

    def _fetchall(self, sql: str, params: tuple[Any, ...] = ()) -> list[dict[str, Any]]:
        with self._lock:
            cur = self._conn.execute(sql, params)
            return [dict(r) for r in cur.fetchall()]

    def init(self) -> None:
        self._execute(
            """
            CREATE TABLE IF NOT EXISTS docking_jobs (
                id TEXT PRIMARY KEY,
                user_id TEXT NOT NULL,
                status TEXT NOT NULL,
                ready_for_worker INTEGER NOT NULL DEFAULT 1,
                payload_json TEXT NOT NULL,
                config_json TEXT,
                result_json TEXT,
                error TEXT,
                log_text TEXT NOT NULL DEFAULT '',
                out_dir TEXT,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                started_at TEXT,
                finished_at TEXT
            )
            """
        )
        self._execute(
            """
            CREATE TABLE IF NOT EXISTS job_files (
                id TEXT PRIMARY KEY,
                job_id TEXT NOT NULL,
                user_id TEXT NOT NULL,
                role TEXT NOT NULL,
                filename TEXT NOT NULL,
                local_path TEXT NOT NULL,
                storage_path TEXT,
                created_at TEXT NOT NULL,
                FOREIGN KEY(job_id) REFERENCES docking_jobs(id)
            )
            """
        )
        with self._lock:
            columns = {
                row["name"] for row in self._conn.execute("PRAGMA table_info(docking_jobs)")
            }
            if "ready_for_worker" not in columns:
                self._conn.execute(
                    "ALTER TABLE docking_jobs ADD COLUMN ready_for_worker INTEGER NOT NULL DEFAULT 1"
                )
                self._conn.commit()
        self._execute(
            "CREATE INDEX IF NOT EXISTS idx_jobs_user_created ON docking_jobs(user_id, created_at DESC)"
        )
        self._execute(
            "CREATE INDEX IF NOT EXISTS idx_jobs_status_created ON docking_jobs(status, created_at ASC)"
        )

    def create_job(self, job_id: str, user_id: str, payload: dict[str, Any],
                   config: dict[str, Any], *, ready_for_worker: bool = True) -> dict[str, Any]:
        now = utc_now()
        self._execute(
            """
            INSERT INTO docking_jobs (id, user_id, status, ready_for_worker, payload_json, config_json, created_at, updated_at)
            VALUES (?, ?, 'queued', ?, ?, ?, ?, ?)
            """,
            (job_id, user_id, int(ready_for_worker), json.dumps(payload), json.dumps(config), now, now),
        )
        return self.get_job(job_id, user_id)  # type: ignore[return-value]

    def add_job_file(self, file_id: str, job_id: str, user_id: str, role: str, filename: str, local_path: str) -> None:
        self._execute(
            """
            INSERT INTO job_files (id, job_id, user_id, role, filename, local_path, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            """,
            (file_id, job_id, user_id, role, filename, local_path, utc_now()),
        )

    def list_job_files(self, job_id: str, user_id: str) -> list[dict[str, Any]]:
        rows = self._fetchall(
            "SELECT id, role AS kind, filename, storage_path, local_path FROM job_files WHERE job_id = ? AND user_id = ?",
            (job_id, user_id),
        )
        return rows

    def get_job(self, job_id: str, user_id: str) -> Optional[dict[str, Any]]:
        row = self._fetchone(
            "SELECT * FROM docking_jobs WHERE id = ? AND user_id = ?",
            (job_id, user_id),
        )
        return self._decode_job(row) if row else None

    def get_job_internal(self, job_id: str) -> Optional[dict[str, Any]]:
        row = self._fetchone("SELECT * FROM docking_jobs WHERE id = ?", (job_id,))
        return self._decode_job(row) if row else None

    def list_jobs(self, user_id: str, limit: int = 100) -> list[dict[str, Any]]:
        rows = self._fetchall(
            "SELECT * FROM docking_jobs WHERE user_id = ? ORDER BY created_at DESC LIMIT ?",
            (user_id, limit),
        )
        return [self._decode_job(r) for r in rows]

    def claim_next_queued(self) -> Optional[dict[str, Any]]:
        with self._lock:
            cur = self._conn.execute(
                "SELECT id FROM docking_jobs WHERE status = 'queued' AND ready_for_worker = 1 ORDER BY created_at ASC LIMIT 1"
            )
            row = cur.fetchone()
            if not row:
                return None
            job_id = row["id"]
            now = utc_now()
            cur = self._conn.execute(
                """
                UPDATE docking_jobs
                SET status = 'running', started_at = COALESCE(started_at, ?), updated_at = ?
                WHERE id = ? AND status = 'queued'
                """,
                (now, now, job_id),
            )
            self._conn.commit()
            if cur.rowcount != 1:
                return None
            cur = self._conn.execute("SELECT * FROM docking_jobs WHERE id = ?", (job_id,))
            claimed = cur.fetchone()
            return self._decode_job(dict(claimed)) if claimed else None

    def recover_stale_running(self, error_message: str = "Worker restarted before job completed.") -> int:
        now = utc_now()
        with self._lock:
            cur = self._conn.execute(
                """
                UPDATE docking_jobs
                SET status = 'failed', error = COALESCE(error, ?), finished_at = COALESCE(finished_at, ?), updated_at = ?
                WHERE status = 'running'
                """,
                (error_message, now, now),
            )
            self._conn.commit()
            return cur.rowcount or 0

    def append_log(self, job_id: str, text: str) -> None:
        if not text:
            return
        with self._lock:
            self._conn.execute(
                "UPDATE docking_jobs SET log_text = COALESCE(log_text, '') || ?, updated_at = ? WHERE id = ?",
                (text, utc_now(), job_id),
            )
            self._conn.commit()

    def finish_job(self, job_id: str, status: str, *, result: Optional[dict[str, Any]] = None,
                   error: Optional[str] = None, out_dir: Optional[str] = None) -> None:
        now = utc_now()
        self._execute(
            """
            UPDATE docking_jobs
            SET status = ?, result_json = ?, error = ?, out_dir = ?, finished_at = ?, updated_at = ?
            WHERE id = ?
            """,
            (status, json.dumps(result) if result is not None else None, error, out_dir, now, now, job_id),
        )

    def update_out_dir(self, job_id: str, out_dir: str) -> None:
        self._execute(
            "UPDATE docking_jobs SET out_dir = ?, updated_at = ? WHERE id = ?",
            (out_dir, utc_now(), job_id),
        )

    def set_job_ready(self, job_id: str) -> None:
        self._execute(
            "UPDATE docking_jobs SET ready_for_worker = 1, updated_at = ? WHERE id = ? AND status = 'queued'",
            (utc_now(), job_id),
        )

    def _decode_job(self, row: dict[str, Any]) -> dict[str, Any]:
        out = dict(row)
        for key in ("payload_json", "config_json", "result_json"):
            raw = out.get(key)
            out[key.replace("_json", "")] = json.loads(raw) if raw else None
        out.pop("payload_json", None)
        out.pop("config_json", None)
        out.pop("result_json", None)
        return out
