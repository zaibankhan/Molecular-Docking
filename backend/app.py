from __future__ import annotations

import logging
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from .auth import AuthManager
from .db import Database
from .jobs import JobManager
from .routes.docking import router as docking_router
from .routes.health import router as health_router
from .routes.receptor_integrity import router as receptor_integrity_router
from .routes.seqlab import router as seqlab_router
from .routes.swissmodel import router as swissmodel_router
from .settings import load_settings
from .supabase_client import SupabaseRest
from .supabase_database import SupabaseDatabase


def create_app() -> FastAPI:
    settings = load_settings()
    logging.basicConfig(
        level=getattr(logging, settings.log_level, logging.INFO),
        format="%(asctime)s %(levelname)s %(name)s: %(message)s",
    )

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        settings.validate()
        settings.data_dir.mkdir(parents=True, exist_ok=True)
        settings.runs_dir.mkdir(parents=True, exist_ok=True)
        if settings.environment == "production":
            from pipeline.deps import detect

            environment = detect()
            if not environment.vina_ok:
                raise RuntimeError("AutoDock Vina is unavailable in the production container.")
        supabase = SupabaseRest(settings)
        if settings.job_store == "supabase":
            db = SupabaseDatabase(supabase)
        elif settings.job_store == "sqlite":
            db = Database(settings.data_dir / "jobs.db")
        else:
            raise RuntimeError("JOB_STORE must be either 'supabase' or 'sqlite'.")
        db.init()
        jobs = JobManager(settings, db, supabase)
        auth = AuthManager(settings, supabase)
        app.state.settings = settings
        app.state.db = db
        app.state.supabase = supabase
        app.state.jobs = jobs
        app.state.auth_manager = auth
        try:
            yield
        finally:
            db.close()

    app = FastAPI(title="Molecular Docking Platform API", version="0.1.0", lifespan=lifespan)
    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.allowed_origins or ["http://localhost:3000"],
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )
    app.include_router(health_router)
    app.include_router(receptor_integrity_router)
    app.include_router(docking_router)
    app.include_router(seqlab_router)
    app.include_router(swissmodel_router)
    return app


app = create_app()
