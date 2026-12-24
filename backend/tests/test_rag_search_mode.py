"""The draft records whether the knowledge-base search was limited (reference book unreadable).

A case got no sources while the bge-m3 server was down: the hash fallback cannot read the
English reference book, which is most of the knowledge base. The sources box now says so,
instead of only "no source used".
"""

from __future__ import annotations

import logging

import httpx
import pytest

from app.llm.gateway import LLMGateway
from app.llm.mock_provider import MockLLMProvider
from app.models.mock_vision import MockBrainMriModel
from app.rag.embedding_retriever import EmbeddingRagRetriever
from app.rag.ollama_embeddings import OllamaEmbeddingBackend
from app.rag.relevance import RagFilter
from app.rag.vector_store import JsonVectorStore
from tests.test_llm_chat_providers import _case
from tests.test_preferred_models import Clock, _embedding_server, _preferred_rag

_BRAIN = RagFilter(region="BRAIN", species="canine", modality="MR")


def _store(*, with_book: bool) -> JsonVectorStore:
    store = JsonVectorStore(path=None)  # hash embeddings, like the fallback
    store.reindex_seed(persist=False)
    if with_book:
        store.add_document(
            source_id="atlas-ctmri-2.1-fig4", title="CT/MRI Atlas · Hydrocephalus", section="2.1",
            passage="Lateral ventricles are enlarged in hydrocephalus.", regions=["BRAIN"], persist=False,
        )
    return store


def test_the_hash_search_is_limited_only_when_a_book_it_cannot_read_is_there() -> None:
    query = "köpek MR beyin lateral ventrikül genişleme"
    _, limited = EmbeddingRagRetriever(store=_store(with_book=True)).retrieve_with_mode(query, filters=_BRAIN)
    assert limited is True
    _, limited = EmbeddingRagRetriever(store=_store(with_book=False)).retrieve_with_mode(query, filters=_BRAIN)
    assert limited is False  # nothing is missed without a book
    dense_like = EmbeddingRagRetriever(store=_store(with_book=True), supplementary_min_cosine=0.6)
    assert dense_like.retrieve_with_mode(query, filters=_BRAIN)[1] is False


def test_the_preferred_search_is_limited_while_the_server_is_down_and_not_once_it_is_up() -> None:
    clock, ok = Clock(), [False]
    rag = _preferred_rag(ok, clock, _embedding_server())
    rag.store.add_document(
        source_id="atlas-ctmri-3.1-fig1", title="CT/MRI Atlas · Thorax", section="3.1",
        passage="Thoracic radiograph, lung nodules.", regions=["THORAX"], persist=False,
    )
    assert rag.retrieve_with_mode("toraks akciğer", top_k=3)[1] is True  # server down: hash only
    ok[0] = True
    clock.now += 61
    rag.gate.refresh()
    assert rag.retrieve_with_mode("toraks akciğer", top_k=3)[1] is False
    # An empty bge-m3 answer falls back to the hash search, but the book was read: not limited.
    assert rag.retrieve_with_mode("uzakvektör", top_k=3, filters=RagFilter(region="THORAX"))[1] is False


def test_the_draft_records_the_search_mode() -> None:
    case = _case()
    findings = MockBrainMriModel().analyze(case)
    limited_rag = EmbeddingRagRetriever(store=_store(with_book=True))
    report = LLMGateway(MockLLMProvider(), rag=limited_rag).generate_draft(case, findings)
    assert report.generation.rag_search_limited is True
    full_rag = EmbeddingRagRetriever(store=_store(with_book=False))
    assert LLMGateway(MockLLMProvider(), rag=full_rag).generate_draft(case, findings).generation.rag_search_limited is False
    assert LLMGateway(MockLLMProvider()).generate_draft(case, findings).generation.rag_search_limited is None


def test_a_server_that_fails_during_the_call_makes_the_search_limited() -> None:
    """The gate still says ready and the copy is built, but the server dies before this query:
    the hash fallback answers without the book, so the draft must say the search was limited."""
    clock, ok, down = Clock(), [True], [False]
    rag = _preferred_rag(ok, clock, _embedding_server(down=down))
    rag.store.add_document(
        source_id="atlas-ctmri-3.1-fig1", title="CT/MRI Atlas · Thorax", section="3.1",
        passage="Thoracic radiograph, lung nodules.", regions=["THORAX"], persist=False,
    )
    assert rag.retrieve_with_mode("toraks akciğer", top_k=3)[1] is False  # copy built and answering
    down[0] = True
    hits, limited = rag.retrieve_with_mode("toraks akciğer nodül", top_k=3)
    assert isinstance(hits, list) and limited is True
    assert rag.gate.ready() is False


def test_a_search_that_fails_leaves_a_draft_without_sources(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture,
) -> None:
    """2026-12-23: both models had read the study, then one failed embedding call lost the analysis."""
    monkeypatch.setattr("app.rag.ollama_embeddings.RETRY_WAIT_S", 0, raising=False)
    broken = OllamaEmbeddingBackend(transport=httpx.MockTransport(lambda _r: httpx.Response(500, text=r"cannot open C:\Users\someone\blob")))
    store = _store(with_book=True)
    store._backend = broken
    case = _case()
    findings = MockBrainMriModel().analyze(case)
    gateway = LLMGateway(MockLLMProvider(), rag=EmbeddingRagRetriever(store=store))
    with caplog.at_level(logging.WARNING):
        draft = gateway.generate_draft(case, findings)
    assert draft.findings.text and draft.rag_citations == [] and draft.used_passage_ids == []
    assert draft.generation.rag_search_limited is True  # the sources box says the search did not work
    assert "knowledge-base search failed" in caplog.text and "someone" not in caplog.text
    revised = gateway.revise_draft(case, findings, draft, "Kısalt.")
    assert revised.generation.rag_search_limited is True and revised.rag_citations == []
