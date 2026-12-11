"""CivitAI URL parsing + public API client for LoRA metadata.

Used by the LoRA management page (sgs-ui-eqc) to resolve user-supplied
references into a downloadable version_id and to enrich downloaded files
with trigger words and base model.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any
from urllib.parse import parse_qs, urlparse

import curl_cffi.requests as _requests


class CivitAIRefError(ValueError):
    """User-supplied CivitAI reference could not be parsed."""


# CivitAI's own domains since April 2026: civitai.com (SFW), civitai.red
# (mature content) and civitai.green (redirects to civitai.com). One account
# and one set of model ids across all three.
CIVITAI_HOSTS = ("civitai.com", "civitai.red", "civitai.green")


def is_civitai_host(host: str) -> bool:
    """True for a CivitAI domain or one of its subdomains, never a look-alike
    such as notcivitai.com or civitai.com.example.org."""
    host = host.lower()
    return any(host == h or host.endswith("." + h) for h in CIVITAI_HOSTS)


def is_civitai_url(url: str) -> bool:
    """True for an http(s) link on a CivitAI domain."""
    try:
        parsed = urlparse(url.strip())
    except (AttributeError, ValueError):
        return False
    return parsed.scheme in ("http", "https") and is_civitai_host(parsed.hostname or "")


@dataclass(frozen=True)
class CivitAIRef:
    version_id: int | None
    model_id: int | None
    needs_latest_lookup: bool
    # One file of the version, from a download link's ?fileId=.
    file_id: int | None = None


def _positive_id(raw: str, what: str) -> int:
    if not raw.isdigit() or int(raw) <= 0:
        raise CivitAIRefError(f"{what} must be a positive integer, got {raw!r}")
    return int(raw)


def parse_civitai_ref(raw: str) -> CivitAIRef:
    """Parse a user-supplied CivitAI reference.

    Accepted forms:
      - Full URL with versionId: https://civitai.com/models/<mid>?modelVersionId=<vid>
      - Model-only URL (latest version will be looked up): https://civitai.com/models/<mid>[/slug]
      - Download link: https://civitai.com/api/download/models/<vid>[?fileId=<fid>]
      - API link: https://civitai.com/api/v1/model-versions/<vid>
      - Bare positive integer: treated as version_id
    Links may use any CivitAI domain (CIVITAI_HOSTS).
    """
    if not isinstance(raw, str):
        raise CivitAIRefError("ref must be a string")
    s = raw.strip()
    if not s:
        raise CivitAIRefError("ref is empty")

    if s.isdigit() or (s.startswith("-") and s[1:].isdigit()):
        try:
            n = int(s)
        except ValueError as exc:
            raise CivitAIRefError(f"invalid integer: {s!r}") from exc
        if n <= 0:
            raise CivitAIRefError("version_id must be a positive integer")
        return CivitAIRef(version_id=n, model_id=None, needs_latest_lookup=False)

    parsed = urlparse(s)
    if parsed.scheme not in ("http", "https"):
        raise CivitAIRefError(f"unsupported scheme: {parsed.scheme!r}")
    host = (parsed.hostname or "").lower()
    if not is_civitai_host(host):
        raise CivitAIRefError(f"not a civitai URL (host={host!r})")

    parts = [p for p in parsed.path.split("/") if p]
    qs = parse_qs(parsed.query)
    if parts[:3] in (["api", "download", "models"], ["api", "v1", "model-versions"]):
        if len(parts) < 4:
            raise CivitAIRefError("link has no version id")
        version_id = _positive_id(parts[3], "version id")
        file_raw = (qs.get("fileId") or [None])[0]
        file_id = _positive_id(file_raw, "fileId") if file_raw is not None else None
        return CivitAIRef(version_id=version_id, model_id=None, needs_latest_lookup=False, file_id=file_id)
    if len(parts) < 2 or parts[0] != "models":
        raise CivitAIRefError("URL path must start with /models/<id>")
    try:
        model_id = int(parts[1])
    except ValueError as exc:
        raise CivitAIRefError(f"model id must be an integer, got {parts[1]!r}") from exc
    if model_id <= 0:
        raise CivitAIRefError("model id must be positive")

    vid_raw = (qs.get("modelVersionId") or [None])[0]
    if vid_raw is not None:
        try:
            vid = int(vid_raw)
        except ValueError as exc:
            raise CivitAIRefError(f"modelVersionId must be an integer, got {vid_raw!r}") from exc
        if vid <= 0:
            raise CivitAIRefError("modelVersionId must be positive")
        return CivitAIRef(version_id=vid, model_id=model_id, needs_latest_lookup=False)

    return CivitAIRef(version_id=None, model_id=model_id, needs_latest_lookup=True)


# ---- API client ----

CIVITAI_API_BASE = "https://civitai.com/api/v1"


@dataclass(frozen=True)
class CivitAIVersionMetadata:
    version_id: int
    model_id: int | None
    # `name` here is the *version* label ("v1.0", "Base"). Model title is on
    # `model_name`. The two differ on CivitAI's API and the UI almost always
    # wants the title — code that displays a single string should prefer
    # `model_name or name`.
    name: str | None
    base_model: str | None
    trigger_words: list[str]
    primary_file_name: str | None
    primary_file_size_kb: float | None
    download_url: str | None
    # Nested model fields — populated when the response carries `model: {...}`.
    model_name: str | None = None
    model_type: str | None = None
    # Every file of the version: CivitAI file id → file name.
    file_names: dict[int, str] = field(default_factory=dict)


def fetch_version_metadata(version_id: int, api_key: str = "") -> CivitAIVersionMetadata:
    """Fetch metadata for a specific model version. Raises on HTTP error.

    Anonymous when api_key is empty (public metadata is unauthenticated)."""
    headers = {"Authorization": f"Bearer {api_key}"} if api_key else {}
    resp = _requests.get(
        f"{CIVITAI_API_BASE}/model-versions/{version_id}", headers=headers, timeout=15
    )
    resp.raise_for_status()
    data = resp.json()
    return _version_metadata_from_payload(data, fallback_version_id=version_id)


def resolve_version_file(
    version_id: int, file_id: int, *, custom_name: str | None = None, api_key: str = "",
) -> tuple[CivitAIVersionMetadata, str]:
    """Metadata of a version and the name to save one of its files under.

    The worker picks a CivitAI file by its name, or takes the version's main
    (primary) file when the name matches none of them; so another file can't
    be saved under a custom name. Raises CivitAIRefError when the version has
    no such file or the custom name would fetch the wrong one; lookup errors
    (network, HTTP) propagate.
    """
    meta = fetch_version_metadata(version_id, api_key=api_key)
    name = meta.file_names.get(file_id)
    if not name:
        raise CivitAIRefError(f"CivitAI version {version_id} has no file {file_id}")
    if custom_name and custom_name != name and name != meta.primary_file_name:
        raise CivitAIRefError(
            f"{name} isn't this version's main file, so it can't be saved under another "
            "name. Leave the file name empty to download it."
        )
    return meta, custom_name or name


def fetch_version_by_hash(
    sha256: str, api_key: str = ""
) -> CivitAIVersionMetadata | None:
    """Look up a model version by file SHA256. Returns None on 404 (the
    common 'this LoRA isn't on CivitAI' case) so callers can render an
    'Unknown' row instead of aborting a whole batch."""
    headers = {"Authorization": f"Bearer {api_key}"} if api_key else {}
    sha = sha256.lower()
    resp = _requests.get(
        f"{CIVITAI_API_BASE}/model-versions/by-hash/{sha}",
        headers=headers,
        timeout=15,
    )
    if resp.status_code == 404:
        return None
    resp.raise_for_status()
    data = resp.json()
    return _version_metadata_from_payload(data, fallback_version_id=int(data.get("id") or 0))


def fetch_latest_version_for_model(model_id: int, api_key: str = "") -> CivitAIVersionMetadata:
    """Fetch the model's latest published version. Raises on HTTP error."""
    headers = {"Authorization": f"Bearer {api_key}"} if api_key else {}
    resp = _requests.get(f"{CIVITAI_API_BASE}/models/{model_id}", headers=headers, timeout=15)
    resp.raise_for_status()
    data = resp.json()
    versions = data.get("modelVersions") or []
    if not versions:
        raise CivitAIRefError(f"model {model_id} has no published versions")
    head = versions[0]
    # /api/v1/models/<id> puts the model name + type at the OUTER level and
    # nested version objects don't carry a `model` block. Synthesize one so
    # _version_metadata_from_payload picks up the title.
    if "model" not in head:
        head = dict(head)
        head["model"] = {"name": data.get("name"), "type": data.get("type")}
    return _version_metadata_from_payload(head, fallback_version_id=int(head.get("id") or 0))


def _version_metadata_from_payload(
    data: dict[str, Any], fallback_version_id: int
) -> CivitAIVersionMetadata:
    files = [f for f in data.get("files") or [] if isinstance(f, dict)]
    primary = next((f for f in files if f.get("primary")), files[0] if files else {})
    file_names: dict[int, str] = {}
    for f in files:
        file_id, file_name = f.get("id"), f.get("name")
        if isinstance(file_id, int) and file_name:
            file_names[file_id] = str(file_name)
    model_block = data.get("model") or {}
    return CivitAIVersionMetadata(
        version_id=int(data.get("id") or fallback_version_id),
        model_id=(int(data["modelId"]) if data.get("modelId") is not None else None),
        name=data.get("name"),
        base_model=data.get("baseModel"),
        trigger_words=list(data.get("trainedWords") or []),
        primary_file_name=primary.get("name"),
        primary_file_size_kb=(
            float(primary["sizeKB"]) if primary and primary.get("sizeKB") is not None else None
        ),
        download_url=(primary.get("downloadUrl") or data.get("downloadUrl")),
        model_name=(model_block.get("name") if isinstance(model_block, dict) else None),
        model_type=(model_block.get("type") if isinstance(model_block, dict) else None),
        file_names=file_names,
    )
