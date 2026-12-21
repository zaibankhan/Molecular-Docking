from __future__ import annotations

import argparse
import logging
import signal
import threading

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
    stop_event = threading.Event()

    def request_shutdown(signum, _frame):
        logging.getLogger(__name__).info("Received signal %s; stopping after the active job.", signum)
        stop_event.set()

    signal.signal(signal.SIGTERM, request_shutdown)
    signal.signal(signal.SIGINT, request_shutdown)
    try:
        JobManager(settings, db, client).run_worker(once=args.once, stop_event=stop_event)
    finally:
        db.close()


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO)
    main()
