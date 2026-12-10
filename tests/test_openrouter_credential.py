"""The OpenRouter key saved in Settings -> Credentials must reach every consumer.

Settings stores the key as the `openrouter_api_key` credential, but the shared
OpenRouter client and the OpenRouter blocks used to read only the
OPENROUTER_API_KEY environment variable (or .env), so a key saved and
validated in Settings still showed "OpenRouter API key required" and calls
failed with "OPENROUTER_API_KEY is missing". The Settings credential now wins,
with the environment variable kept as a fallback.
"""
from __future__ import annotations

import importlib.util
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

import pytest  # noqa: E402
from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from backend import config, services, settings_store  # noqa: E402

SAVED_KEY = "sk-or-v1-saved-in-settings"
ENV_KEY = "sk-or-v1-from-env"


@pytest.fixture(autouse=True)
def isolated_settings(monkeypatch, tmp_path):
    monkeypatch.setattr(settings_store, "DB_PATH", tmp_path / "settings.db")
    settings_store.init_db()
    monkeypatch.setattr(config, "OPENROUTER_API_KEY", "")


def _load_sidecar(slug: str):
    path = ROOT / "custom_blocks" / slug / "backend.block.py"
    spec = importlib.util.spec_from_file_location(f"{slug}_backend_for_openrouter_test", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _client(slug: str) -> TestClient:
    app = FastAPI()
    app.include_router(_load_sidecar(slug).router)
    return TestClient(app)


def test_key_saved_in_settings_is_used():
    settings_store.set_credential("openrouter_api_key", f"  {SAVED_KEY}\n")

    assert services.openrouter_api_key() == SAVED_KEY


def test_env_key_is_the_fallback(monkeypatch):
    monkeypatch.setattr(config, "OPENROUTER_API_KEY", ENV_KEY)

    assert services.openrouter_api_key() == ENV_KEY


def test_settings_key_wins_over_env(monkeypatch):
    monkeypatch.setattr(config, "OPENROUTER_API_KEY", ENV_KEY)
    settings_store.set_credential("openrouter_api_key", SAVED_KEY)

    assert services.openrouter_api_key() == SAVED_KEY


def test_blank_settings_key_falls_back_to_env(monkeypatch):
    monkeypatch.setattr(config, "OPENROUTER_API_KEY", ENV_KEY)
    settings_store.set_credential("openrouter_api_key", "   ")

    assert services.openrouter_api_key() == ENV_KEY


def test_no_key_anywhere_is_empty():
    assert services.openrouter_api_key() == ""


def test_rotating_the_key_in_settings_applies_without_restart():
    settings_store.set_credential("openrouter_api_key", "sk-or-v1-old")
    assert services._openrouter_headers()["Authorization"] == "Bearer sk-or-v1-old"

    settings_store.set_credential("openrouter_api_key", "sk-or-v1-new")
    assert services._openrouter_headers()["Authorization"] == "Bearer sk-or-v1-new"


def test_openrouter_requests_send_the_settings_key(monkeypatch):
    settings_store.set_credential("openrouter_api_key", SAVED_KEY)
    calls: list[dict] = []

    def fake_request(method, url, headers, payload=None, timeout=60):
        calls.append({"method": method, "url": url, "headers": headers, "payload": payload})
        return {"choices": []}

    monkeypatch.setattr(services, "_request_json_with_headers", fake_request)

    services._openrouter_request_json("POST", "/chat/completions", {"model": "m"})

    assert calls[0]["headers"]["Authorization"] == f"Bearer {SAVED_KEY}"
    assert calls[0]["url"].endswith("/chat/completions")
    assert calls[0]["payload"] == {"model": "m"}


def test_missing_key_error_points_to_settings(monkeypatch):
    monkeypatch.setattr(
        services, "_request_json_with_headers",
        lambda *a, **k: pytest.fail("no request may be sent without a key"),
    )

    with pytest.raises(RuntimeError, match="Settings"):
        services._openrouter_request_json("POST", "/chat/completions", {})


@pytest.mark.parametrize("slug", ["prompt_writer", "i2v_prompt_writer", "multimodal_prompt_writer"])
def test_prompt_writer_blocks_report_the_settings_key(slug):
    client = _client(slug)
    assert client.get("/settings").json()["has_api_key"] is False

    settings_store.set_credential("openrouter_api_key", SAVED_KEY)

    assert client.get("/settings").json()["has_api_key"] is True
    assert client.post("/settings", json={}).json()["has_api_key"] is True


def test_dataset_caption_reports_the_settings_key():
    client = _client("dataset_caption")
    assert client.get("/health").json()["openrouter_key_present"] is False

    settings_store.set_credential("openrouter_api_key", SAVED_KEY)

    assert client.get("/health").json()["openrouter_key_present"] is True


def test_dataset_caption_run_passes_the_key_check_with_a_settings_key():
    settings_store.set_credential("openrouter_api_key", SAVED_KEY)

    resp = _client("dataset_caption").post("/run", json={"model": "m"})

    assert "OPENROUTER_API_KEY" not in resp.json().get("error", "")


def test_dataset_caption_run_without_a_key_points_to_settings():
    resp = _client("dataset_caption").post("/run", json={"model": "m"})

    assert resp.status_code == 400
    assert "Settings" in resp.json()["error"]


def test_civitai_share_auto_tags_sends_the_settings_key(monkeypatch, tmp_path):
    import urllib.request

    settings_store.set_credential("openrouter_api_key", SAVED_KEY)
    sidecar = _load_sidecar("civitai_share")
    image = tmp_path / "out.png"
    image.write_bytes(b"\x89PNG\r\n\x1a\n")
    monkeypatch.setattr(sidecar, "_resolve_media_path", lambda _url: image, raising=False)
    sent: list[dict] = []

    class FakeResponse:
        def __enter__(self):
            return self

        def __exit__(self, *exc):
            return False

        def read(self):
            return b'{"choices":[{"message":{"content":"tag1, tag2"}}]}'

    def fake_urlopen(req, timeout=None):
        sent.append(dict(req.header_items()))
        return FakeResponse()

    monkeypatch.setattr(urllib.request, "urlopen", fake_urlopen)
    app = FastAPI()
    app.include_router(sidecar.router)

    TestClient(app).post("/auto-tags", json={"media_url": "/outputs/out.png"})

    assert sent, "auto-tags must call OpenRouter when a Settings key exists"
    assert sent[0]["Authorization"] == f"Bearer {SAVED_KEY}"


def test_civitai_share_auto_tags_without_a_key_points_to_settings():
    resp = _client("civitai_share").post("/auto-tags", json={"media_url": "/outputs/out.png"})

    assert resp.status_code == 400
    assert "Settings" in resp.json()["error"]
