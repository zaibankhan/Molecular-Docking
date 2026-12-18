from __future__ import annotations

import logging
import uuid
from typing import Any, Optional

from .db import utc_now
from .supabase_client import SupabaseRest

LOG = logging.getLogger("backend.database")


class SupabaseDatabase:
    """Job-store adapter backed by the existing MOLDOCK Supabase tables."""

    def __init__(self, client: SupabaseRest):
        if not client.enabled:
            raise RuntimeError("Supabase must be configured for the production job store.")
        self.client = client

    def init(self) -> None:
        self.client.table_request(
            "GET",
            "docking_jobs",
            query={"select": "id", "limit": "1"},
        )

    def close(self) -> None:
        return None

    def ensure_profile(self, user_id: str) -> None:
        self.client.table_request(
            "POST",
            "profiles",
            query={"on_conflict": "id"},
            row={"id": user_id},
            prefer="resolution=merge-duplicates,return=minimal",
        )

    def create_job(
        self, job_id: str, user_id: str, payload: dict[str, Any], config: dict[str, Any],
        *, ready_for_worker: bool = True,
    ) -> dict[str, Any]:
        now = utc_now()
        rows = self.client.table_request(
            "POST",
            "docking_jobs",
            row={
                "id": job_id,
                "user_id": user_id,
                "status": "queued",
                "ready_for_worker": ready_for_worker,
                "input_payload": payload,
                "config": config,
                "created_at": now,
                "updated_at": now,
            },
        )
        if not rows:
            raise RuntimeError("Supabase did not return the newly created docking job.")
        return self._decode_job(rows[0])

    def set_job_ready(self, job_id: str) -> None:
        rows = self.client.table_request(
            "PATCH",
            "docking_jobs",
            filters={"id": f"eq.{job_id}", "status": "eq.queued"},
            row={"ready_for_worker": True, "updated_at": utc_now()},
            prefer="return=representation",
        )
        if not rows:
            raise RuntimeError("Could not make the newly created docking job available to workers.")

    def add_job_file(self, file_id: str, job_id: str, user_id: str, role: str,
                     filename: str, storage_path: str, size_bytes: int | None = None) -> None:
        self.client.table_request(
            "POST",
            "uploaded_files",
            row={
                "id": file_id,
                "job_id": job_id,
                "user_id": user_id,
                "kind": role,
                "filename": filename,
                "storage_path": storage_path,
                "size_bytes": size_bytes,
                "created_at": utc_now(),
            },
            prefer="return=minimal",
        )

    def get_job(self, job_id: str, user_id: str) -> Optional[dict[str, Any]]:
        rows = self.client.table_request(
            "GET",
            "docking_jobs",
            filters={"id": f"eq.{job_id}", "user_id": f"eq.{user_id}"},
            query={"select": "*", "limit": "1"},
        )
        if not rows:
            return None
        job = self._decode_job(rows[0])
        job["result"] = self._get_result(job_id, user_id)
        return job

    def get_job_internal(self, job_id: str) -> Optional[dict[str, Any]]:
        rows = self.client.table_request(
            "GET",
            "docking_jobs",
            filters={"id": f"eq.{job_id}"},
            query={"select": "*", "limit": "1"},
        )
        if not rows:
            return None
        job = self._decode_job(rows[0])
        job["result"] = self._get_result(job_id, job["user_id"])
        return job

    def list_jobs(self, user_id: str, limit: int = 100) -> list[dict[str, Any]]:
        rows = self.client.table_request(
            "GET",
            "docking_jobs",
            filters={"user_id": f"eq.{user_id}"},
            query={"select": "*", "order": "created_at.desc", "limit": str(limit)},
        )
        return [self._decode_job(row) for row in rows]

    def list_job_files(self, job_id: str, user_id: str) -> list[dict[str, Any]]:
        return self.client.table_request(
            "GET", "uploaded_files",
            filters={"job_id": f"eq.{job_id}", "user_id": f"eq.{user_id}"},
            query={"select": "id,kind,filename,storage_path,size_bytes", "limit": "100"},
        )

    def claim_next_queued(self, worker_id: str | None = None) -> Optional[dict[str, Any]]:
        rows = self.client.rpc("claim_docking_job", {
            "p_worker_id": worker_id or str(uuid.uuid4()),
            "p_lease_seconds": 120,
        })
        if not rows:
            return None
        job = self._decode_job(rows[0])
        job["result"] = None
        return job

    def heartbeat(self, job_id: str, worker_id: str, lease_seconds: int = 120) -> bool:
        rows = self.client.rpc("heartbeat_docking_job", {
            "p_job_id": job_id, "p_worker_id": worker_id, "p_lease_seconds": lease_seconds,
        })
        return bool(rows and rows[0].get("value"))

    def recover_stale_running(self, error_message: str = "Worker lease expired; job requeued.") -> int:
        rows = self.client.rpc("recover_expired_docking_jobs", {"p_error": error_message})
        return int(rows[0].get("recovered", 0)) if rows else 0

    def append_log(self, job_id: str, text: str) -> None:
        if text:
            LOG.info("Job %s: %s", job_id, text.rstrip())

    def update_out_dir(self, job_id: str, out_dir: str) -> None:
        raise RuntimeError("Supabase job records must not persist worker-local filesystem paths.")

    def finish_claimed_job(self, job_id: str, worker_id: str, status: str, *,
                           result: Optional[dict[str, Any]] = None, error: Optional[str] = None) -> None:
        rows = self.client.rpc("finish_docking_job", {
            "p_job_id": job_id, "p_worker_id": worker_id, "p_status": status,
            "p_error": error, "p_result": result,
        })
        if not rows or not rows[0].get("value"):
            raise RuntimeError("Job lease was lost before completion; result was not finalized.")

    def _get_result(self, job_id: str, user_id: str) -> Optional[dict[str, Any]]:
        rows = self.client.table_request(
            "GET",
            "docking_results",
            filters={"job_id": f"eq.{job_id}", "user_id": f"eq.{user_id}"},
            query={"select": "result_json", "limit": "1"},
        )
        return rows[0].get("result_json") if rows else None

    @staticmethod
    def _result_summary(result: dict[str, Any]) -> dict[str, Any]:
        docking = result.get("docking") or {}
        best = docking.get("best_pose") or {}
        return {
            "best_affinity": best.get("affinity_kcal_mol"),
            "num_modes": docking.get("num_modes"),
            "ligand_smiles": (result.get("ligand") or {}).get("canonical_smiles"),
        }

    @staticmethod
    def _decode_job(row: dict[str, Any]) -> dict[str, Any]:
        return {
            **row,
            "payload": row.get("input_payload") or {},
            "config": row.get("config") or {},
            "result": None,
            "log_text": "",
        }
