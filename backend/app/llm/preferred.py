"""Report LLM on a preferred private server, with the configured provider as fallback.

``VETMIND_LLM_PREFERRED_ENDPOINT`` / ``_MODEL_ID`` name an OpenAI-compatible server (llama.cpp's
llama-server on the GPU workstation). It is used while its check passes: trusted origin, healthy,
and a small JSON-schema answer without thinking. When it is not ready, fails or times out, the
provider from ``VETMIND_LLM_PROVIDER`` writes the draft, so report generation keeps working.
The draft's ``generation.provider_id`` / ``model_id`` say which model wrote it.
"""

from __future__ import annotations

import json
import logging
from dataclasses import replace
from typing import Any

import httpx

from app.llm.health_gate import HealthGate
from app.llm.interfaces import LLMErrorKind, LLMProvider, LLMProviderError, LLMRequest, LLMResponse
from app.security.model_endpoint import check_model_endpoint, client_options
from app.settings import Settings

log = logging.getLogger(__name__)

# Server-side failures: stop using the server until the next check.
_SERVER_DOWN = {LLMErrorKind.UNAVAILABLE, LLMErrorKind.TIMEOUT, LLMErrorKind.CONFIG}
_PROBE_SCHEMA = {
    "type": "object",
    "properties": {"ok": {"type": "boolean"}},
    "required": ["ok"],
    "additionalProperties": False,
}


def check_chat_server(
    base_url: str, model: str, *, timeout_s: float = 30.0, transport: httpx.BaseTransport | None = None
) -> None:
    """Raises unless the server is trusted, healthy and answers JSON with thinking off."""
    base = base_url.rstrip("/")
    root = base.removesuffix("/v1")
    options: dict[str, Any] = {}
    if transport is None:  # an injected transport never leaves the process (unit tests)
        route = check_model_endpoint(base, model)  # ModelEndpointBlocked unless local or trusted
        if not route.stays_inside:
            raise RuntimeError(f"preferred LLM server is not private: {route.kind}")
        options = client_options(True)
    timeout = httpx.Timeout(timeout_s, connect=5.0)
    with httpx.Client(timeout=timeout, transport=transport, follow_redirects=False, **options) as client:
        health = client.get(f"{root}/health")
        if health.status_code != 200 or (health.json() or {}).get("status") != "ok":
            raise RuntimeError(f"health: HTTP {health.status_code} {health.text[:80]}")
        res = client.post(
            f"{base}/chat/completions",
            json={
                "model": model,
                "messages": [{"role": "user", "content": 'Answer with {"ok": true}.'}],
                "max_tokens": 32,
                "temperature": 0,
                "response_format": {
                    "type": "json_schema",
                    "json_schema": {"name": "probe", "strict": True, "schema": _PROBE_SCHEMA},
                },
            },
        )
    if res.status_code != 200:
        raise RuntimeError(f"probe: HTTP {res.status_code} {res.text[:120]}")
    message = (res.json().get("choices") or [{}])[0].get("message") or {}
    content = str(message.get("content") or "")
    if "<think>" in content or str(message.get("reasoning_content") or "").strip():
        raise RuntimeError("thinking is on: the server must run with --reasoning-budget 0")
    try:
        ok = json.loads(content).get("ok")
    except (ValueError, AttributeError) as exc:
        raise RuntimeError(f"probe answer is not JSON: {content[:80]!r}") from exc
    if ok is not True:
        raise RuntimeError(f"probe JSON has no ok=true: {content[:80]!r}")


class PreferredLLMProvider:
    """The preferred provider while its gate is open, else (and on failure) the fallback."""

    def __init__(
        self, preferred: LLMProvider, fallback: LLMProvider, gate: HealthGate, *, fallback_is_real: bool = True
    ) -> None:
        self.preferred = preferred
        self.fallback = fallback
        self.gate = gate
        # A mock/stub fallback never stands in for a real model that just failed (gateway rule).
        self._fallback_is_real = fallback_is_real

    @property
    def _active(self) -> LLMProvider:
        return self.preferred if self.gate.is_ready else self.fallback

    @property
    def provider_id(self) -> str:
        return self._active.provider_id

    @property
    def model_id(self) -> str:
        return self._active.model_id

    @property
    def model_version(self) -> str:
        return self._active.model_version

    def generate(self, request: LLMRequest) -> LLMResponse:
        if self.gate.ready():
            try:
                return self.preferred.generate(request)
            except LLMProviderError as exc:
                if exc.kind in _SERVER_DOWN:
                    self.gate.mark_down(f"{exc.kind.value}: {exc}")
                if not self._fallback_is_real:
                    raise
                log.warning("Preferred LLM failed (%s); this draft uses the fallback.", exc.kind.value)
        return self.fallback.generate(request)


def build_preferred_llm(settings: Settings, fallback: LLMProvider) -> PreferredLLMProvider | None:
    """None when no preferred server is configured."""
    endpoint = (settings.llm_preferred_endpoint or "").strip()
    model = settings.llm_preferred_model_id.strip()
    if not endpoint or not model:
        return None
    from app.llm.factory import build_llm_provider

    tuned = replace(
        settings,
        llm_provider="openai-compatible",
        llm_endpoint=endpoint,
        llm_model_id=model,
        llm_provider_id="openai-compatible",
        llm_model_version="0.1.0",
        llm_api_key=None,
        llm_fallback_model_ids=(),
        llm_timeout_s=settings.llm_preferred_timeout_s,
        llm_context_tokens=settings.llm_preferred_context_tokens,
        llm_reasoning_effort=None,  # thinking is switched off on the server (--reasoning-budget 0)
        llm_verifier_model_id=None,
    )
    preferred = build_llm_provider(tuned)
    gate = HealthGate("LLM", lambda: check_chat_server(endpoint, model), recheck_s=settings.preferred_recheck_s)
    real = (settings.llm_provider or "mock").strip().lower() not in {"mock", "mock-llm", "stub", "stub-llm", "deterministic"}
    return PreferredLLMProvider(preferred, fallback, gate, fallback_is_real=real)
