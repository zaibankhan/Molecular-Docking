from backend import serve


def test_server_uses_cloud_run_port(monkeypatch):
    invoked = {}
    monkeypatch.setenv("PORT", "9123")
    monkeypatch.setattr(serve.uvicorn, "run", lambda app, **kwargs: invoked.update(app=app, **kwargs))

    serve.main()

    assert invoked["app"] == "backend.app:app"
    assert invoked["host"] == "0.0.0.0"
    assert invoked["port"] == 9123


def test_server_defaults_to_container_port(monkeypatch):
    invoked = {}
    monkeypatch.delenv("PORT", raising=False)
    monkeypatch.setattr(serve.uvicorn, "run", lambda app, **kwargs: invoked.update(app=app, **kwargs))

    serve.main()

    assert invoked["port"] == 8080
