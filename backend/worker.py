from __future__ import annotations

import argparse
import logging

from .jobs import JobManager
from .settings import load_settings
from .supabase_client import SupabaseRest
from .supabase_database import SupabaseDatabase


def main() -> None:
    parser = argparse.ArgumentParser(description="Run the MOLDOCK durable docking worker.")
    parser.add_argument(
        "--once",
        action="store_true",
        help="Recover leases, process at most one queued job, and exit.",
    )
    args = parser.parse_args()
    settings = load_settings()
    settings.validate()
    if settings.job_store != "supabase":
        raise RuntimeError("Set JOB_STORE=supabase to run the durable cloud worker.")
    from pipeline.deps import detect

    environment = detect()
    if not environment.vina_ok:
        raise RuntimeError("AutoDock Vina is unavailable in the production worker image.")
    client = SupabaseRest(settings)
    db = SupabaseDatabase(client)
    db.init()
    try:
        JobManager(settings, db, client).run_worker(once=args.once)
    finally:
        db.close()


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO)
    main()
