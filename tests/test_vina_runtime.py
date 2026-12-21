from __future__ import annotations

import os
import subprocess

import pytest

from pipeline.deps import detect


def test_configured_vina_executable_reports_version(monkeypatch):
    environment = detect()
    if not environment.vina_ok:
        pytest.skip("AutoDock Vina is not installed in this environment")

    result = subprocess.run(
        [environment.vina_path, "--version"],
        capture_output=True,
        check=True,
        text=True,
        timeout=10,
    )
    output = result.stdout + result.stderr
    assert "AutoDock Vina" in output
    if os.environ.get("VINA_PATH") == "/usr/local/bin/vina":
        assert "v1.2.7" in output
