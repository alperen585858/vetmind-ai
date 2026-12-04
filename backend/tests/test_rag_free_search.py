"""Knowledge-base free search (#187) and Turkish everyday terms (#186)."""

from __future__ import annotations

import math
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.api.rag import _search_note
from app.rag.embedding_retriever import EmbeddingRagRetriever
from app.rag.query_terms import english_terms, fold_tokens
from app.rag.vector_store import JsonVectorStore

# One dimension per concept; a text lights the dimensions whose stems it contains.
_DIMS = ["mesane", "urinary", "calcul", "cardiomyo", "hematom", "hypertroph", "hemangio", "kalp"]


class ConceptBackend:
    dim = len(_DIMS)
    case_min_cosine = 0.0
    case_relative_floor = 0.9

    def signature(self) -> str:
        return "concept-test"

    def embed(self, text: str) -> list[float]:
        words = fold_tokens(text)
        vec = [1.0 if any(w.startswith(d) for w in words) else 0.0 for d in _DIMS]
        norm = math.sqrt(sum(v * v for v in vec)) or 1.0
        return [v / norm for v in vec]


def _store(*docs: tuple[str, str, str]) -> JsonVectorStore:
    store = JsonVectorStore(path=None, backend=ConceptBackend())
    store.add_documents_bulk(
        [{"source_id": sid, "title": title, "section": "atlas", "passage": passage} for sid, title, passage in docs]
    )
    return store


def test_turkish_query_reaches_the_english_chapter_through_its_terms() -> None:
    store = _store(
        ("atlas-calculi", "Multiple Urinary Tract Calculi (Feline, CT)", "urinary calculi in the bladder"),
        ("atlas-hsa", "Metastatic Hemangiosarcoma (Canine, CT)", "hemangiosarcoma"),
    )
    hits = EmbeddingRagRetriever(store=store).search("mesane taşı", top_k=5)
    assert [h.source_id for h in hits] == ["atlas-calculi"]


def test_title_naming_the_query_breaks_a_near_tie_and_weak_ones_drop() -> None:
    # Both passages score the same cosine; only one is titled with the query's subject.
    store = _store(
        ("atlas-hcm", "Hypertrophic Cardiomyopathy (Feline, CT)", "cardiomyopathy hypertrophy"),
        ("atlas-hem", "Hematoma (Canine, MR)", "cardiomyopathy hematoma"),
    )
    hits = EmbeddingRagRetriever(store=store).search("feline hypertrophic cardiomyopathy radiograph", top_k=5)
    assert [h.source_id for h in hits] == ["atlas-hcm"]


def test_plain_retrieve_without_filters_is_unchanged_for_the_eval_baseline() -> None:
    store = _store(
        ("atlas-hcm", "Hypertrophic Cardiomyopathy (Feline, CT)", "cardiomyopathy hypertrophy"),
        ("atlas-hem", "Hematoma (Canine, MR)", "cardiomyopathy hematoma"),
    )
    hits = EmbeddingRagRetriever(store=store).retrieve("cardiomyopathy", top_k=5)
    assert {h.source_id for h in hits} == {"atlas-hcm", "atlas-hem"}


def test_empty_query_returns_nothing() -> None:
    assert EmbeddingRagRetriever(store=_store(("a", "A title", "kalp"))).search("  ") == []


@pytest.mark.parametrize(
    ("query", "expected"),
    [
        ("köpek omurilik disk hernisi", "intervertebral disk herniation"),
        ("T13-L1 disk fıtığı", "intervertebral disk herniation"),
        ("idrar kesesi taşı", "urinary calculi"),
        ("mesane taşı", "urinary calculi"),
        ("böbrek taşı", "nephrolithiasis"),
        ("köpek karında sıvı", "peritoneal effusion"),
        ("kedi kalp büyümesi", "cardiomegaly"),
        ("diz bağı kopması", "cranial cruciate ligament"),
        ("mide dönmesi", "gastric dilatation-volvulus"),
    ],
)
def test_everyday_turkish_terms_have_english_equivalents(query: str, expected: str) -> None:
    assert expected in english_terms(query)


def test_short_words_do_not_leak_into_longer_ones() -> None:
    # "taş" (stone) must not match "taşınmış" (moved), "diş" (tooth) not "dişi" (female).
    assert "calculi" not in english_terms("sokak kedisi taşınmış")
    assert "tooth" not in english_terms("dişi köpek")


def test_search_note_names_the_method_and_the_english_expansion() -> None:
    note = _search_note("ollama_embedding_cosine", english=True)
    assert "ollama_embedding_cosine" in note and "English terms" in note and "CT/MRI atlas" in note
    assert "neurology corpus" not in note
    assert _search_note("lexical", english=False).startswith("Keyword search")


def test_search_endpoint_uses_the_free_search(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    from app.container import AppContainer
    from app.main import create_app
    from app.services.repository import InMemoryCaseRepository
    from app.settings import Settings

    settings = Settings(
        storage_backend="memory",
        sqlite_path=Path("unused.sqlite3"),
        quarantine_root=tmp_path / "q",
        auth_enabled=True,
        jwt_secret="s",
        async_analyze_delay_ms=0,
        rag_backend="embedding",
    )
    container = AppContainer(repo=InMemoryCaseRepository(), settings=settings)
    assert isinstance(container.rag, EmbeddingRagRetriever)
    calls: list[str] = []
    monkeypatch.setattr(EmbeddingRagRetriever, "search", lambda self, q, top_k=5: calls.append(q) or [])
    client = TestClient(create_app(container))
    token = client.post(
        "/api/v1/auth/login", json={"email": "admin@demo.local", "password": "demo1234"}
    ).json()["access_token"]
    r = client.get("/api/v1/rag/search", params={"q": "mesane taşı"}, headers={"Authorization": f"Bearer {token}"})
    assert r.status_code == 200, r.text
    assert calls == ["mesane taşı"]
    assert "English terms" in r.json()["note"]
