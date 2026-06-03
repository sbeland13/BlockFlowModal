from __future__ import annotations

import importlib.util
import json
import sys
import threading
from pathlib import Path

from fastapi import FastAPI
from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / "tests"))

from fakes import comfy_gen as fakes  # noqa: E402

from backend import settings_store  # noqa: E402

_spec = importlib.util.spec_from_file_location(
    "lora_train_comfygen_modal_upload",
    ROOT / "custom_blocks" / "lora_train" / "backend.block.py",
)
mod = importlib.util.module_from_spec(_spec)
sys.modules[_spec.name] = mod
_spec.loader.exec_module(mod)


def test_upload_to_comfygen_queues_modal_cli_without_runpod_key(monkeypatch, tmp_path):
    monkeypatch.setattr(settings_store, "DB_PATH", tmp_path / "settings.db")
    settings_store.init_db()
    settings_store.set_endpoint("comfygen", endpoint_id="comfy-modal", volume_id="modal-volume")

    monkeypatch.setattr(mod, "JOBS", {
        "train_job": {
            "job_id": "train_job",
            "status": "COMPLETED",
            "results": [{
                "url": "https://storage.example/model.safetensors",
                "filename": "model.safetensors",
            }],
            "logs": [],
        },
    })
    monkeypatch.setattr(mod, "JOBS_LOCK", threading.Lock())
    monkeypatch.setattr(mod, "_persist", lambda _job_id: None)

    calls: list[tuple[str, str, list[dict[str, str]]]] = []

    def fake_upload(job_id: str, endpoint_id: str, downloads: list[dict[str, str]]) -> None:
        calls.append((job_id, endpoint_id, downloads))

    monkeypatch.setattr(mod, "_run_comfygen_upload", fake_upload)

    class ImmediateThread:
        def __init__(self, target, args=(), daemon=None):
            self.target = target
            self.args = args

        def start(self):
            self.target(*self.args)

    monkeypatch.setattr(mod.threading, "Thread", ImmediateThread)

    app = FastAPI()
    app.include_router(mod.router)
    client = TestClient(app)

    response = client.post("/upload-to-comfygen/train_job", json={"dest": "loras"})

    assert response.status_code == 200
    body = response.json()
    assert body["ok"] is True
    assert body["endpoint_id"] == "comfy-modal"
    assert calls == [(
        "train_job",
        "comfy-modal",
        [{
            "source": "url",
            "url": "https://storage.example/model.safetensors",
            "dest": "loras",
            "filename": "model.safetensors",
        }],
    )]


def test_run_comfygen_upload_uses_cli_env_without_runpod_key(monkeypatch, tmp_path):
    monkeypatch.setattr(settings_store, "DB_PATH", tmp_path / "settings.db")
    settings_store.init_db()
    settings_store.set_endpoint("comfygen", endpoint_id="comfy-modal", volume_id="modal-volume")

    monkeypatch.setattr(mod, "JOBS", {
        "train_job": {
            "job_id": "train_job",
            "status": "COMPLETED",
            "comfygen_upload": {"status": "RUNNING"},
            "logs": [],
        },
    })
    monkeypatch.setattr(mod, "JOBS_LOCK", threading.Lock())
    monkeypatch.setattr(mod, "_persist", lambda _job_id: None)

    fake_cli = mod.comfy_gen_cli.ResolvedComfyGen(path=tmp_path / "comfy-gen", mode="test")
    monkeypatch.setattr(mod.comfy_gen_cli, "resolve_comfy_gen", lambda: fake_cli)

    captured: dict[str, object] = {}

    def fake_popen(args, **kwargs):
        captured["args"] = args
        captured["env"] = kwargs["env"]
        captured["cfg"] = json.loads(
            (Path(kwargs["env"]["HOME"]) / ".comfy-gen" / "config.json").read_text(encoding="utf-8")
        )
        return fakes.make_proc(
            stdout=json.dumps({"ok": True, "files": [{"filename": "model.safetensors"}]}),
            stderr=fakes.submitted_line("modal-call-123"),
            returncode=0,
        )

    monkeypatch.setattr(mod.subprocess, "Popen", fake_popen)

    mod._run_comfygen_upload(
        "train_job",
        "comfy-modal",
        [{"source": "url", "url": "https://storage.example/model.safetensors", "dest": "loras"}],
    )

    assert captured["args"][1] == "download"
    assert "--endpoint-id" in captured["args"]
    assert "RUNPOD_API_KEY" not in captured["env"]
    assert captured["cfg"]["modal_app_name"] == "comfy-modal"
    assert mod.JOBS["train_job"]["comfygen_upload"]["status"] == "COMPLETED"
    assert mod.JOBS["train_job"]["comfygen_upload"]["remote_job_id"] == "modal-call-123"
