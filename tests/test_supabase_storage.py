from backend.supabase_client import SupabaseRest


class Config:
    supabase_url = "https://moldock.example"
    supabase_service_role_key = "test-only"
    supabase_storage_bucket = "docking-files"
    supabase_configured = True


def test_storage_upload_failure_is_returned(monkeypatch):
    client = SupabaseRest(Config())
    calls = []

    def request(method, url, **kwargs):
        calls.append((method, url))
        return 500, "storage unavailable"

    monkeypatch.setattr(client, "_request", request)
    ok, detail = client.upload_bytes("user/job/input.pdb", b"ATOM", "chemical/x-pdb")
    assert not ok
    assert "storage unavailable" in detail
    assert len(calls) == 2
    assert "docking-files/user/job/input.pdb" in calls[0][1]


def test_storage_download_preserves_binary_bytes(monkeypatch):
    client = SupabaseRest(Config())
    expected = b"\x00\xff\x80ATOM"
    monkeypatch.setattr(client, "_request_bytes", lambda url: (200, expected))
    assert client.download_file("owner/job/poses.pdbqt") == expected
