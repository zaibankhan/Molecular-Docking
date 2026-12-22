from __future__ import annotations

import uuid

from fastapi.testclient import TestClient
import pytest

from backend.app import create_app
from backend.auth import AuthManager, AuthUser
from backend.settings import load_settings


def _backend_environment(monkeypatch, tmp_path):
    monkeypatch.setenv("REQUIRE_AUTH", "true")
    monkeypatch.setenv("AUTH_OPTIONAL", "false")
    monkeypatch.delenv("SUPABASE_URL", raising=False)
    monkeypatch.delenv("SUPABASE_SERVICE_ROLE_KEY", raising=False)
    monkeypatch.setenv("BACKEND_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setenv("PIPELINE_RUNS_DIR", str(tmp_path / "runs"))
    monkeypatch.setenv("WORKER_POLL_SECONDS", "0.05")


def test_api_requires_auth_when_supabase_is_not_configured(monkeypatch, tmp_path):
    _backend_environment(monkeypatch, tmp_path)
    with TestClient(create_app()) as client:
        response = client.get("/api/docking/history")
    assert response.status_code == 503
    assert "Supabase is not configured" in response.json()["detail"]


def test_production_settings_require_supabase_auth_and_exact_https_cors(monkeypatch):
    monkeypatch.setenv("APP_ENV", "production")
    monkeypatch.setenv("SUPABASE_URL", "https://moldock-example.supabase.co")
    monkeypatch.setenv("SUPABASE_SERVICE_ROLE_KEY", "test-only-secret")
    monkeypatch.setenv("JOB_STORE", "supabase")
    monkeypatch.setenv("REQUIRE_AUTH", "true")
    monkeypatch.setenv("AUTH_OPTIONAL", "false")
    monkeypatch.setenv("ALLOWED_ORIGINS", "https://molecular-docking.vercel.app")
    load_settings().validate()

    monkeypatch.setenv("ALLOWED_ORIGINS", "*")
    with pytest.raises(RuntimeError, match="exact HTTPS origins"):
        load_settings().validate()


def _mock_authenticated_user(monkeypatch):
    async def authenticated_user(self, authorization=None):
        return AuthUser(id="user-test", email="test@example.invalid")

    monkeypatch.setattr(AuthManager, "current_user", authenticated_user)


def test_history_response_contract(monkeypatch, tmp_path):
    _backend_environment(monkeypatch, tmp_path)
    _mock_authenticated_user(monkeypatch)
    with TestClient(create_app()) as client:
        app = client.app
        job_id = str(uuid.uuid4())
        app.state.db.create_job(
            job_id,
            "user-test",
            {"receptor": "upload.pdb"},
            {"out_dir": "private/server/path"},
        )
        app.state.db.finish_job(
            job_id,
            "completed",
            result={"scientific_result": "from-test-fixture"},
            out_dir="private/server/path",
        )

        history = client.get("/api/docking/history")
        assert history.status_code == 200
        job = history.json()["jobs"][0]
        assert job["id"] == job_id
        assert job["status"] == "completed"
        assert job["has_results"] is True
        assert "out_dir" not in job


def test_msa_response_contract(monkeypatch, tmp_path):
    pytest.importorskip("Bio.Align", exc_type=ImportError)
    _backend_environment(monkeypatch, tmp_path)
    _mock_authenticated_user(monkeypatch)
    with TestClient(create_app()) as client:
        msa = client.post(
            "/api/msa",
            data={"sequences": ">alpha\nACDEFG\n>beta\nACDEFA", "max_sequences": "50"},
        )
        assert msa.status_code == 200
        result = msa.json()
        assert result["mode"] == "local"
        assert result["count"] == 2
        assert result["alignment"]["columns"] > 0
        assert len(result["alignment"]["sequences"]) == 2


def test_health_does_not_expose_local_database_path(monkeypatch, tmp_path):
    _backend_environment(monkeypatch, tmp_path)
    with TestClient(create_app()) as client:
        response = client.get("/api/health")
    assert response.status_code == 200
    body = response.json()
    assert body["status"] == "ok"
    assert "jobs_db" not in body
    assert body["worker_mode"] == "external-database-lease-worker"
    assert "worker_running" not in body


def test_authenticated_artifact_download_uses_storage_object(monkeypatch, tmp_path):
    _backend_environment(monkeypatch, tmp_path)
    _mock_authenticated_user(monkeypatch)
    with TestClient(create_app()) as client:
        app = client.app
        job_id = str(uuid.uuid4())
        app.state.db.create_job(job_id, "user-test", {}, {})
        app.state.db.finish_job(job_id, "completed", result={"ok": True})
        app.state.db.list_job_files = lambda jid, uid: (
            [{"filename": "report.md", "storage_path": f"{uid}/{jid}/report.md"}]
            if uid == "user-test" else []
        )

        class Storage:
            def download_file(self, key):
                assert key == f"user-test/{job_id}/report.md"
                return b"durable report"

        app.state.supabase = Storage()
        response = client.get(f"/api/docking/jobs/{job_id}/files/report.md")
        assert response.status_code == 200
        assert response.content == b"durable report"

        other_job = str(uuid.uuid4())
        app.state.db.create_job(other_job, "user-other", {}, {})
        forbidden = client.get(f"/api/docking/jobs/{other_job}/files/report.md")
        assert forbidden.status_code == 404


def test_docking_uploads_are_stored_and_jobs_keep_object_keys(monkeypatch, tmp_path):
    _backend_environment(monkeypatch, tmp_path)
    _mock_authenticated_user(monkeypatch)
    uploaded = []
    metadata = []

    class Storage:
        enabled = True

        def upload_file(self, key, path):
            uploaded.append((key, path.read_bytes()))
            return True, key

        def insert(self, table, row):
            return True, ""

    with TestClient(create_app()) as client:
        app = client.app
        storage = Storage()
        app.state.supabase = storage
        app.state.jobs.supabase = storage
        app.state.db.add_job_file = lambda *args: metadata.append(args)
        response = client.post(
            "/api/docking/submit",
            data={"box_center": "1,2,3"},
            files={
                "receptor_file": ("receptor.pdb", b"ATOM receptor"),
                "ligand_file": ("ligand.sdf", b"ligand"),
            },
        )
        assert response.status_code == 200
        job_id = response.json()["job"]["id"]
        job = app.state.db.get_job(job_id, "user-test")

        assert len(uploaded) == 2
        assert all(key.startswith(f"user-test/{job_id}/") for key, _ in uploaded)
        assert len(metadata) == 2
        assert all(args[1] == job_id and args[5].startswith(f"user-test/{job_id}/")
                   for args in metadata)
        assert job["config"]["receptor"].startswith("storage://user-test/")
        assert job["config"]["ligand"].startswith("storage://user-test/")
        assert "local_path" not in str(job["config"])


def test_docking_upload_failure_prevents_job_creation(monkeypatch, tmp_path):
    _backend_environment(monkeypatch, tmp_path)
    _mock_authenticated_user(monkeypatch)

    class Storage:
        enabled = True

        def upload_file(self, key, path):
            return False, "storage unavailable"

    with TestClient(create_app()) as client:
        app = client.app
        storage = Storage()
        app.state.supabase = storage
        app.state.jobs.supabase = storage
        response = client.post(
            "/api/docking/submit",
            data={"box_center": "1,2,3"},
            files={
                "receptor_file": ("receptor.pdb", b"ATOM receptor"),
                "ligand_file": ("ligand.sdf", b"ligand"),
            },
        )
        assert response.status_code == 502
        assert "durably store receptor input" in response.json()["detail"]
        assert app.state.db.list_jobs("user-test") == []


def test_backend_blast_does_not_fall_back_to_demo(monkeypatch, tmp_path):
    _backend_environment(monkeypatch, tmp_path)
    _mock_authenticated_user(monkeypatch)
    from pipeline import blast_local
    monkeypatch.setattr(blast_local, "tool_path", lambda program: None)

    with TestClient(create_app()) as client:
        response = client.post(
            "/api/blast",
            data={"query": ">q\nMVLSPADKTNVKAAW", "db_type": "protein"},
        )

    assert response.status_code == 503
    assert "Real NCBI BLAST+" in response.json()["detail"]


def test_swissmodel_repository_search_returns_existing_structures(monkeypatch, tmp_path):
    _backend_environment(monkeypatch, tmp_path)
    _mock_authenticated_user(monkeypatch)

    class UpstreamResponse:
        status_code = 200

        def raise_for_status(self):
            return None

        def json(self):
            return {
                "result": {
                    "structures": [
                        {
                            "id": "model-1",
                            "provider": "swissmodel",
                            "template": "1abc.1.A",
                            "from": 12,
                            "to": 220,
                            "seqid": 0.84,
                            "qmean": 0.72,
                            "coordinates": "https://swissmodel.expasy.org/repository/uniprot/P07900.pdb?template=1abc.1.A",
                        }
                    ]
                }
            }

    class FakeAsyncClient:
        def __init__(self, *args, **kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return None

        async def get(self, *args, **kwargs):
            return UpstreamResponse()

    monkeypatch.setattr("backend.routes.swissmodel.httpx.AsyncClient", FakeAsyncClient)
    with TestClient(create_app()) as client:
        response = client.get("/api/swissmodel/repository/P07900")

    assert response.status_code == 200
    payload = response.json()
    assert payload["accession"] == "P07900"
    assert payload["count"] == 1
    assert payload["structures"][0]["template"] == "1abc.1.A"
    assert payload["structures"][0]["coordinates_url"].startswith("https://swissmodel.expasy.org/")


def test_swissmodel_repository_rejects_invalid_accession(monkeypatch, tmp_path):
    _backend_environment(monkeypatch, tmp_path)
    _mock_authenticated_user(monkeypatch)
    with TestClient(create_app()) as client:
        response = client.get("/api/swissmodel/repository/not-an-accession")
    assert response.status_code == 422


def test_swissmodel_download_rejects_external_url(monkeypatch, tmp_path):
    _backend_environment(monkeypatch, tmp_path)
    _mock_authenticated_user(monkeypatch)
    with TestClient(create_app()) as client:
        response = client.get(
            "/api/swissmodel/download",
            params={"url": "https://example.com/receptor.pdb"},
        )
    assert response.status_code == 400


def test_chain_integrity_accepts_p_accession_from_pdb_dbref(monkeypatch):
    from backend.routes.receptor_integrity import _analyze_pdb

    pdb = "\n".join([
        "DBREF  1ABC A    1    2  UNP    P07900   PROT_HUMAN       1      2",
        "ATOM      1  CA  ALA A   1       0.000   0.000   0.000  1.00 20.00           C",
        "ATOM      2  CA  GLY A   3      10.000   0.000   0.000  1.00 20.00           C",
    ])
    result = _analyze_pdb(pdb)
    assert result["chain_break_detected"] is True
    assert result["uniprot_id"] == "P07900"


def test_chain_integrity_does_not_return_uniprot_without_chain_break():
    from backend.routes.receptor_integrity import _analyze_pdb

    pdb = "\n".join([
        "DBREF  1ABC A    1    2  UNP    P07900   PROT_HUMAN       1      2",
        "ATOM      1  CA  ALA A   1       0.000   0.000   0.000  1.00 20.00           C",
        "ATOM      2  CA  GLY A   2       3.800   0.000   0.000  1.00 20.00           C",
    ])
    result = _analyze_pdb(pdb)
    assert result["chain_break_detected"] is False
    assert result["uniprot_id"] is None
    assert result["uniprot_mapping_status"] == "not_applicable_no_chain_break"


def test_chain_integrity_parses_uniprot_from_dbref2_record():
    from backend.routes.receptor_integrity import _analyze_pdb

    pdb = "\n".join([
        "DBREF1 1ABC A    1    2  UNP  PROT_HUMAN",
        "DBREF2 1ABC A P07900 1 2",
        "ATOM      1  CA  ALA A   1       0.000   0.000   0.000  1.00 20.00           C",
        "ATOM      2  CA  GLY A   3      10.000   0.000   0.000  1.00 20.00           C",
    ])
    result = _analyze_pdb(pdb)
    assert result["chain_break_detected"] is True
    assert result["uniprot_id"] == "P07900"



def test_chain_integrity_resolves_uniprot_from_rcsb_when_dbref_is_missing(monkeypatch):
    from backend.routes.receptor_integrity import _resolve_uniprot_from_rcsb

    class FakeResponse:
        def __init__(self, payload, status_code=200):
            self._payload = payload
            self.status_code = status_code

        def raise_for_status(self):
            if self.status_code >= 400:
                raise RuntimeError("unexpected HTTP error")

        def json(self):
            return self._payload

    class FakeAsyncClient:
        def __init__(self, *args, **kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return None

        async def get(self, url):
            if url.endswith("/core/entry/1ABC"):
                return FakeResponse({"rcsb_entry_info": {"polymer_entity_count": 1}})
            if url.endswith("/core/polymer_entity/1ABC/1"):
                return FakeResponse({
                    "rcsb_polymer_entity_container_identifiers": {
                        "auth_asym_ids": ["A", "B"],
                        "uniprot_ids": ["P07900"],
                    }
                })
            raise AssertionError(f"Unexpected RCSB URL: {url}")

    monkeypatch.setattr(
        "backend.routes.receptor_integrity.httpx.AsyncClient", FakeAsyncClient
    )
    pdb = "HEADER    TEST PROTEIN".ljust(62) + "1ABC" + "\\n"
    import asyncio
    assert asyncio.run(_resolve_uniprot_from_rcsb(pdb, {"A"})) == "P07900"

def test_swissmodel_download_blocks_pdb_with_chain_break(monkeypatch, tmp_path):
    _backend_environment(monkeypatch, tmp_path)
    _mock_authenticated_user(monkeypatch)
    pdb = "\\n".join([
        "ATOM      1  CA  ALA A   1       0.000   0.000   0.000  1.00 20.00           C",
        "ATOM      2  CA  GLY A   3      10.000   0.000   0.000  1.00 20.00           C",
    ]).encode()

    class UpstreamResponse:
        status_code = 200
        url = "https://swissmodel.expasy.org/repository/uniprot/P07900.pdb?template=1abc.1.A"
        content = pdb
        def raise_for_status(self):
            return None

    class FakeAsyncClient:
        def __init__(self, *args, **kwargs): pass
        async def __aenter__(self): return self
        async def __aexit__(self, *args): return None
        async def get(self, *args, **kwargs): return UpstreamResponse()

    monkeypatch.setattr("backend.routes.swissmodel.httpx.AsyncClient", FakeAsyncClient)
    with TestClient(create_app()) as client:
        response = client.get(
            "/api/swissmodel/download",
            params={"url": "https://swissmodel.expasy.org/repository/uniprot/P07900.pdb?template=1abc.1.A"},
        )
    assert response.status_code == 422
    assert "PDB download blocked" in response.json()["detail"]
    assert "chain A" in response.json()["detail"]


def test_swissmodel_download_allows_intact_pdb(monkeypatch, tmp_path):
    _backend_environment(monkeypatch, tmp_path)
    _mock_authenticated_user(monkeypatch)
    pdb = "\\n".join([
        "ATOM      1  CA  ALA A   1       0.000   0.000   0.000  1.00 20.00           C",
        "ATOM      2  CA  GLY A   2       3.800   0.000   0.000  1.00 20.00           C",
    ]).encode()

    class UpstreamResponse:
        status_code = 200
        url = "https://swissmodel.expasy.org/repository/uniprot/P07900.pdb?template=1abc.1.A"
        content = pdb
        def raise_for_status(self):
            return None

    class FakeAsyncClient:
        def __init__(self, *args, **kwargs): pass
        async def __aenter__(self): return self
        async def __aexit__(self, *args): return None
        async def get(self, *args, **kwargs): return UpstreamResponse()

    monkeypatch.setattr("backend.routes.swissmodel.httpx.AsyncClient", FakeAsyncClient)
    with TestClient(create_app()) as client:
        response = client.get(
            "/api/swissmodel/download",
            params={"url": "https://swissmodel.expasy.org/repository/uniprot/P07900.pdb?template=1abc.1.A"},
        )
    assert response.status_code == 200
    assert response.content == pdb
