"""RAG with bge-m3 from a preferred private server, and the configured embeddings as fallback.

``VETMIND_RAG_EMBEDDING_PREFERRED_URL`` names an OpenAI-compatible ``/v1/embeddings`` server
(llama.cpp's llama-server). It is used only while its check passes: trusted origin, healthy, and
its vectors for the reference texts match the ones Ollama's bge-m3 produced (the vectors the
retrieval floors were tuned on). Same weights alone do not guarantee that.

The persisted index keeps the fallback embeddings, so uploads and restarts never mix two kinds
of vectors. Retrieval uses an in-memory copy of the same documents embedded with bge-m3, built
in the background once the server is ready and rebuilt when the documents change (the
embedding cache makes that cheap). Any embedding failure, and an empty bge-m3 answer, is
answered from the fallback.
"""

from __future__ import annotations

import json
import logging
import math
import threading
from dataclasses import replace
from functools import lru_cache
from pathlib import Path
from typing import Any

import httpx

from app.llm.health_gate import HealthGate
from app.rag.embedding_retriever import EmbeddingRagRetriever
from app.rag.ollama_embeddings import OllamaEmbeddingBackend, OllamaEmbeddingError
from app.rag.vector_store import IndexedDoc, JsonVectorStore, VectorStore
from app.security.model_endpoint import check_model_endpoint, client_options

log = logging.getLogger(__name__)

REFERENCE_PATH = Path(__file__).resolve().parent / "data" / "bge_m3_reference.json"
# Same text, same model: directions must agree almost exactly (fp16 vs. fp32 rounding only).
MIN_REFERENCE_COSINE = 0.999


@lru_cache(maxsize=1)
def load_reference() -> dict[str, Any]:
    return json.loads(REFERENCE_PATH.read_text(encoding="utf-8"))


def _cosine(a: list[float], b: list[float]) -> float:
    dot = sum(x * y for x, y in zip(a, b))
    na, nb = math.sqrt(sum(x * x for x in a)), math.sqrt(sum(y * y for y in b))
    return dot / (na * nb) if na and nb else 0.0


def check_embedding_server(
    base_url: str, model: str, *, timeout_s: float = 30.0, transport: httpx.BaseTransport | None = None
) -> None:
    """Raises unless the server is trusted, healthy and reproduces the reference vectors."""
    base = base_url.rstrip("/")
    if transport is None:
        route = check_model_endpoint(base, model)  # ModelEndpointBlocked unless local or trusted
        if not route.stays_inside:
            raise RuntimeError(f"preferred embedding server is not private: {route.kind}")
    options: dict[str, Any] = {} if transport is not None else client_options(True)
    with httpx.Client(timeout=httpx.Timeout(timeout_s, connect=5.0), transport=transport,
                      follow_redirects=False, **options) as client:
        health = client.get(f"{base.removesuffix('/v1')}/health")
    if health.status_code != 200 or (health.json() or {}).get("status") != "ok":
        raise RuntimeError(f"health: HTTP {health.status_code} {health.text[:80]}")
    items = load_reference()["items"]
    probe = OllamaEmbeddingBackend(model, base_url=base, api="openai", transport=transport, timeout_s=timeout_s)
    got = probe.embed_many([item["text"] for item in items])
    worst = min(_cosine(item["vector"], vec) for item, vec in zip(items, got))
    if worst < MIN_REFERENCE_COSINE:
        raise RuntimeError(f"vectors differ from Ollama's bge-m3: lowest cosine {worst:.6f} < {MIN_REFERENCE_COSINE}")


class _MirrorStore(JsonVectorStore):
    """In-memory copy of another store's documents, embedded with this store's backend."""

    def __init__(self, source: VectorStore, backend: OllamaEmbeddingBackend) -> None:
        super().__init__(path=None, backend=backend)
        self._source = source

    def _read(self) -> tuple[list[IndexedDoc], str] | None:
        # Copies: re-embedding assigns new vectors and must not touch the source's documents.
        return [replace(doc) for doc in self._source.documents], "mirror"


def _corpus_key(docs: list[IndexedDoc]) -> int:
    return hash(tuple(
        (d.source_id, d.title, d.section, d.passage, d.context, d.approved, tuple(d.regions), tuple(d.species))
        for d in docs
    ))


class PreferredRagRetriever:
    """Drop-in for ``EmbeddingRagRetriever``: the bge-m3 copy while the gate is open, else the fallback."""

    def __init__(
        self,
        fallback: EmbeddingRagRetriever,
        backend: OllamaEmbeddingBackend,
        gate: HealthGate,
        *,
        background: bool = True,
    ) -> None:
        self.fallback = fallback
        self.gate = gate
        self._backend = backend
        self._background = background
        self._lock = threading.Lock()
        self._dense: EmbeddingRagRetriever | None = None
        self._dense_key: int | None = None
        self._building = False
        self._in_use = False

    @property
    def store(self) -> VectorStore:
        """The persisted store (fallback embeddings): uploads, reindex and cards go here."""
        return self.fallback.store

    @property
    def method(self) -> str:
        return "openai_embedding_cosine" if self._in_use else self.fallback.method

    def _build(self, key: int) -> None:
        try:
            store = _MirrorStore(self.fallback.store, self._backend)
            store.load()
            dense = EmbeddingRagRetriever(store=store)
            with self._lock:
                self._dense, self._dense_key = dense, key
            log.warning("RAG: bge-m3 copy ready (%d documents).", len(store))
        except Exception as exc:  # noqa: BLE001 - any failure: stay on the fallback until the next check
            self.gate.mark_down(f"embedding copy: {type(exc).__name__}: {exc}")
        finally:
            with self._lock:
                self._building = False

    def _current(self) -> EmbeddingRagRetriever | None:
        if not self.gate.ready():
            return None
        key = _corpus_key(self.fallback.store.documents)
        with self._lock:
            if self._dense is not None and self._dense_key == key:
                return self._dense
            start = not self._building
            self._building = self._building or start
        if start:
            if self._background:
                threading.Thread(target=self._build, args=(key,), name="rag-bge-m3-copy", daemon=True).start()
            else:
                self._build(key)
        with self._lock:
            return self._dense if self._dense_key == key else None

    def _answer(self, name: str, *args: Any, **kwargs: Any) -> tuple[Any, bool]:
        """The answer and whether the bge-m3 copy answered (an empty answer counts: the book
        was searched). False when the copy was not ready or failed during this call."""
        dense = self._current()
        if dense is not None:
            try:
                result = getattr(dense, name)(*args, **kwargs)
            except OllamaEmbeddingError as exc:
                self.gate.mark_down(f"embedding: {exc}")
            else:
                # bge-m3's stricter floors can leave nothing where the fallback still finds the
                # passages; an empty answer is not a server failure, so the gate stays open.
                if result:
                    self._in_use = True
                    return result, True
                self._in_use = False
                return getattr(self.fallback, name)(*args, **kwargs), True
        self._in_use = False
        return getattr(self.fallback, name)(*args, **kwargs), False

    def _run(self, name: str, *args: Any, **kwargs: Any) -> Any:
        return self._answer(name, *args, **kwargs)[0]

    def retrieve(self, *args: Any, **kwargs: Any) -> Any:
        return self._run("retrieve", *args, **kwargs)

    def retrieve_with_mode(self, *args: Any, **kwargs: Any) -> tuple[Any, bool]:
        """``retrieve`` plus whether the search was limited, decided by this call alone (never
        shared state), so two analyses at once each get their own answer. Limited: the hash
        fallback answered without the copy (server down, or failing during this call) while
        the store holds the reference book."""
        result, dense_answered = self._answer("retrieve", *args, **kwargs)
        return result, (not dense_answered) and self.fallback.misses_book()

    def search(self, *args: Any, **kwargs: Any) -> Any:
        return self._run("search", *args, **kwargs)

    def reindex(self) -> int:
        count = self.fallback.reindex()
        with self._lock:
            self._dense_key = None  # rebuild the copy from the new index
        return count


def build_preferred_rag(settings: Any, fallback: EmbeddingRagRetriever) -> PreferredRagRetriever | None:
    url = (getattr(settings, "rag_embedding_preferred_url", None) or "").strip()
    if not url:
        return None
    model = "bge-m3"
    backend = OllamaEmbeddingBackend(model, base_url=url, api="openai", cache_size=100_000)
    gate = HealthGate("embedding", lambda: check_embedding_server(url, model), recheck_s=settings.preferred_recheck_s)
    return PreferredRagRetriever(fallback, backend, gate)
