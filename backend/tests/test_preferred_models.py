"""Preferred private model servers (llama.cpp on the GPU workstation) with automatic fallback.

The preferred servers are used only while their health + compatibility checks pass; anything
else (not reachable, not trusted, thinking left on, other vectors) keeps the existing providers.
"""

from __future__ import annotations

import json

import httpx
import pytest

from app.llm.health_gate import HealthGate
from app.llm.interfaces import (
    LLMConfigError,
    LLMMalformedResponseError,
    LLMTimeoutError,
    LLMUnavailableError,
)
from app.llm.preferred import PreferredLLMProvider, check_chat_server
from app.rag.embedding_retriever import EmbeddingRagRetriever
from app.rag.ollama_embeddings import OllamaEmbeddingBackend, OllamaEmbeddingError
from app.rag.preferred import PreferredRagRetriever, check_embedding_server, load_reference
from app.rag.relevance import RagFilter
from app.rag.vector_store import JsonVectorStore
from app.security.model_endpoint import ModelEndpointBlocked


class Clock:
    def __init__(self) -> None:
        self.now = 1000.0

    def __call__(self) -> float:
        return self.now


class FakeProvider:
    def __init__(self, name: str, error: Exception | None = None) -> None:
        self.provider_id = name
        self.model_id = f"{name}-model"
        self.model_version = "1"
        self.calls = 0
        self.error = error

    def generate(self, request):  # noqa: ANN001, ANN201
        self.calls += 1
        if self.error is not None:
            raise self.error
        return self.provider_id


def _gate(ok: list[bool], clock: Clock, recheck_s: float = 60.0) -> HealthGate:
    def check() -> None:
        if not ok[0]:
            raise RuntimeError("server not ready")

    return HealthGate("test", check, recheck_s=recheck_s, clock=clock)


# --- health gate -------------------------------------------------------------------------------


def test_gate_checks_at_most_once_per_interval_and_remembers_why() -> None:
    clock, ok, calls = Clock(), [False], []

    def check() -> None:
        calls.append(1)
        if not ok[0]:
            raise RuntimeError("downloading")

    gate = HealthGate("chat", check, recheck_s=60, clock=clock)
    assert gate.ready() is False and calls == []  # requests never run the check
    assert gate.refresh() is False and gate.refresh() is False
    assert len(calls) == 1 and "downloading" in gate.status()["reason"]
    ok[0] = True
    clock.now += 61
    assert gate.refresh() is True and gate.status() == {"name": "chat", "ready": True, "reason": ""}
    gate.mark_down("LLM provider unavailable")
    assert gate.refresh() is False  # no new check before the interval
    clock.now += 61
    assert gate.refresh() is True and gate.ready() is True


# --- report LLM --------------------------------------------------------------------------------


def test_llm_uses_fallback_until_preferred_is_ready_then_switches_by_itself() -> None:
    clock, ok = Clock(), [False]
    preferred, fallback = FakeProvider("qwen"), FakeProvider("gemini")
    llm = PreferredLLMProvider(preferred, fallback, _gate(ok, clock))
    llm.gate.refresh()
    assert llm.generate(object()) == "gemini" and preferred.calls == 0
    ok[0] = True  # downloads done, server healthy
    clock.now += 61
    llm.gate.refresh()  # the container's watcher does this
    assert llm.generate(object()) == "qwen"
    assert llm.provider_id == "qwen" and llm.model_id == "qwen-model"


@pytest.mark.parametrize(
    "error",
    [LLMUnavailableError("connection refused"), LLMTimeoutError(), LLMConfigError("origin not trusted")],
)
def test_llm_falls_back_when_preferred_fails_and_stops_trying_it(error: Exception) -> None:
    clock, ok = Clock(), [True]
    preferred, fallback = FakeProvider("qwen", error=error), FakeProvider("gemini")
    llm = PreferredLLMProvider(preferred, fallback, _gate(ok, clock))
    llm.gate.refresh()
    assert llm.generate(object()) == "gemini" and preferred.calls == 1
    llm.gate.refresh()
    assert llm.generate(object()) == "gemini" and preferred.calls == 1  # marked down until the recheck


def test_llm_malformed_answer_falls_back_for_that_request_only() -> None:
    clock, ok = Clock(), [True]
    preferred, fallback = FakeProvider("qwen", error=LLMMalformedResponseError()), FakeProvider("gemini")
    llm = PreferredLLMProvider(preferred, fallback, _gate(ok, clock))
    llm.gate.refresh()
    assert llm.generate(object()) == "gemini"
    llm.generate(object())
    assert preferred.calls == 2  # still preferred: the server is up, one answer was bad


def test_llm_never_answers_a_real_model_failure_with_a_mock_draft() -> None:
    clock, ok = Clock(), [True]
    preferred, mock = FakeProvider("qwen", error=LLMUnavailableError()), FakeProvider("mock")
    llm = PreferredLLMProvider(preferred, mock, _gate(ok, clock), fallback_is_real=False)
    llm.gate.refresh()
    with pytest.raises(LLMUnavailableError):
        llm.generate(object())
    assert mock.calls == 0
    assert llm.generate(object()) == "mock"  # not ready: the configured provider, as without a preferred server


def _chat_server(content: str, *, health: str = "ok", reasoning: str = "") -> httpx.MockTransport:
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/health":
            return httpx.Response(200 if health == "ok" else 503, json={"status": health})
        assert request.url.path == "/v1/chat/completions"
        body = json.loads(request.content)
        assert body["model"] == "qwen3-8b" and body["response_format"]["type"] == "json_schema"
        message = {"role": "assistant", "content": content, "reasoning_content": reasoning}
        return httpx.Response(200, json={"choices": [{"message": message}]})

    return httpx.MockTransport(handler)


def test_chat_check_passes_for_json_without_thinking() -> None:
    check_chat_server("http://gpu.example:8080/v1", "qwen3-8b", transport=_chat_server('{"ok": true}'))


@pytest.mark.parametrize(
    ("server", "why"),
    [
        (_chat_server('{"ok": true}', health="loading model"), "health"),
        (_chat_server('<think>hmm</think>{"ok": true}'), "thinking"),
        (_chat_server('{"ok": true}', reasoning="Let me think"), "thinking"),
        (_chat_server("not json"), "JSON"),
    ],
)
def test_chat_check_refuses_unhealthy_thinking_or_free_text(server: httpx.MockTransport, why: str) -> None:
    with pytest.raises(RuntimeError, match=why):
        check_chat_server("http://gpu.example:8080/v1", "qwen3-8b", transport=server)


def test_chat_check_refuses_an_untrusted_private_address_without_sending(monkeypatch) -> None:
    monkeypatch.delenv("VETMIND_TRUSTED_MODEL_ORIGINS", raising=False)
    with pytest.raises(ModelEndpointBlocked):
        check_chat_server("http://100.70.0.5:8080/v1", "qwen3-8b")


# --- RAG embeddings ----------------------------------------------------------------------------


def _embedding_server(
    *, flip: bool = False, down: list[bool] | None = None, garbled: list[bool] | None = None
) -> httpx.MockTransport:
    """Returns the reference vectors for reference texts, toy vectors otherwise."""
    ref = {item["text"]: item["vector"] for item in load_reference()["items"]}

    def vec(text: str) -> list[float]:
        if text in ref:
            v = ref[text]
            return [-x for x in v] if flip else v
        t = text.lower()
        base = [0.0] * 1024
        if "uzakvektör" in t:  # a query no document resembles: every dense score is 0
            base[3] = 1.0
            return base
        base[0] = 2.0 if ("toraks" in t or "thorax" in t or "akciğer" in t) else 0.1
        base[1] = 2.0 if ("disk" in t or "spinal" in t or "servikal" in t) else 0.1
        base[2] = 0.1
        return base

    def handler(request: httpx.Request) -> httpx.Response:
        if down and down[0]:
            raise httpx.ConnectError("server gone")
        if request.url.path == "/health":
            return httpx.Response(200, json={"status": "ok"})
        if garbled and garbled[0]:  # e.g. a proxy answering 200 with its own page
            return httpx.Response(200, text="<html>Proxy login</html>")
        body = json.loads(request.content)
        rows = [{"index": i, "embedding": vec(t)} for i, t in enumerate(body["input"])]
        return httpx.Response(200, json={"data": rows})

    return httpx.MockTransport(handler)


def test_embedding_check_compares_with_ollama_reference_vectors() -> None:
    check_embedding_server("http://gpu.example:8081/v1", "bge-m3", transport=_embedding_server())
    with pytest.raises(RuntimeError, match="cosine"):
        check_embedding_server("http://gpu.example:8081/v1", "bge-m3", transport=_embedding_server(flip=True))


def _fallback_retriever() -> EmbeddingRagRetriever:
    store = JsonVectorStore(path=None)  # hash embeddings, like today's fallback
    store.reindex_seed(persist=False)
    return EmbeddingRagRetriever(store=store)


def _preferred_rag(ok: list[bool], clock: Clock, transport: httpx.MockTransport) -> PreferredRagRetriever:
    backend = OllamaEmbeddingBackend(
        "bge-m3", base_url="http://gpu.example:8081/v1", api="openai", transport=transport, cache_size=10_000
    )
    rag = PreferredRagRetriever(_fallback_retriever(), backend, _gate(ok, clock), background=False)
    rag.gate.refresh()
    return rag


def test_rag_uses_fallback_until_ready_then_bge_m3_copy_without_touching_the_store() -> None:
    clock, ok = Clock(), [False]
    rag = _preferred_rag(ok, clock, _embedding_server())
    fallback_sig = rag.store.backend.signature
    rag.retrieve("toraks akciğer", top_k=3)
    assert rag.method == "hash_embedding_cosine"
    ok[0] = True
    clock.now += 61
    rag.gate.refresh()
    hits = rag.retrieve("toraks akciğer", top_k=3)
    assert rag.method == "openai_embedding_cosine"
    assert isinstance(hits, list)
    # Uploads and the persisted index keep the fallback embeddings.
    assert rag.store.backend.signature == fallback_sig


def test_rag_falls_back_when_the_embedding_server_goes_away() -> None:
    clock, ok, down = Clock(), [True], [False]
    rag = _preferred_rag(ok, clock, _embedding_server(down=down))
    rag.retrieve("servikal disk", top_k=3, filters=RagFilter(region="CERVICAL"))
    assert rag.method == "openai_embedding_cosine"
    down[0] = True
    hits = rag.retrieve("lomber disk hernisi", top_k=3, filters=RagFilter(region="THORACOLUMBAR"))
    assert rag.method == "hash_embedding_cosine" and isinstance(hits, list)


def test_rag_answers_from_the_fallback_when_the_bge_m3_copy_finds_nothing() -> None:
    # A case draft once got no passages: bge-m3's floors left nothing, and an empty answer
    # was returned as is although the fallback finds the matching passages.
    clock, ok = Clock(), [True]
    rag = _preferred_rag(ok, clock, _embedding_server())
    query, flt = "toraks akciğer metastaz nodül uzakvektör", RagFilter(region="THORAX")
    expected = rag.fallback.retrieve(query, top_k=3, filters=flt)
    assert expected, "the fallback must find the thorax passage for this test to mean anything"
    hits = rag.retrieve(query, top_k=3, filters=flt)
    assert [h.source_id for h in hits] == [h.source_id for h in expected]
    assert rag.method == "hash_embedding_cosine"
    # The server stays in use for the next query: an empty answer is not a failure.
    assert rag.gate.ready() is True
    rag.retrieve("toraks akciğer", top_k=3, filters=flt)
    assert rag.method == "openai_embedding_cosine"


def test_rag_copy_follows_new_documents() -> None:
    clock, ok = Clock(), [True]
    rag = _preferred_rag(ok, clock, _embedding_server())
    rag.retrieve("toraks", top_k=3)
    rag.store.add_document(
        source_id="custom-thorax-1", title="Toraks notu", section="Akciğer",
        passage="Toraks akciğer nodülleri metastaz lehine değerlendirilebilir.",
        keywords=["toraks"], approved=True, persist=False,
    )
    hits = rag.search("toraks akciğer nodül", top_k=10)
    assert any(h.source_id == "custom-thorax-1" for h in hits)


def test_rag_copy_that_cannot_be_built_marks_the_server_down() -> None:
    clock, ok = Clock(), [True]

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json={"data": [{"index": 0, "embedding": "not a vector"}]})

    rag = _preferred_rag(ok, clock, httpx.MockTransport(handler))
    hits = rag.retrieve("toraks", top_k=3)
    assert isinstance(hits, list) and rag.method == "hash_embedding_cosine"
    assert rag.gate.ready() is False and "embedding copy" in str(rag.gate.status()["reason"])


@pytest.mark.parametrize(
    "reply",
    [
        httpx.Response(200, text="<html>Proxy login</html>"),
        httpx.Response(200, json={"data": [{"index": 0, "embedding": None}]}),
        httpx.Response(200, json=["not", "an", "object"]),
    ],
    ids=["html", "null-vector", "wrong-shape"],
)
def test_an_unreadable_embedding_reply_is_an_embedding_error(reply: httpx.Response) -> None:
    backend = OllamaEmbeddingBackend(
        "bge-m3", base_url="http://gpu.example:8081/v1", api="openai", transport=httpx.MockTransport(lambda r: reply)
    )
    with pytest.raises(OllamaEmbeddingError):
        backend.embed_many(["toraks"])


def test_rag_falls_back_when_the_server_answers_something_that_is_not_embeddings() -> None:
    clock, ok, garbled = Clock(), [True], [False]
    rag = _preferred_rag(ok, clock, _embedding_server(garbled=garbled))
    rag.retrieve("servikal disk", top_k=3)
    assert rag.method == "openai_embedding_cosine"
    garbled[0] = True
    hits = rag.retrieve("lomber disk hernisi", top_k=3)
    assert rag.method == "hash_embedding_cosine" and isinstance(hits, list)
    assert rag.gate.ready() is False


def test_rag_search_names_the_embedding_that_answered(client, container) -> None:  # noqa: ANN001
    clock, ok = Clock(), [True]
    container.rag = _preferred_rag(ok, clock, _embedding_server())
    body = client.get("/api/v1/rag/search", params={"q": "toraks akciğer", "top_k": 3}).json()
    assert body["method"] == "openai_embedding_cosine"
    ok[0] = False
    container.rag.gate.mark_down("server gone")
    body = client.get("/api/v1/rag/search", params={"q": "toraks akciğer", "top_k": 3}).json()
    assert body["method"] == "hash_embedding_cosine"
