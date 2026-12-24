"""Semantic embeddings from a local Ollama model (default ``bge-m3``, multilingual).

Unlike the hash backend this understands meaning: "disk ekstrüzyonu" and "IVDD"
land close together even with no shared words. Default since #101
(``VETMIND_RAG_EMBEDDING=ollama``; ``hash`` turns it off). If Ollama is not reachable
at startup the app falls back to the hash backend instead of failing, and
``EmbeddingStatus`` records why.
"""

from __future__ import annotations

import logging
import math
import os
import sys
import time
from collections import OrderedDict
from dataclasses import dataclass

import httpx

from app.rag.embeddings import EmbeddingBackend, default_embedding_backend
from app.security.model_endpoint import ModelEndpointBlocked, check_model_endpoint, client_options

log = logging.getLogger(__name__)

OLLAMA_EMBED_DEFAULT_URL = "http://localhost:11434"
OLLAMA_EMBED_DEFAULT_MODEL = "bge-m3"
EMBEDDING_APIS = ("ollama", "openai")
# Ollama answers 500 when it could not load the model (card still full of the last one); ask once more.
RETRY_WAIT_S = 2.0


class OllamaEmbeddingError(RuntimeError):
    pass


class OllamaEmbeddingBackend:
    """``/api/embed`` client with an in-process cache (corpus + repeated queries).

    ``api="openai"`` speaks the OpenAI ``/v1/embeddings`` format instead, for the same model served
    by llama.cpp's llama-server (private GPU workstation). Such a server is not Ollama, so its exact
    origin must be in ``VETMIND_TRUSTED_MODEL_ORIGINS`` or nothing is sent.
    """

    # Case-filtered retrieval floors for this backend, tuned with scripts/rag_eval.py on bge-m3.
    # Dense embeddings score unrelated text much higher than hash vectors do (~0.45–0.55),
    # so the floors are higher; OTHER/UNKNOWN regions (no region filter) need 0.60.
    case_min_cosine = 0.50
    case_relative_floor = 0.90
    case_broad_min_cosine = 0.60
    # Reference-book passages (CT/MRI atlas) on the English query: 0.64 keeps ~3 in 4 on the
    # right chapter (scripts/rag_eval.py --extra-sources, 2 Dec 2026).
    case_supplementary_min_cosine = 0.64

    def __init__(
        self,
        model: str = OLLAMA_EMBED_DEFAULT_MODEL,
        *,
        base_url: str = OLLAMA_EMBED_DEFAULT_URL,
        dim: int = 1024,
        timeout_s: float = 60.0,
        transport: httpx.BaseTransport | None = None,
        cache_size: int = 2048,
        api: str = "ollama",
    ) -> None:
        if api not in EMBEDDING_APIS:
            raise ValueError(f"unknown embedding api: {api}")
        self.api = api
        self.model = model
        self.base_url = base_url.rstrip("/")
        self.dim = dim
        self._timeout = timeout_s
        self._transport = transport
        self._cache: OrderedDict[str, list[float]] = OrderedDict()
        self._cache_size = cache_size

    @property
    def signature(self) -> str:
        return f"{self.api}-{self.model}"

    def embed(self, text: str) -> list[float]:
        return self.embed_many([text])[0]

    # Texts per /api/embed call. One call with a whole index (1,500+ chunks once the CT/MRI
    # atlas is in) runs past the timeout; small batches keep every call to a few seconds.
    BATCH_SIZE = 32

    def embed_many(self, texts: list[str]) -> list[list[float]]:
        found = {t: self._cache[t] for t in dict.fromkeys(texts) if t in self._cache}
        missing = [t for t in dict.fromkeys(texts) if t not in found]
        for i in range(0, len(missing), self.BATCH_SIZE):
            batch = missing[i : i + self.BATCH_SIZE]
            for text, vector in zip(batch, self._request(batch)):
                found[text] = vector
                self._cache[text] = vector
                if len(self._cache) > self._cache_size:
                    self._cache.popitem(last=False)
        # From ``found``, not the cache: a large call may already have evicted its first texts.
        return [found[t] for t in texts]

    def _request(self, texts: list[str]) -> list[list[float]]:
        options: dict = {}
        if self._transport is None:  # an injected transport never leaves the process (unit tests)
            try:
                route = check_model_endpoint(self.base_url, self.model, provider=self.api if self.api == "ollama" else "")
            except ModelEndpointBlocked as exc:
                raise OllamaEmbeddingError(str(exc)) from exc
            options = client_options(route.stays_inside)
        try:
            with httpx.Client(timeout=self._timeout, transport=self._transport, **options) as client:
                body = {"model": self.model, "input": texts}
                res = client.post(self._endpoint(), json=body)
                if res.status_code >= 500:
                    time.sleep(RETRY_WAIT_S)
                    res = client.post(self._endpoint(), json=body)
        except httpx.HTTPError as exc:
            raise OllamaEmbeddingError(f"Ollama embedding unavailable: {type(exc).__name__}") from exc
        if res.status_code != 200:
            # Not the body: a load error can name a path on the server, and this text is logged.
            raise OllamaEmbeddingError(f"Ollama embedding failed (HTTP {res.status_code})")
        try:
            vectors = self._vectors(res.json())
            if len(vectors) != len(texts):
                raise OllamaEmbeddingError("Ollama returned a different number of embeddings than inputs.")
            out = []
            for vec in vectors:
                norm = math.sqrt(sum(v * v for v in vec)) or 1.0
                out.append([float(v) / norm for v in vec])
        except (ValueError, TypeError, AttributeError) as exc:  # not JSON, or not embeddings (a proxy page)
            raise OllamaEmbeddingError(f"embedding reply is unreadable: {type(exc).__name__}") from exc
        self.dim = len(out[0])
        return out

    def _endpoint(self) -> str:
        if self.api == "ollama":
            return f"{self.base_url}/api/embed"
        return f"{self.base_url}/embeddings" if self.base_url.endswith("/v1") else f"{self.base_url}/v1/embeddings"

    def _vectors(self, payload: dict) -> list:
        if self.api == "ollama":
            return payload.get("embeddings") or []
        rows = payload.get("data") or []
        return [r.get("embedding") for r in sorted(rows, key=lambda r: r.get("index", 0))]


@dataclass(frozen=True)
class EmbeddingStatus:
    """What was asked for and what runs; shown on the System Status page (#101)."""

    requested: str  # "ollama" | "openai" | "hash"
    active: str  # "ollama" | "openai" | "hash"
    model: str  # "bge-m3" or the hash signature
    url: str = ""
    warning: str = ""

    @property
    def fell_back(self) -> bool:
        return self.requested != self.active

    def as_dict(self) -> dict:
        return {
            "requested": self.requested,
            "active": self.active,
            "model": self.model,
            "fell_back": self.fell_back,
            "warning": self.warning,
        }


def build_embedding_backend_with_status() -> tuple[EmbeddingBackend, EmbeddingStatus]:
    """``VETMIND_RAG_EMBEDDING=ollama`` (default, bge-m3), ``openai`` (bge-m3 behind an
    OpenAI-compatible server such as llama-server) or ``hash``; never fails app startup.

    If the server or the model is not reachable the hash backend is used and the status says why.
    """
    kind = os.getenv("VETMIND_RAG_EMBEDDING", "ollama").strip().lower()
    if kind not in EMBEDDING_APIS:
        hashed = default_embedding_backend()
        return hashed, EmbeddingStatus("hash", "hash", str(getattr(hashed, "signature", "hash")))
    model = os.getenv("VETMIND_RAG_EMBEDDING_MODEL", OLLAMA_EMBED_DEFAULT_MODEL).strip() or OLLAMA_EMBED_DEFAULT_MODEL
    url = os.getenv("VETMIND_RAG_EMBEDDING_URL", OLLAMA_EMBED_DEFAULT_URL)
    backend = OllamaEmbeddingBackend(model, base_url=url, api=kind)
    try:
        backend.embed("bağlantı testi")
    except OllamaEmbeddingError as exc:
        # stderr too: uvicorn's logging setup can swallow this module's logger.
        msg = f"RAG: {exc} — falling back to hash embeddings."
        log.warning(msg)
        print(f"WARNING: {msg}", file=sys.stderr)
        hashed = default_embedding_backend()
        hashed.is_fallback = True
        return hashed, EmbeddingStatus(
            kind, "hash", str(getattr(hashed, "signature", "hash")), url=url, warning=str(exc)
        )
    return backend, EmbeddingStatus(kind, kind, model, url=url)


def build_embedding_backend() -> EmbeddingBackend:
    return build_embedding_backend_with_status()[0]
