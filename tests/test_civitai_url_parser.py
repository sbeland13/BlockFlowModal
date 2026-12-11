"""Pure parser for user-supplied CivitAI references.

Accepts: full model+version URL, model-only URL (needs latest-version lookup),
and bare integer (treated as version_id). Anything else is rejected.
"""
from __future__ import annotations

import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

import pytest  # noqa: E402

from backend.civitai_client import CivitAIRefError, is_civitai_url, parse_civitai_ref  # noqa: E402


def test_full_url_with_model_version_id_extracts_version() -> None:
    ref = parse_civitai_ref("https://civitai.com/models/12345?modelVersionId=67890")
    assert ref.version_id == 67890
    assert ref.model_id == 12345
    assert ref.needs_latest_lookup is False


def test_full_url_with_extra_query_params_still_works() -> None:
    ref = parse_civitai_ref("https://civitai.com/models/12345?modelVersionId=67890&type=Model")
    assert ref.version_id == 67890


def test_model_only_url_marks_for_latest_lookup() -> None:
    ref = parse_civitai_ref("https://civitai.com/models/12345")
    assert ref.version_id is None
    assert ref.model_id == 12345
    assert ref.needs_latest_lookup is True


def test_model_only_url_with_slug_after_id() -> None:
    """civitai URLs sometimes carry a slug, e.g. /models/12345/my-lora-name."""
    ref = parse_civitai_ref("https://civitai.com/models/12345/my-lora-name")
    assert ref.model_id == 12345
    assert ref.needs_latest_lookup is True


def test_raw_integer_treated_as_version_id() -> None:
    ref = parse_civitai_ref("67890")
    assert ref.version_id == 67890
    assert ref.model_id is None
    assert ref.needs_latest_lookup is False


def test_raw_integer_with_whitespace_is_stripped() -> None:
    ref = parse_civitai_ref("  67890  ")
    assert ref.version_id == 67890


def test_civitai_red_alias_accepted() -> None:
    """civitai.red is the project's NSFW-tolerant mirror — same backend, same
    model IDs, same API. The user routinely shares .red URLs (e.g. the WAN
    SVI workflow), so the parser must accept them."""
    ref = parse_civitai_ref(
        "https://civitai.red/models/2653749/wan-22-svi-4-passes-25-second-videos"
    )
    assert ref.model_id == 2653749
    assert ref.needs_latest_lookup is True


def test_http_scheme_also_accepted() -> None:
    """Don't be a stickler about https vs http — just route to canonical."""
    ref = parse_civitai_ref("http://civitai.com/models/12345?modelVersionId=67890")
    assert ref.version_id == 67890


def test_rejects_non_civitai_host() -> None:
    with pytest.raises(CivitAIRefError):
        parse_civitai_ref("https://example.com/models/12345")


def test_rejects_url_without_model_id() -> None:
    with pytest.raises(CivitAIRefError):
        parse_civitai_ref("https://civitai.com/models/")


def test_rejects_non_integer_model_id() -> None:
    with pytest.raises(CivitAIRefError):
        parse_civitai_ref("https://civitai.com/models/abc")


def test_rejects_empty_string() -> None:
    with pytest.raises(CivitAIRefError):
        parse_civitai_ref("")


def test_rejects_huggingface_url() -> None:
    with pytest.raises(CivitAIRefError):
        parse_civitai_ref("https://huggingface.co/foo/bar")


def test_rejects_negative_integer() -> None:
    with pytest.raises(CivitAIRefError):
        parse_civitai_ref("-1")


def test_rejects_zero() -> None:
    with pytest.raises(CivitAIRefError):
        parse_civitai_ref("0")


# CivitAI's own domains since April 2026: civitai.com (SFW), civitai.red
# (mature content), civitai.green (redirects to civitai.com). One account and
# one set of model ids across all three.

@pytest.mark.parametrize("url", [
    "https://civitai.red/models/12345?modelVersionId=67890",
    "https://www.civitai.green/models/12345?modelVersionId=67890",
    "https://www.civitai.com/models/12345?modelVersionId=67890",
])
def test_model_page_links_on_every_civitai_domain(url: str) -> None:
    ref = parse_civitai_ref(url)
    assert (ref.version_id, ref.model_id) == (67890, 12345)


def test_download_link_with_file_id_names_the_version_and_file() -> None:
    ref = parse_civitai_ref("https://civitai.red/api/download/models/3191538?fileId=3072276")
    assert ref.version_id == 3191538
    assert ref.model_id is None
    assert ref.needs_latest_lookup is False
    assert ref.file_id == 3072276


@pytest.mark.parametrize("url", [
    "https://civitai.com/api/download/models/67890",
    "https://civitai.green/api/download/models/67890?type=Model&format=SafeTensor",
    "https://civitai.com/api/v1/model-versions/67890",
])
def test_version_links_without_a_file_id(url: str) -> None:
    ref = parse_civitai_ref(url)
    assert ref.version_id == 67890
    assert ref.file_id is None


@pytest.mark.parametrize("url", [
    "https://notcivitai.com/models/12345?modelVersionId=67890",
    "https://civitai.com.example.org/models/12345?modelVersionId=67890",
    "https://civitai.red/api/download/models/abc",
    "https://civitai.red/api/download/models/0",
    "https://civitai.red/api/download/models/67890?fileId=x",
])
def test_rejects_look_alike_hosts_and_bad_ids(url: str) -> None:
    with pytest.raises(CivitAIRefError):
        parse_civitai_ref(url)


@pytest.mark.parametrize("url,expected", [
    ("https://civitai.red/api/download/models/1", True),
    ("https://CIVITAI.com/models/1", True),
    ("https://www.civitai.green/models/1", True),
    ("https://notcivitai.com/models/1", False),
    ("https://huggingface.co/org/civitai.com-mirror/resolve/main/a.safetensors", False),
    ("not a url", False),
    ("", False),
])
def test_is_civitai_url(url: str, expected: bool) -> None:
    assert is_civitai_url(url) is expected
