"""ComfyGen batches: several prompts go to ONE `comfy-gen submit-batch` call
(one Modal worker, one cold start), and each prompt still gets its own
BlockFlow job, finished as soon as its item is done.

The comfy-gen subprocess, output downloads and metadata embedding are faked at
their boundaries; the route, the batch file and the job bookkeeping are real.
"""
from __future__ import annotations

import importlib.util
import itertools
import json
import sys
import threading
from pathlib import Path
from unittest.mock import MagicMock

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from backend import config, db, settings_store, state  # noqa: E402

_spec = importlib.util.spec_from_file_location(
    "comfy_gen_block_batch_run", ROOT / "custom_blocks" / "comfy_gen" / "backend.block.py",
)
mod = importlib.util.module_from_spec(_spec)
sys.modules[_spec.name] = mod
_spec.loader.exec_module(mod)

WORKFLOW = {
    "3": {"class_type": "KSampler", "inputs": {"seed": 1, "steps": 4, "cfg": 1.0}},
    "6": {"class_type": "CLIPTextEncode", "inputs": {"text": "old"}},
    "10": {"class_type": "LoadImage", "inputs": {"image": "in.png"}},
}


@pytest.fixture
def env(monkeypatch, tmp_path):
    monkeypatch.setattr(settings_store, "DB_PATH", tmp_path / "settings.db")
    settings_store.init_db()
    sidecar = tmp_path / "venv" / "bin" / "comfy-gen"
    sidecar.parent.mkdir(parents=True)
    sidecar.write_text("#!/bin/sh\nexit 0\n", encoding="utf-8")
    sidecar.chmod(0o755)
    monkeypatch.setenv("BLOCKFLOW_COMFY_GEN_VENV", str(sidecar.parent.parent))
    monkeypatch.setattr(config, "JOB_HISTORY_PATH", tmp_path / "jobs.json")
    monkeypatch.setattr(config, "LOCAL_OUTPUT_DIR", tmp_path / "outputs")
    (tmp_path / "outputs").mkdir()
    monkeypatch.setattr(state, "JOBS", {})
    monkeypatch.setattr(state, "JOBS_LOCK", threading.Lock())
    # Finished jobs leave memory for SQLite; keep them here instead.
    finished: dict[str, dict] = {}
    monkeypatch.setattr(db, "save_job", lambda record: finished.__setitem__(record["job_id"], dict(record)))
    monkeypatch.setattr(db, "get_job", lambda job_id: finished.get(job_id))
    submitted: list[tuple] = []
    monkeypatch.setattr(state, "EXECUTOR", MagicMock(submit=lambda fn, *args: submitted.append((fn, args))))
    seeds = itertools.count(101)
    monkeypatch.setattr(mod.random, "randint", lambda _a, _b: next(seeds))
    downloads: list[str] = []

    def download_output(url, job_id):
        downloads.append(url)
        path = tmp_path / "outputs" / f"{job_id}.png"
        path.write_bytes(b"png")
        return path

    monkeypatch.setattr(mod, "_download_output", download_output)
    monkeypatch.setattr(mod.media_meta, "embed_metadata", lambda *_a, **_k: None)
    app = FastAPI()
    app.include_router(mod.router)
    return {
        "client": TestClient(app),
        "submitted": submitted,
        "downloads": downloads,
        "outputs": tmp_path / "outputs",
        "job": mod.services._job_snapshot,
    }


def _post(env, **body):
    return env["client"].post("/run-batch", json={"workflow": WORKFLOW, **body})


def _batch_file(env) -> list[dict]:
    _fn, args = env["submitted"][-1]
    return json.loads(Path(args[2]).read_text(encoding="utf-8"))


# ---- The route -------------------------------------------------------------

def test_every_item_goes_into_one_batch_with_its_own_job(env):
    r = _post(env, items=[{"overrides": {"6.text": "a cat"}}, {"overrides": {"6.text": "a dog"}}])

    assert r.status_code == 200
    job_ids = r.json()["job_ids"]
    assert len(job_ids) == 2 and len(set(job_ids)) == 2
    assert len(env["submitted"]) == 1
    fn, args = env["submitted"][0]
    assert fn is mod._run_comfy_batch
    assert args[0] == job_ids
    assert json.loads(Path(args[1]).read_text(encoding="utf-8")) == WORKFLOW
    # Each item gets its own random seed, as separate runs would.
    assert _batch_file(env) == [
        {"overrides": {"6": {"text": "a cat"}, "3": {"seed": 101}}},
        {"overrides": {"6": {"text": "a dog"}, "3": {"seed": 102}}},
    ]
    for index, job_id in enumerate(job_ids):
        job = env["job"](job_id)
        assert job["status"] == "QUEUED"
        assert (job["batch_index"], job["batch_total"]) == (index, 2)


def test_a_locked_seed_is_left_alone(env):
    _post(env, items=[{"overrides": {"6.text": "a"}}, {"overrides": {"6.text": "b"}}], lock_seed=True)

    assert [item["overrides"] for item in _batch_file(env)] == [{"6": {"text": "a"}}, {"6": {"text": "b"}}]


def test_override_values_are_typed_like_the_cli_does(env):
    _post(env, lock_seed=True, items=[{"overrides": {
        "3.steps": "8", "3.cfg": "4.5", "247:246.text": "a café, 東京", "6.text": "  ", "3.sampler_name": "euler",
    }}])

    assert _batch_file(env)[0]["overrides"] == {
        "3": {"steps": 8, "cfg": 4.5, "sampler_name": "euler"},
        "247:246": {"text": "a café, 東京"},
    }


def test_an_override_key_without_a_field_is_rejected(env):
    r = _post(env, items=[{"overrides": {"6": "a cat"}}])

    assert r.status_code == 400
    assert "Item 1" in r.json()["error"]
    assert env["submitted"] == []


def test_image_inputs_are_sent_as_local_files_per_item(env):
    (env["outputs"] / "a.png").write_bytes(b"a")
    (env["outputs"] / "b.png").write_bytes(b"b")

    _post(env, lock_seed=True, items=[
        {"file_inputs": {"10": {"field": "image", "media_url": "/outputs/a.png"}}},
        {"file_inputs": {"10": {"field": "image", "media_url": "/outputs/b.png"}}},
    ])

    assert [item["file_inputs"] for item in _batch_file(env)] == [
        {"10": str(env["outputs"] / "a.png")},
        {"10": str(env["outputs"] / "b.png")},
    ]


def test_a_missing_input_file_rejects_the_batch_without_creating_jobs(env):
    r = _post(env, items=[
        {"overrides": {"6.text": "a"}},
        {"file_inputs": {"10": {"field": "image", "media_url": "/outputs/gone.png"}}},
    ])

    assert r.status_code == 400
    assert "Item 2" in r.json()["error"] and "gone.png" in r.json()["error"]
    assert env["submitted"] == [] and state.JOBS == {}


@pytest.mark.parametrize("items", [None, [], "a cat", [None]])
def test_items_must_be_a_list_of_objects(env, items):
    r = _post(env, items=items)

    assert r.status_code == 400
    assert env["submitted"] == []


def test_lora_bypass_is_applied_once_to_the_shared_workflow(env):
    workflow = {**WORKFLOW, "20": {"class_type": "LoraLoaderModelOnly", "inputs": {
        "model": ["4", 0], "lora_name": "style.safetensors", "strength_model": 1.0}},
        "4": {"class_type": "UNETLoader", "inputs": {"unet_name": "m.safetensors"}}}
    workflow["3"] = {"class_type": "KSampler", "inputs": {"seed": 1, "model": ["20", 0]}}

    env["client"].post("/run-batch", json={
        "workflow": workflow, "bypass_loras": ["20"], "items": [{"overrides": {"6.text": "a"}}],
    })

    _fn, args = env["submitted"][0]
    sent = json.loads(Path(args[1]).read_text(encoding="utf-8"))
    assert "20" not in sent
    assert sent["3"]["inputs"]["model"] == ["4", 0]


# ---- Running the batch -----------------------------------------------------

def _item_line(item: dict) -> str:
    return f"[batch-item] {json.dumps(item)}\n"


def _ok_item(index: int, url: str, seed: int) -> dict:
    return {"batch_index": index, "ok": True, "output": {"url": url, "seed": seed, "model_hashes": {"unet": "h"}}}


def _start(env, prompts=("a cat", "a dog")) -> list[str]:
    r = _post(env, items=[{"overrides": {"6.text": p}} for p in prompts])
    return r.json()["job_ids"]


def _run(env, monkeypatch, stderr_lines, stdout: dict | str, returncode: int = 0):
    fn, args = env["submitted"][-1]
    captured: dict = {}

    def popen(cmd, **_kwargs):
        captured["cmd"] = list(cmd)
        proc = MagicMock()
        proc.stderr = iter(stderr_lines)
        proc.stdout.read.return_value = stdout if isinstance(stdout, str) else json.dumps(stdout)
        proc.wait.return_value = returncode
        proc.returncode = returncode
        return proc

    monkeypatch.setattr(mod.subprocess, "Popen", popen)
    fn(*args)
    return captured


def test_the_batch_runs_as_one_submit_batch_command(env, monkeypatch):
    job_ids = _start(env)
    _fn, args = env["submitted"][-1]

    captured = _run(env, monkeypatch, [], {"ok": True, "output": {"items": []}})

    cmd = captured["cmd"]
    start = cmd.index("submit-batch")
    # The worker gets the usual per-run timeout for every item in the batch.
    assert cmd[start:start + 5] == ["submit-batch", args[1], args[2], "--timeout", str(config.POLL_TIMEOUT_SEC * 2)]
    assert "submit" not in cmd
    assert len(job_ids) == 2
    # Temp files are cleaned up.
    assert not Path(args[1]).exists() and not Path(args[2]).exists()


def test_each_item_finishes_its_job_as_soon_as_it_is_reported(env, monkeypatch):
    job_ids = _start(env)
    job = env["job"]

    def stderr():
        yield "Job submitted: fc-batch-1\n"
        yield "[4s] running: (2/9) KSampler Step 1/4 (25%\n"
        yield _item_line(_ok_item(0, "https://cdn/cat.png", 101))
        # Item 0 is done while item 1 still runs.
        assert job(job_ids[0])["status"] == "COMPLETED"
        assert job(job_ids[1])["status"] == "RUNNING"
        yield "[9s] running: (3/9) KSampler Step 2/4 (50%\n"
        assert job(job_ids[1])["progress_node"] == 3
        yield _item_line({"batch_index": 1, "ok": False, "error_message": "Execution error in node 257: size mismatch"})

    final = {"ok": False, "output": {"items": [
        {"batch_index": 0, "ok": True, "output": {"url": "https://cdn/cat.png"}},
        {"batch_index": 1, "ok": False, "error_message": "Execution error in node 257: size mismatch"},
    ]}}
    _run(env, monkeypatch, stderr(), final, returncode=1)

    first, second = job(job_ids[0]), job(job_ids[1])
    assert first["status"] == "COMPLETED"
    assert first["seed"] == 101
    assert first["local_image_url"] == f"/outputs/{job_ids[0]}.png"
    assert first["prompt"] == "a cat"
    assert first["remote_job_id"] == "fc-batch-1"
    assert second["status"] == "FAILED"
    assert "size mismatch" in second["error"]
    assert second["remote_job_id"] == "fc-batch-1"
    # The finished item was not downloaded twice from the final result.
    assert env["downloads"] == ["https://cdn/cat.png"]


def test_items_not_reported_along_the_way_finish_from_the_final_result(env, monkeypatch):
    # An older Modal app reports nothing per item.
    job_ids = _start(env)

    _run(env, monkeypatch, ["Job submitted: fc-old\n"], {"ok": True, "output": {"items": [
        _ok_item(0, "https://cdn/cat.png", 7), _ok_item(1, "https://cdn/dog.png", 8),
    ]}})

    assert [env["job"](j)["status"] for j in job_ids] == ["COMPLETED", "COMPLETED"]
    assert [env["job"](j)["seed"] for j in job_ids] == [7, 8]
    assert env["downloads"] == ["https://cdn/cat.png", "https://cdn/dog.png"]


def test_an_item_missing_from_the_result_fails_on_its_own(env, monkeypatch):
    job_ids = _start(env)

    _run(env, monkeypatch, [], {"ok": True, "output": {"items": [_ok_item(0, "https://cdn/cat.png", 7)]}})

    assert env["job"](job_ids[0])["status"] == "COMPLETED"
    assert env["job"](job_ids[1])["status"] == "FAILED"
    assert "no result" in env["job"](job_ids[1])["error"].lower()


def test_a_whole_batch_failure_fails_every_unfinished_job(env, monkeypatch):
    job_ids = _start(env, prompts=("a", "b", "c"))

    _run(env, monkeypatch, [_item_line(_ok_item(0, "https://cdn/a.png", 1))], {
        "error_type": "missing_models", "error_message": "Missing models",
        "missing_models": [{"filename": "gone.safetensors"}],
    }, returncode=1)

    assert env["job"](job_ids[0])["status"] == "COMPLETED"
    for job_id in job_ids[1:]:
        job = env["job"](job_id)
        assert job["status"] == "FAILED"
        assert job["missing_models"] == [{"filename": "gone.safetensors"}]


def test_an_item_missing_models_records_them_on_its_job(env, monkeypatch):
    job_ids = _start(env)
    missing = [{"filename": "qwen_image_pid.pth", "class_type": "UNETLoader"}]

    _run(env, monkeypatch, [
        _item_line({"batch_index": 0, "ok": False, "error_type": "missing_models",
                    "error_message": "Missing models", "missing_models": missing}),
        _item_line(_ok_item(1, "https://cdn/dog.png", 2)),
    ], {"ok": False, "output": {"items": []}})

    first = env["job"](job_ids[0])
    assert first["status"] == "FAILED"
    assert first["error"] == "Missing models"
    assert first["missing_models"] == missing
    assert env["job"](job_ids[1])["status"] == "COMPLETED"


def test_a_crash_before_any_result_fails_every_job(env, monkeypatch):
    job_ids = _start(env)

    _run(env, monkeypatch, [], "Traceback: boom", returncode=1)

    assert [env["job"](j)["status"] for j in job_ids] == ["FAILED", "FAILED"]
    assert "boom" in env["job"](job_ids[0])["error"]


def test_a_cancelled_item_stays_cancelled(env, monkeypatch):
    job_ids = _start(env)

    def stderr():
        yield "Job submitted: fc-batch-2\n"
        mod.services._update_job(job_ids[0], status="CANCELLED", error="Cancelled by user")
        yield _item_line(_ok_item(0, "https://cdn/cat.png", 1))

    _run(env, monkeypatch, stderr(), "", returncode=-15)

    assert env["job"](job_ids[0])["status"] == "CANCELLED"
    assert env["job"](job_ids[1])["status"] == "FAILED"
