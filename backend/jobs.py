from __future__ import annotations

import json
import logging
import threading
import time
import uuid
from pathlib import Path
from typing import Any

from pipeline.config import DockingConfig

from .db import utc_now
from .settings import Settings
from .supabase_client import SupabaseRest

LOG = logging.getLogger("backend.jobs")


class JobLogHandler(logging.Handler):
    def __init__(self, db, job_id: str):
        super().__init__()
        self.db = db
        self.job_id = job_id

    def emit(self, record: logging.LogRecord) -> None:
        try:
            msg = self.format(record)
        except Exception:
            msg = record.getMessage()
        self.db.append_log(self.job_id, msg + "\n")


class JobManager:
    def __init__(self, settings: Settings, db, supabase: SupabaseRest):
        self.settings = settings
        self.db = db
        self.supabase = supabase
        self.worker_id = str(uuid.uuid4())

    def start(self) -> None:
        return None

    def stop(self) -> None:
        return None

    def run_worker(self, *, once: bool = False, stop_event: threading.Event | None = None) -> None:
        if not self.supabase.enabled:
            raise RuntimeError("The durable worker requires the Supabase job store.")
        while stop_event is None or not stop_event.is_set():
            self.db.recover_stale_running()
            job = self.db.claim_next_queued(self.worker_id)
            if job is None:
                if once:
                    return
                if stop_event is not None:
                    stop_event.wait(self.settings.worker_poll_seconds)
                else:
                    time.sleep(self.settings.worker_poll_seconds)
                continue
            lost = threading.Event()

            def heartbeat() -> None:
                while not lost.wait(30):
                    try:
                        if not self.db.heartbeat(job["id"], self.worker_id):
                            LOG.error("Worker lease lost for job %s", job["id"])
                            return
                    except Exception:
                        LOG.exception("Could not renew worker lease for job %s", job["id"])
                        return

            beat = threading.Thread(target=heartbeat, daemon=True)
            beat.start()
            try:
                self._prepare_storage_inputs(job)
                self._process_job(job)
            except Exception as exc:
                LOG.exception("Worker could not process job %s", job.get("id"))
                self.db.finish_claimed_job(job["id"], self.worker_id, "failed",
                                           error=f"{type(exc).__name__}: {exc}")
            finally:
                lost.set()
                beat.join(timeout=2)
            if once:
                return

    def _prepare_storage_inputs(self, job: dict[str, Any]) -> None:
        config = job.get("config") or {}
        files = self.db.list_job_files(job["id"], job["user_id"])
        role_keys = {item["kind"]: item["storage_path"] for item in files if item.get("storage_path")}
        target_dir = self.settings.runs_dir / "api_jobs" / job["id"] / "inputs"
        target_dir.mkdir(parents=True, exist_ok=True)
        for role, field in (("receptor", "receptor"), ("ligand", "ligand"), ("box", "box_source")):
            value = config.get(field)
            if isinstance(value, str) and value.startswith("storage://"):
                key = value[len("storage://"):]
                if role_keys.get(role) != key:
                    raise RuntimeError("Queued job input reference does not match its owner-scoped file record.")
                filename = Path(key).name
                local_path = target_dir / filename
                local_path.write_bytes(self.supabase.download_file(key))
                config[field] = str(local_path)
        job["config"] = config

    def create_docking_job(
        self, user_id: str, payload: dict[str, Any], config: DockingConfig, *,
        job_id: str | None = None, defer_enqueue: bool = False,
    ) -> dict[str, Any]:
        job_id = job_id or str(uuid.uuid4())
        config_payload = config.to_dict()
        config_payload["receptor"] = config.receptor
        config_payload["ligand"] = config.ligand
        config_payload["out_dir"] = None
        ensure_profile = getattr(self.db, "ensure_profile", None)
        if ensure_profile:
            ensure_profile(user_id)
        job = self.db.create_job(
            job_id, user_id, payload, config_payload,
            **({"ready_for_worker": False} if defer_enqueue else {}),
        )
        self._record_activity(user_id, "docking_submitted", {"job_id": job_id})
        return job

    def _process_job(self, job: dict[str, Any]) -> None:
        job_id = job["id"]
        user_id = job["user_id"]
        cfg_data = job.get("config") or {}
        out_dir = Path(cfg_data.get("out_dir") or (self.settings.runs_dir / job_id))
        out_dir.mkdir(parents=True, exist_ok=True)
        if not self.supabase.enabled:
            self.db.update_out_dir(job_id, str(out_dir))

        handler = JobLogHandler(self.db, job_id)
        handler.setFormatter(logging.Formatter("[%(levelname)s] %(message)s"))
        pipeline_logger = logging.getLogger("pipeline")
        pipeline_logger.addHandler(handler)
        pipeline_logger.setLevel(logging.INFO)
        old_propagate = pipeline_logger.propagate
        pipeline_logger.propagate = False
        try:
            from pipeline.orchestrator import run as run_pipeline

            cfg = self._config_from_payload(cfg_data, out_dir)
            result = run_pipeline(cfg, verbose=False)
            actual_out = str(cfg.resolved_out())
            if self.supabase.enabled:
                self._sync_result_artifacts(job_id, user_id, Path(actual_out), result)
                self.db.finish_claimed_job(job_id, self.worker_id, "completed", result=result)
            else:
                self.db.finish_job(job_id, "completed", result=result, out_dir=actual_out)
            self._record_activity(user_id, "docking_completed", {"job_id": job_id})
        except Exception as exc:
            message = f"{type(exc).__name__}: {exc}"
            LOG.exception("Docking job %s failed", job_id)
            self.db.append_log(job_id, message + "\n")
            if self.supabase.enabled:
                self.db.finish_claimed_job(job_id, self.worker_id, "failed", error=message)
            else:
                self.db.finish_job(job_id, "failed", error=message, out_dir=str(out_dir))
            self._record_activity(user_id, "docking_failed", {"job_id": job_id, "error": message})
        finally:
            pipeline_logger.removeHandler(handler)
            pipeline_logger.propagate = old_propagate

    def _config_from_payload(self, data: dict[str, Any], out_dir: Path) -> DockingConfig:
        box_center = data.get("box_center")
        if isinstance(box_center, list):
            box_center = tuple(float(x) for x in box_center)
        box_size = data.get("box_size") or [20.0, 20.0, 20.0]
        if isinstance(box_size, list):
            box_size = tuple(float(x) for x in box_size)
        return DockingConfig(
            receptor=str(data.get("receptor") or ""),
            ligand=str(data.get("ligand") or ""),
            out_dir=out_dir,
            exhaustiveness=int(data.get("exhaustiveness", 16)),
            num_modes=int(data.get("num_modes", 9)),
            seed=int(data.get("seed", 42)),
            scoring=str(data.get("scoring", "vina")),
            box_center=box_center,  # type: ignore[arg-type]
            box_size=box_size,  # type: ignore[arg-type]
            box_source=data.get("box_source"),
            ph=float(data.get("ph", 7.4)),
            swissmodel=data.get("swissmodel"),
        )

    def _sync_result_artifacts(self, job_id: str, user_id: str, out_dir: Path, result: dict[str, Any]) -> None:
        if not self.supabase.enabled:
            return
        for name in ("results.json", "report.md", "receptor.pdbqt", "ligand.pdbqt", "poses.pdbqt"):
            path = out_dir / name
            if path.is_file():
                storage_path = f"{user_id}/{job_id}/{name}"
                uploaded, upload_detail = self.supabase.upload_file(storage_path, path)
                if not uploaded:
                    raise RuntimeError(f"Required result upload failed for {name}: {upload_detail}")
                file_row = {
                    "id": str(uuid.uuid4()),
                    "job_id": job_id,
                    "user_id": user_id,
                    "kind": "result",
                    "filename": name,
                    "storage_path": storage_path,
                    "created_at": utc_now(),
                }
                ok_file, detail_file = self.supabase.insert("uploaded_files", file_row)
                if not ok_file:
                    raise RuntimeError(f"Could not persist artifact metadata for {name}: {detail_file}")

    def _record_activity(self, user_id: str, action: str, metadata: dict[str, Any]) -> None:
        if not self.supabase.enabled:
            return
        self.supabase.insert(
            "user_activity",
            {
                "id": str(uuid.uuid4()),
                "user_id": user_id,
                "action": action,
                "metadata": metadata,
                "created_at": utc_now(),
            },
        )
