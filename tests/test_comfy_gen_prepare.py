"""Workflow prepare routes on the ComfyGen block.

`POST /prepare-workflow` runs `comfy-gen prepare` (ComfyGenModal) in the
background: the Modal worker installs the workflow's custom nodes and models
on the volume and converts UI-format workflows to API format. The block polls
`GET /prepare-status/{id}` and can stop it with `POST /prepare-cancel/{id}`.

The comfy-gen subprocess is faked at the Popen/run boundary.
"""
from __future__ import annotations

import importlib.util
import json
import sys
import threading
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / "tests"))

from fakes import comfy_gen as fakes  # noqa: E402

from backend import settings_store  # noqa: E402

_spec = importlib.util.spec_from_file_location(
    "comfy_gen_block_prepare",
    ROOT / "custom_blocks" / "comfy_gen" / "backend.block.py",
)
mod = importlib.util.module_from_spec(_spec)
sys.modules[_spec.name] = mod
_spec.loader.exec_module(mod)

UI_WORKFLOW = {"nodes": [{"id": 1, "type": "KSampler"}], "links": [], "version": 0.4}
API_WORKFLOW = {"1": {"class_type": "KSampler", "inputs": {"seed": 1}}}

PREPARED = {
    "ok": True,
    "command": "prepare",
    "status": "completed",
    "job_id": "fc-77",
    "source_format": "ui",
    "converted": True,
    "workflow": API_WORKFLOW,
    "installed_nodes": ["ComfyUI-Custom"],
    "missing_node_types": [],
    "downloaded_models": ["style.safetensors"],
    "missing_models": [{"filename": "gone.safetensors", "class_type": "VAELoader"}],
}


class InlineThread:
    def __init__(self, target=None, args=(), kwargs=None, daemon=None, **_kw):
        self._target, self._args, self._kwargs = target, args, kwargs or {}

    def start(self):
        if self._target:
            self._target(*self._args, **self._kwargs)


@pytest.fixture
def client(monkeypatch, tmp_path):
    monkeypatch.setattr(settings_store, "DB_PATH", tmp_path / "settings.db")
    settings_store.init_db()
    settings_store.set_endpoint("comfygen", endpoint_id="comfy-gen", volume_id="comfy-gen-comfyui")
    sidecar = tmp_path / "venv" / "bin" / "comfy-gen"
    sidecar.parent.mkdir(parents=True)
    sidecar.write_text("#!/bin/sh\nexit 0\n", encoding="utf-8")
    sidecar.chmod(0o755)
    monkeypatch.setenv("BLOCKFLOW_COMFY_GEN_VENV", str(sidecar.parent.parent))
    monkeypatch.setattr(mod, "_prepare_jobs", {})
    monkeypatch.setattr(mod, "_prepare_lock", threading.Lock())
    monkeypatch.setattr(mod.threading, "Thread", InlineThread)
    app = FastAPI()
    app.include_router(mod.router)
    return TestClient(app)


def _fake_popen(captured: dict, *, stdout: str = "", stderr: str = "", returncode: int = 0):
    def popen(args, stdout=None, stderr=None, text=None, env=None, **_kw):
        captured["args"] = list(args)
        captured["workflow_file"] = Path(args[2])
        captured["workflow"] = json.loads(Path(args[2]).read_text(encoding="utf-8"))
        captured["app_name"] = json.loads(
            (Path(env["HOME"]) / ".comfy-gen" / "config.json").read_text(encoding="utf-8")
        ).get("modal_app_name")
        stdout.write(popen.stdout_text)
        return fakes.make_proc(stderr=popen.stderr_text, returncode=returncode)

    popen.stdout_text = stdout
    popen.stderr_text = stderr
    return popen


def _start(client, workflow, **extra) -> dict:
    r = client.post("/prepare-workflow", json={"workflow": workflow, **extra})
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["ok"] is True
    return client.get(f"/prepare-status/{body['prepare_id']}").json()


def test_prepare_runs_comfy_gen_prepare_and_returns_the_api_workflow(client, monkeypatch):
    captured: dict = {}
    monkeypatch.setattr(mod.subprocess, "Popen", _fake_popen(
        captured,
        stdout="status line before json\n" + json.dumps(PREPARED),
        stderr=(
            "Preparing UI workflow on Modal (installs nodes and models)...\n"
            "Job submitted: fc-77\n"
            "[42s] node_check: Installing 1 missing custom node type(s) (10%)\n"
        ),
    ))

    status = _start(client, UI_WORKFLOW)

    assert captured["args"][1:] == ["prepare", str(captured["workflow_file"]), "--timeout", "3600"]
    assert captured["workflow"] == UI_WORKFLOW
    assert captured["app_name"] == "comfy-gen"
    assert not captured["workflow_file"].exists()
    assert status["state"] == "done"
    assert status["source_format"] == "ui"
    assert status["remote_job_id"] == "fc-77"
    assert status["error"] is None
    assert status["result"] == {
        "workflow": API_WORKFLOW,
        "source_format": "ui",
        "converted": True,
        "installed_nodes": ["ComfyUI-Custom"],
        "missing_node_types": [],
        "downloaded_models": ["style.safetensors"],
        "missing_models": [{"filename": "gone.safetensors", "class_type": "VAELoader"}],
    }
    assert "_proc" not in status


def test_prepare_passes_an_explicit_app_name(client, monkeypatch):
    captured: dict = {}
    monkeypatch.setattr(mod.subprocess, "Popen", _fake_popen(captured, stdout=json.dumps(PREPARED)))

    _start(client, API_WORKFLOW, endpoint_id="other-app")

    assert captured["args"][-2:] == ["--endpoint-id", "other-app"]
    assert captured["app_name"] == "other-app"


def test_prepare_surfaces_a_structured_cli_error(client, monkeypatch):
    error = "Could not find Modal app 'comfy-gen' function 'prepare_job'. Redeploy the app with: comfy-gen init"
    monkeypatch.setattr(mod.subprocess, "Popen", _fake_popen(
        {}, stdout=json.dumps({"status": "error", "error": error}), returncode=1,
    ))

    status = _start(client, UI_WORKFLOW)

    assert status["state"] == "error"
    assert status["error"] == error
    assert status["result"] is None


def test_prepare_surfaces_a_failed_worker_job(client, monkeypatch):
    monkeypatch.setattr(mod.subprocess, "Popen", _fake_popen(
        {}, stdout=json.dumps({"ok": False, "status": "failed", "error": "RuntimeError: git clone failed"}),
        returncode=1,
    ))

    status = _start(client, API_WORKFLOW)

    assert status["state"] == "error"
    assert status["error"] == "RuntimeError: git clone failed"


def test_prepare_explains_when_comfy_gen_has_no_prepare_command(client, monkeypatch):
    monkeypatch.setattr(mod.subprocess, "Popen", _fake_popen(
        {},
        stderr="usage: comfy-gen ...\ncomfy-gen: error: argument command: invalid choice: 'prepare'\n",
        returncode=2,
    ))

    status = _start(client, UI_WORKFLOW)

    assert status["state"] == "error"
    assert "ComfyGenModal" in status["error"]
    assert "API format" in status["error"]


@pytest.mark.parametrize("stdout, message", [
    ("not json", "invalid JSON"),
    (json.dumps({"ok": True, "status": "completed"}), "no workflow"),
    ("", "comfy-gen prepare failed"),
])
def test_prepare_rejects_unusable_output(client, monkeypatch, stdout, message):
    monkeypatch.setattr(mod.subprocess, "Popen", _fake_popen({}, stdout=stdout, returncode=0 if stdout else 1))

    status = _start(client, UI_WORKFLOW)

    assert status["state"] == "error"
    assert message in status["error"]


@pytest.mark.parametrize("payload", [{}, {"workflow": None}, {"workflow": []}, {"workflow": {"hello": "world"}}])
def test_prepare_rejects_payloads_that_are_not_comfyui_workflows(client, monkeypatch, payload):
    monkeypatch.setattr(mod.subprocess, "Popen", lambda *a, **k: pytest.fail("must not start comfy-gen"))

    r = client.post("/prepare-workflow", json=payload)

    assert r.status_code == 400
    assert "ComfyUI API or UI format" in r.json()["error"]


def test_prepare_status_for_an_unknown_id_is_404(client):
    r = client.get("/prepare-status/nope")

    assert r.status_code == 404


def _seed_running(prepare_id: str = "p1", remote_job_id: str | None = "fc-5") -> fakes.MagicMock:
    proc = fakes.make_proc()
    mod._prepare_jobs[prepare_id] = {
        "prepare_id": prepare_id,
        "state": "running",
        "message": "Installing",
        "source_format": "ui",
        "remote_job_id": remote_job_id,
        "error": None,
        "result": None,
        "endpoint_id": "comfy-gen",
        "_proc": proc,
    }
    return proc


def test_prepare_cancel_stops_the_subprocess_and_the_modal_call(client, monkeypatch):
    proc = _seed_running()
    calls = []
    monkeypatch.setattr(mod.subprocess, "run", lambda args, **kw: (calls.append(list(args)), fakes.run_result())[1])

    r = client.post("/prepare-cancel/p1")

    assert r.status_code == 200
    assert r.json()["state"] == "cancelled"
    proc.terminate.assert_called_once()
    assert [c[1:] for c in calls] == [["cancel", "fc-5", "--endpoint-id", "comfy-gen"]]
    assert client.get("/prepare-status/p1").json()["state"] == "cancelled"


def test_prepare_cancel_before_the_modal_call_exists_only_stops_the_subprocess(client, monkeypatch):
    proc = _seed_running(remote_job_id=None)
    monkeypatch.setattr(mod.subprocess, "run", lambda *a, **k: pytest.fail("no Modal call to cancel"))

    r = client.post("/prepare-cancel/p1")

    assert r.json()["state"] == "cancelled"
    proc.terminate.assert_called_once()


def test_a_cancelled_prepare_keeps_its_state_when_the_subprocess_exits(client):
    _seed_running()
    mod._prepare_jobs["p1"]["state"] = "cancelled"

    mod._set_prepare("p1", state="error", error="terminated")

    assert mod._prepare_jobs["p1"]["state"] == "cancelled"
    assert mod._prepare_jobs["p1"]["error"] is None


def test_prepare_cancel_for_an_unknown_id_is_404(client):
    assert client.post("/prepare-cancel/nope").status_code == 404
