import json
from pathlib import Path

import httpx
import pytest

from app.rag.embedding_retriever import EmbeddingRagRetriever
from app.rag.embeddings import HashEmbeddingBackend
from app.rag.ollama_embeddings import (
    OllamaEmbeddingBackend,
    OllamaEmbeddingError,
    build_embedding_backend,
    build_embedding_backend_with_status,
)
from app.rag.relevance import RagFilter
from app.rag.vector_store import JsonVectorStore


def _fake_ollama(calls: list) -> httpx.MockTransport:
    """Deterministic 4-dim 'embeddings': thorax words -> axis 0, spine words -> axis 1."""

    def vec(text: str) -> list[float]:
        t = text.lower()
        return [
            2.0 if ("toraks" in t or "akciğer" in t or "thorax" in t) else 0.1,
            2.0 if ("disk" in t or "servikal" in t or "spinal" in t) else 0.1,
            0.1,
            0.1,
        ]

    def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content)
        calls.append(body)
        assert request.url.path == "/api/embed" and body["model"] == "bge-m3"
        return httpx.Response(200, json={"embeddings": [vec(t) for t in body["input"]]})

    return httpx.MockTransport(handler)


def test_backend_normalizes_batches_and_caches() -> None:
    calls: list = []
    backend = OllamaEmbeddingBackend(transport=_fake_ollama(calls))
    a, b = backend.embed_many(["toraks akciğer", "servikal disk"])
    assert abs(sum(x * x for x in a) - 1.0) < 1e-9 and backend.dim == 4
    assert a != b
    backend.embed("toraks akciğer")  # cached
    assert len(calls) == 1 and backend.signature == "ollama-bge-m3"


def test_large_call_is_split_into_batches_and_survives_a_small_cache() -> None:
    calls: list = []
    backend = OllamaEmbeddingBackend(transport=_fake_ollama(calls), cache_size=5)
    texts = [f"toraks metin {i}" for i in range(70)]
    vectors = backend.embed_many(texts)
    assert len(vectors) == 70
    assert [len(c["input"]) for c in calls] == [32, 32, 6]


def test_store_batches_corpus_and_retriever_uses_backend_floors() -> None:
    calls: list = []
    store = JsonVectorStore(path=None, backend=OllamaEmbeddingBackend(transport=_fake_ollama(calls)))
    store.reindex_seed(persist=False)
    # Whole corpus in a few calls of at most BATCH_SIZE texts each (no per-doc round trips).
    size = OllamaEmbeddingBackend.BATCH_SIZE
    assert len(calls) == -(-len(store) // size) and all(len(c["input"]) <= size for c in calls)
    assert sum(len(c["input"]) for c in calls) == len(store)
    retriever = EmbeddingRagRetriever(store=store)
    assert retriever._min_cosine == OllamaEmbeddingBackend.case_min_cosine
    hits = retriever.retrieve("toraks akciğer öksürük", filters=RagFilter(region="THORAX", modality="XR"))
    assert hits and all(h.source_id.startswith("kb-") for h in hits)


def test_index_switches_from_hash_to_ollama(tmp_path: Path) -> None:
    path = tmp_path / "idx.json"
    JsonVectorStore(path, backend=HashEmbeddingBackend(dim=64)).load()
    store = JsonVectorStore(path, backend=OllamaEmbeddingBackend(transport=_fake_ollama([])))
    store.load()
    assert all(len(d.vector) == 4 for d in store.documents)
    assert json.loads(path.read_text(encoding="utf-8"))["embedding"] == "ollama-bge-m3"


def test_errors_are_typed() -> None:
    down = httpx.MockTransport(lambda r: httpx.Response(404, text="model not found"))
    with pytest.raises(OllamaEmbeddingError, match="HTTP 404"):
        OllamaEmbeddingBackend(transport=down).embed("x")


@pytest.mark.parametrize(("answers", "calls"), [([500, 200], 2), ([500, 500], 2), ([404], 1)])
def test_a_server_error_is_asked_once_more(answers: list[int], calls: int, monkeypatch: pytest.MonkeyPatch) -> None:
    """Ollama answers 500 when a model could not be loaded; a moment later it often can."""
    monkeypatch.setattr("app.rag.ollama_embeddings.RETRY_WAIT_S", 0, raising=False)
    seen: list[int] = []

    def handler(_request: httpx.Request) -> httpx.Response:
        seen.append(answers[len(seen)])
        return httpx.Response(seen[-1], json={"embeddings": [[1.0, 0.0]]})

    backend = OllamaEmbeddingBackend(transport=httpx.MockTransport(handler))
    if answers[-1] == 200:
        assert backend.embed("x") == [1.0, 0.0]
    else:
        with pytest.raises(OllamaEmbeddingError, match=f"HTTP {answers[-1]}"):
            backend.embed("x")
    assert len(seen) == calls


def test_factory_defaults_to_ollama_and_falls_back_when_ollama_is_down(monkeypatch) -> None:
    # #101: bge-m3 is the default; with nothing listening the app still starts, on hash.
    monkeypatch.delenv("VETMIND_RAG_EMBEDDING", raising=False)
    monkeypatch.setenv("VETMIND_RAG_EMBEDDING_URL", "http://127.0.0.1:9")  # nothing listens here
    backend, status = build_embedding_backend_with_status()
    assert isinstance(backend, HashEmbeddingBackend)
    assert (status.requested, status.active, status.fell_back) == ("ollama", "hash", True)
    assert status.warning


def test_factory_hash_when_asked(monkeypatch) -> None:
    monkeypatch.setenv("VETMIND_RAG_EMBEDDING", "hash")
    backend, status = build_embedding_backend_with_status()
    assert isinstance(backend, HashEmbeddingBackend)
    assert (status.requested, status.active, status.fell_back, status.warning) == ("hash", "hash", False, "")
    assert isinstance(build_embedding_backend(), HashEmbeddingBackend)


def test_factory_reports_bge_m3_when_reachable(monkeypatch) -> None:
    monkeypatch.delenv("VETMIND_RAG_EMBEDDING", raising=False)
    calls: list = []
    real_init = OllamaEmbeddingBackend.__init__

    def fake_init(self, *args, **kwargs):  # noqa: ANN001, ANN202
        kwargs["transport"] = _fake_ollama(calls)
        real_init(self, *args, **kwargs)

    monkeypatch.setattr(OllamaEmbeddingBackend, "__init__", fake_init)
    backend, status = build_embedding_backend_with_status()
    assert isinstance(backend, OllamaEmbeddingBackend)
    assert status.as_dict() == {
        "requested": "ollama", "active": "ollama", "model": "bge-m3", "fell_back": False, "warning": "",
    }


def test_health_shows_embedding_and_store(client) -> None:
    body = client.get("/api/v1/health").json()
    assert body["rag_embedding"]["active"] == "hash"
    assert body["rag_embedding"]["fell_back"] is False
    assert body["rag_store"] == "memory"


def _fake_openai_embeddings(calls: list) -> httpx.MockTransport:
    """llama.cpp llama-server style /v1/embeddings (OpenAI wire format), same toy vectors."""

    def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content)
        calls.append((request.url.path, body))
        rows = [
            {"object": "embedding", "index": i, "embedding": [2.0 if "toraks" in t else 0.1, 0.1, 0.1, 0.1]}
            for i, t in enumerate(body["input"])
        ]
        return httpx.Response(200, json={"object": "list", "data": list(reversed(rows)), "model": body["model"]})

    return httpx.MockTransport(handler)


def test_openai_wire_format_embeds_in_input_order() -> None:
    # bge-m3 served by llama.cpp: same model, OpenAI /v1/embeddings instead of Ollama /api/embed.
    calls: list = []
    backend = OllamaEmbeddingBackend(
        base_url="http://gpu.example:8081/v1", api="openai", transport=_fake_openai_embeddings(calls)
    )
    a, b = backend.embed_many(["toraks", "servikal"])
    assert calls[0][0] == "/v1/embeddings" and calls[0][1] == {"model": "bge-m3", "input": ["toraks", "servikal"]}
    assert a[0] > 0.9 and b[0] < 0.6  # reply rows were reversed; vectors still follow the input order
    assert abs(sum(x * x for x in a) - 1.0) < 1e-9
    # Another signature, so an index built through Ollama is re-embedded rather than mixed.
    assert backend.signature == "openai-bge-m3"


def test_factory_openai_embeddings_need_a_trusted_origin(monkeypatch) -> None:
    # A Tailscale address is neither this machine nor public: without the operator's trust, nothing is sent.
    monkeypatch.setenv("VETMIND_RAG_EMBEDDING", "openai")
    monkeypatch.setenv("VETMIND_RAG_EMBEDDING_URL", "http://100.70.0.5:8081/v1")
    monkeypatch.delenv("VETMIND_TRUSTED_MODEL_ORIGINS", raising=False)
    backend, status = build_embedding_backend_with_status()
    assert isinstance(backend, HashEmbeddingBackend)
    assert (status.requested, status.active, status.fell_back) == ("openai", "hash", True)
    assert "VETMIND_TRUSTED_MODEL_ORIGINS" in status.warning


def test_factory_reports_openai_bge_m3_when_reachable(monkeypatch) -> None:
    monkeypatch.setenv("VETMIND_RAG_EMBEDDING", "openai")
    monkeypatch.setenv("VETMIND_RAG_EMBEDDING_URL", "http://100.70.0.5:8081/v1")
    calls: list = []
    real_init = OllamaEmbeddingBackend.__init__

    def fake_init(self, *args, **kwargs):  # noqa: ANN001, ANN202
        kwargs["transport"] = _fake_openai_embeddings(calls)
        real_init(self, *args, **kwargs)

    monkeypatch.setattr(OllamaEmbeddingBackend, "__init__", fake_init)
    backend, status = build_embedding_backend_with_status()
    assert isinstance(backend, OllamaEmbeddingBackend) and backend.signature == "openai-bge-m3"
    assert status.as_dict() == {
        "requested": "openai", "active": "openai", "model": "bge-m3", "fell_back": False, "warning": "",
    }
