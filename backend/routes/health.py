from __future__ import annotations

from fastapi import APIRouter, HTTPException, Request

from pipeline.deps import detect

router = APIRouter()


@router.get("/api/health")
def health(request: Request) -> dict:
    settings = request.app.state.settings
    environment = detect()
    checks = {
        "vina": environment.vina_ok,
        "supabase": settings.supabase_configured,
        "postgres_job_store": settings.job_store == "supabase",
    }
    ready = all(checks.values()) if settings.environment == "production" else True
    if not ready:
        raise HTTPException(status_code=503, detail={"status": "not_ready", "checks": checks})
    return {
        "status": "ok" if ready else "development",
        "service": "molecular-docking-backend",
        "vina_available": environment.vina_ok,
        "vina_version": environment.vina_version,
        "supabase_configured": settings.supabase_configured,
        "auth_required": settings.require_auth,
        "worker_mode": "external-database-lease-worker",
        "checks": checks,
    }
