"""Presets that pull from CivitAI need the CivitAI key, whichever CivitAI
domain their links use (civitai.com, civitai.red, civitai.green)."""
from __future__ import annotations

import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

import pytest  # noqa: E402

from backend import preset_routes  # noqa: E402


@pytest.mark.parametrize("url,expected", [
    ("https://civitai.red/api/download/models/3191538", True),
    ("https://civitai.green/models/1?modelVersionId=2", True),
    ("https://civitai.com/api/download/models/2", True),
    ("https://huggingface.co/org/civitai.com-mirror/resolve/main/a.safetensors", False),
    ("", False),
])
def test_model_needs_civitai_key_by_link_host(url: str, expected: bool) -> None:
    assert preset_routes._model_uses_civitai({"url": url}) is expected


def test_model_marked_as_civitai_needs_the_key_whatever_its_link() -> None:
    assert preset_routes._model_uses_civitai({"source": "civitai", "url": ""}) is True


def test_preset_with_a_civitai_red_model_counts_as_civitai() -> None:
    detail = {"models": [
        {"url": "https://huggingface.co/a/b/resolve/main/c.safetensors"},
        {"url": "https://civitai.red/api/download/models/3191538"},
    ]}
    assert preset_routes._preset_uses_civitai(detail) is True


def test_preset_without_civitai_links_does_not() -> None:
    detail = {"models": [{"url": "https://huggingface.co/org/civitai.com-mirror/resolve/main/a.safetensors"}]}
    assert preset_routes._preset_uses_civitai(detail) is False
