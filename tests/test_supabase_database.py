from __future__ import annotations

from copy import deepcopy
from pathlib import Path
import re

import pytest

from backend.supabase_database import SupabaseDatabase


class MemoryPostgrest:
    def __init__(self):
        self.enabled = True
        self.tables = {
            "profiles": [],
            "docking_jobs": [],
            "docking_results": [],
            "uploaded_files": [],
            "user_activity": [],
        }

    def rpc(self, function, params):
        if function == "claim_docking_job":
            job = next((row for row in self.tables["docking_jobs"]
                        if row["status"] == "queued" and row.get("ready_for_worker", True)), None)
            if job is None:
                return []
            job.update(status="running", worker_id=params["p_worker_id"], lease_until="later",
                       started_at="now", attempts=job.get("attempts", 0) + 1)
            return [deepcopy(job)]
        if function == "heartbeat_docking_job":
            job = next((row for row in self.tables["docking_jobs"]
                        if row["id"] == params["p_job_id"] and row.get("worker_id") == params["p_worker_id"]), None)
            return [{"value": bool(job)}]
        if function == "recover_expired_docking_jobs":
            recovered = 0
            for job in self.tables["docking_jobs"]:
                if (job["status"] == "running"
                        and job.get("lease_until") in (None, "expired")):
                    job.update(status="queued", worker_id=None, lease_until=None)
                    recovered += 1
            return [{"recovered": recovered}]
        if function == "finish_docking_job":
            job = next((row for row in self.tables["docking_jobs"]
                        if row["id"] == params["p_job_id"]
                        and row.get("worker_id") == params["p_worker_id"]
                        and row["status"] == "running"), None)
            if job is None:
                return [{"value": False}]
            result = params.get("p_result")
            if result is not None:
                docking = result.get("docking") or {}
                ligand = result.get("ligand") or {}
                best = docking.get("best_pose") or {}
                self.tables["docking_results"].append({
                    "job_id": job["id"], "user_id": job["user_id"], "result_json": result,
                    "affinity": best.get("affinity_kcal_mol"), "poses": docking.get("poses") or [],
                    "interactions": result.get("interactions") or [], "admet": ligand.get("admet") or {},
                })
                job["result_summary"] = SupabaseDatabase._result_summary(result)
            job.update(status=params["p_status"], error=params.get("p_error"),
                       worker_id=None, lease_until=None, finished_at="now")
            return [{"value": True}]
        raise AssertionError(function)

    def table_request(
        self, method, table, *, filters=None, query=None, row=None, prefer="return=representation"
    ):
        filters = filters or {}
        query = query or {}
        records = self.tables[table]
        matches = [
            item for item in records
            if all(item.get(key) == value.split(".", 1)[1] for key, value in filters.items())
        ]
        if method == "GET":
            if query.get("order"):
                key, direction = query["order"].split(".")
                matches.sort(key=lambda item: item.get(key, ""), reverse=direction == "desc")
            limit = int(query.get("limit", "1000"))
            return deepcopy(matches[:limit])
        if method == "POST":
            conflict = query.get("on_conflict")
            existing = next(
                (item for item in records if conflict and item.get(conflict) == row.get(conflict)),
                None,
            )
            if existing:
                if "merge-duplicates" in prefer:
                    existing.update(deepcopy(row))
                return [deepcopy(existing)] if "return=representation" in prefer else []
            records.append(deepcopy(row))
            return [deepcopy(row)] if "return=representation" in prefer else []
        if method == "PATCH":
            for item in matches:
                item.update(deepcopy(row))
            return deepcopy(matches) if "return=representation" in prefer else []
        raise AssertionError(f"Unsupported method {method}")


@pytest.fixture
def store():
    client = MemoryPostgrest()
    return client, SupabaseDatabase(client)


def test_create_job_is_persisted_and_owner_scoped(store):
    client, db = store
    created = db.create_job("job-1", "user-1", {"smiles": "CCO"}, {"seed": 7})

    assert created["status"] == "queued"
    assert db.get_job("job-1", "user-1")["payload"] == {"smiles": "CCO"}
    assert db.get_job("job-1", "user-2") is None

    after_restart = SupabaseDatabase(client)
    assert after_restart.get_job("job-1", "user-1")["config"] == {"seed": 7}


def test_claim_and_status_updates_persist_results(store):
    client, db = store
    db.create_job("job-2", "user-1", {}, {})
    claimed = db.claim_next_queued()
    assert claimed["status"] == "running"
    assert claimed["started_at"]

    result = {
        "docking": {
            "best_pose": {"affinity_kcal_mol": -7.2},
            "num_modes": 1,
            "poses": [{"index": 1}],
        },
        "ligand": {"canonical_smiles": "CCO", "admet": {"pass": True}},
    }
    db.finish_claimed_job("job-2", claimed["worker_id"], "completed", result=result)

    stored = SupabaseDatabase(client).get_job("job-2", "user-1")
    assert stored["status"] == "completed"
    assert stored["finished_at"]
    assert stored["result"] == result
    assert client.tables["docking_jobs"][0]["result_summary"]["best_affinity"] == -7.2
    assert client.tables["docking_results"][0]["user_id"] == "user-1"


def test_worker_cannot_claim_until_input_metadata_is_persisted(store):
    client, db = store
    db.create_job("job-staging", "user-1", {}, {}, ready_for_worker=False)

    assert db.claim_next_queued("worker-1") is None
    db.add_job_file("file-1", "job-staging", "user-1", "receptor", "rec.pdb",
                    "user-1/job-staging/rec.pdb", 12)
    db.set_job_ready("job-staging")
    assert db.claim_next_queued("worker-1")["id"] == "job-staging"


def test_failure_status_and_database_errors_are_not_silenced(store):
    client, db = store
    db.create_job("job-3", "user-1", {}, {})
    claimed = db.claim_next_queued("worker-a")
    db.finish_claimed_job("job-3", claimed["worker_id"], "failed", error="worker failed")
    assert db.get_job("job-3", "user-1")["error"] == "worker failed"

    client.table_request = lambda *args, **kwargs: (_ for _ in ()).throw(
        RuntimeError("database unavailable")
    )
    with pytest.raises(RuntimeError, match="database unavailable"):
        db.create_job("job-4", "user-1", {}, {})


def test_claim_is_worker_owned_and_heartbeat_and_expiry_recovery(store):
    client, db = store
    db.create_job("leased", "user-1", {}, {})
    claimed = db.claim_next_queued("worker-a")
    assert claimed["worker_id"] == "worker-a"
    assert db.heartbeat("leased", "worker-a")
    assert not db.heartbeat("leased", "worker-b")

    row = client.tables["docking_jobs"][0]
    row["lease_until"] = "expired"
    assert db.recover_stale_running() == 1
    assert row["status"] == "queued"
    retried = db.claim_next_queued("worker-b")
    assert retried["worker_id"] == "worker-b"
    assert retried["attempts"] == 2


def test_recovery_requeues_legacy_running_job_with_null_lease(store):
    client, db = store
    db.create_job("legacy-running", "user-1", {}, {})
    row = client.tables["docking_jobs"][0]
    row.update(status="running", worker_id=None, lease_until=None)

    assert db.recover_stale_running() == 1
    assert row["status"] == "queued"
    assert row["worker_id"] is None
    assert row["lease_until"] is None
    assert db.claim_next_queued("recovered-worker")["worker_id"] == "recovered-worker"


def test_worker_rpc_permissions_are_service_role_only():
    sql = (Path(__file__).parents[1]
           / "supabase/migrations/202612180002_durable_worker_leases.sql").read_text()
    functions = {
        "claim_docking_job": "text, integer",
        "heartbeat_docking_job": "uuid, text, integer",
        "recover_expired_docking_jobs": "text",
        "finish_docking_job": "uuid, text, text, text, jsonb",
    }
    for function, signature in functions.items():
        assert re.search(
            rf"revoke all on function public\.{function}\({signature}\)"
            r" from public, anon, authenticated;",
            sql,
            re.IGNORECASE,
        )
        assert re.search(
            rf"grant execute on function public\.{function}\({signature}\)"
            r" to service_role;",
            sql,
            re.IGNORECASE,
        )
    claim = re.search(
        r"create or replace function public\.claim_docking_job\b(.*?)\$\$;",
        sql,
        re.IGNORECASE | re.DOTALL,
    )
    assert claim
    assert "for update skip locked" in claim.group(1).lower()
    recovery = re.search(
        r"create or replace function public\.recover_expired_docking_jobs\b(.*?)\$\$;",
        sql,
        re.IGNORECASE | re.DOTALL,
    )
    assert recovery
    assert "lease_until is null or lease_until <= now()" in recovery.group(1).lower()


def test_claimed_job_cannot_be_finished_by_another_worker(store):
    client, db = store
    db.create_job("owned-lease", "user-1", {}, {})
    db.claim_next_queued("worker-a")
    with pytest.raises(RuntimeError, match="lease was lost"):
        db.finish_claimed_job("owned-lease", "worker-b", "completed")


def test_persisted_file_reference_is_storage_key_not_local_path(store):
    client, db = store
    db.create_job("file-job", "user-1", {}, {})
    db.add_job_file("file-1", "file-job", "user-1", "receptor", "input.pdb",
                    "user-1/file-job/input.pdb", 42)
    row = client.tables["uploaded_files"][0]
    assert row["storage_path"] == "user-1/file-job/input.pdb"
    assert "local_path" not in row
