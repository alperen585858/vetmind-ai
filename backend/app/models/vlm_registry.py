"""Several image-reading models (VLMs), each with its own settings and its own privacy check.

``VETMIND_VLM_MODELS`` is a JSON list. Each entry becomes one adapter with its own id; the router
runs every one that fits the case, one after another, and each run is stored apart (model runs).

    VETMIND_VLM_MODELS='[
      {"id": "vlm-qwen3-vl-4b", "provider": "ollama", "model": "qwen3-vl:4b-instruct"},
      {"id": "vlm-medgemma-1-5", "provider": "ollama", "model": "medgemma1.5:4b", "timeout_s": 300}
    ]'

Fields: ``id`` (required, unique), ``provider`` (ollama | openai | gemini | openai-compatible ...),
``model`` (required), ``endpoint`` (default per provider), ``api_key_env`` (name of the environment
variable holding the key: a key itself is never written in this setting), ``fallbacks``,
``timeout_s``, ``max_images``, ``max_total_frames``, ``priority``.

Without it, the single-model settings (``VETMIND_VLM_MODEL_ID`` ...) work as before. Both need
``VETMIND_VLM_ENABLED=1``. A bad entry stops start-up with a message: a half-read list is worse.
"""

from __future__ import annotations

import json
import os
import re
from dataclasses import dataclass, field
from typing import Any

MAX_VLM_MODELS = 6
_ID = re.compile(r"^[a-z0-9][a-z0-9._-]{1,63}$")
_KEYS = {"id", "provider", "model", "endpoint", "api_key_env", "fallbacks", "timeout_s", "max_images",
         "max_total_frames", "priority"}
_MOCK_PROVIDERS = {"mock", "stub", "mock-llm", "stub-llm", "deterministic", ""}


class VlmConfigError(ValueError):
    """VETMIND_VLM_MODELS cannot be used as written."""


@dataclass(frozen=True)
class VlmModelConfig:
    id: str
    provider: str
    model: str
    endpoint: str | None = None
    api_key_env: str | None = None
    fallbacks: tuple[str, ...] = field(default_factory=tuple)
    timeout_s: float = 180.0
    max_images: int = 6
    max_total_frames: int = 128
    priority: int = 1

    def api_key(self) -> str | None:
        return (os.getenv(self.api_key_env) or None) if self.api_key_env else None


def _num(entry: dict[str, Any], key: str, default: float, lo: float, hi: float, kind: type) -> Any:
    raw = entry.get(key, default)
    if isinstance(raw, bool) or not isinstance(raw, (int, float)):
        raise VlmConfigError(f"VETMIND_VLM_MODELS: '{key}' must be a number ({entry.get('id')}).")
    return kind(max(lo, min(hi, raw)))


def parse_vlm_models(raw: str | None, *, reserved_ids: set[str] | frozenset[str] = frozenset()) -> tuple[VlmModelConfig, ...]:
    """Empty or unset → () (single-model settings apply). Anything malformed raises."""
    if not raw or not raw.strip():
        return ()
    try:
        data = json.loads(raw)
    except json.JSONDecodeError as exc:
        raise VlmConfigError(f"VETMIND_VLM_MODELS is not valid JSON: {exc.msg}.") from exc
    if not isinstance(data, list) or not data:
        raise VlmConfigError("VETMIND_VLM_MODELS must be a non-empty JSON list.")
    if len(data) > MAX_VLM_MODELS:
        raise VlmConfigError(f"VETMIND_VLM_MODELS: at most {MAX_VLM_MODELS} models.")
    out: list[VlmModelConfig] = []
    seen: set[str] = set()
    for entry in data:
        if not isinstance(entry, dict):
            raise VlmConfigError("VETMIND_VLM_MODELS: every entry must be an object.")
        unknown = set(entry) - _KEYS
        if "api_key" in entry or "key" in entry:
            raise VlmConfigError("VETMIND_VLM_MODELS: put the key in an environment variable and name it in 'api_key_env'.")
        if unknown:
            raise VlmConfigError(f"VETMIND_VLM_MODELS: unknown field(s) {sorted(unknown)}.")
        model_id = str(entry.get("id") or "").strip()
        if not _ID.match(model_id):
            raise VlmConfigError(f"VETMIND_VLM_MODELS: id {model_id!r} must be 2–64 lowercase letters, digits, '.', '_', '-'.")
        if model_id in seen or model_id in reserved_ids:
            raise VlmConfigError(f"VETMIND_VLM_MODELS: id {model_id!r} is used twice or by another model.")
        seen.add(model_id)
        provider = str(entry.get("provider") or "").strip().lower()
        if provider in _MOCK_PROVIDERS:
            raise VlmConfigError(f"VETMIND_VLM_MODELS: {model_id} needs a real provider, not {provider or 'empty'}.")
        model = str(entry.get("model") or "").strip()
        if not model:
            raise VlmConfigError(f"VETMIND_VLM_MODELS: {model_id} has no 'model'.")
        endpoint = str(entry.get("endpoint") or "").strip() or None
        if endpoint and not endpoint.startswith(("http://", "https://")):
            raise VlmConfigError(f"VETMIND_VLM_MODELS: {model_id} endpoint must be http(s).")
        fallbacks = entry.get("fallbacks", [])
        if not isinstance(fallbacks, list) or not all(isinstance(f, str) for f in fallbacks):
            raise VlmConfigError(f"VETMIND_VLM_MODELS: {model_id} 'fallbacks' must be a list of model names.")
        key_env = entry.get("api_key_env")
        if key_env is not None and not (isinstance(key_env, str) and re.fullmatch(r"[A-Z][A-Z0-9_]{1,63}", key_env)):
            raise VlmConfigError(f"VETMIND_VLM_MODELS: {model_id} 'api_key_env' must be an environment variable name.")
        out.append(VlmModelConfig(
            id=model_id, provider=provider, model=model, endpoint=endpoint, api_key_env=key_env,
            fallbacks=tuple(f.strip() for f in fallbacks if f.strip()),
            timeout_s=_num(entry, "timeout_s", 180.0, 5.0, 3600.0, float),
            max_images=_num(entry, "max_images", 6, 1, 12, int),
            max_total_frames=_num(entry, "max_total_frames", 128, 1, 1000, int),
            priority=_num(entry, "priority", 1, 0, 1000, int),
        ))
    return tuple(out)
