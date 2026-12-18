from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path


def _as_bool(value: str | None, default: bool = False) -> bool:
    if value is None:
        return default
    return value.strip().lower() in {"1", "true", "yes", "on"}


def _split_csv(value: str | None) -> list[str]:
    if not value:
        return []
    return [item.strip() for item in value.split(",") if item.strip()]


@dataclass
class Settings:
    project_root: Path
    environment: str
    runs_dir: Path
    data_dir: Path
    supabase_url: str
    supabase_service_role_key: str
    supabase_storage_bucket: str
    job_store: str
    allowed_origins: list[str]
    require_auth: bool
    auth_optional: bool
    max_upload_bytes: int
    worker_poll_seconds: float
    log_level: str

    def validate(self) -> None:
        if self.environment != "production":
            return
        if not self.supabase_configured or self.job_store != "supabase":
            raise RuntimeError(
                "Production requires the dedicated MOLDOCK Supabase project and JOB_STORE=supabase."
            )
        if not self.supabase_url.startswith("https://"):
            raise RuntimeError("Production SUPABASE_URL must be an HTTPS URL for MOLDOCK.")
        if not self.require_auth or self.auth_optional:
            raise RuntimeError("Production requires REQUIRE_AUTH=true and AUTH_OPTIONAL=false.")
        if not self.allowed_origins or any(
            not origin.startswith("https://") or "*" in origin
            for origin in self.allowed_origins
        ):
            raise RuntimeError("Production ALLOWED_ORIGINS must contain exact HTTPS origins only.")
        if not self.supabase_storage_bucket:
            raise RuntimeError("SUPABASE_STORAGE_BUCKET must name a private production bucket.")

    @property
    def supabase_configured(self) -> bool:
        return bool(self.supabase_url and self.supabase_service_role_key)


def load_settings() -> Settings:
    project_root = Path(__file__).resolve().parents[1]
    runs_dir = Path(os.getenv("PIPELINE_RUNS_DIR", str(project_root / "runs")))
    data_dir = Path(os.getenv("BACKEND_DATA_DIR", str(project_root / "backend_data")))
    return Settings(
        project_root=project_root,
        environment=os.getenv("APP_ENV", "development").strip().lower(),
        runs_dir=runs_dir,
        data_dir=data_dir,
        supabase_url=os.getenv("SUPABASE_URL", "").rstrip("/"),
        supabase_service_role_key=os.getenv("SUPABASE_SERVICE_ROLE_KEY", ""),
        supabase_storage_bucket=os.getenv("SUPABASE_STORAGE_BUCKET", "docking-files"),
        job_store=os.getenv(
            "JOB_STORE",
            "supabase" if os.getenv("SUPABASE_URL") and os.getenv("SUPABASE_SERVICE_ROLE_KEY")
            else "sqlite",
        ).strip().lower(),
        allowed_origins=_split_csv(
            os.getenv("ALLOWED_ORIGINS", "http://localhost:3000,http://127.0.0.1:3000")
        ),
        require_auth=_as_bool(os.getenv("REQUIRE_AUTH"), default=True),
        auth_optional=_as_bool(os.getenv("AUTH_OPTIONAL"), default=False),
        max_upload_bytes=int(os.getenv("MAX_UPLOAD_BYTES", str(100 * 1024 * 1024))),
        worker_poll_seconds=float(os.getenv("WORKER_POLL_SECONDS", "1.0")),
        log_level=os.getenv("LOG_LEVEL", "INFO").upper(),
    )
