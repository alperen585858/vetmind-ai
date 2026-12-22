"""Starting without the embedding server must not overwrite the stored bge-m3 index."""

from __future__ import annotations

import importlib
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.rag.embedding_retriever import EmbeddingRagRetriever
from app.rag.embeddings import HashEmbeddingBackend
from app.rag.ollama_embeddings import build_embedding_backend_with_status
from app.rag.vector_store import IndexReadOnlyError, JsonVectorStore


class _Dense(HashEmbeddingBackend):
    signature = "ollama-bge-m3"  # type: ignore[assignment]
    calls = 0

    def embed(self, text: str) -> list[float]:
        self.calls += 1
        return super().embed(text)


def _fallback(monkeypatch: pytest.MonkeyPatch) -> HashEmbeddingBackend:
    monkeypatch.setenv("VETMIND_RAG_EMBEDDING", "ollama")
    monkeypatch.setenv("VETMIND_RAG_EMBEDDING_URL", "http://127.0.0.1:9")
    backend, status = build_embedding_backend_with_status()
    assert status.fell_back
    return backend  # type: ignore[return-value]


@pytest.fixture
def index(tmp_path: Path) -> Path:
    path = tmp_path / "rag_index.json"
    store = JsonVectorStore(path=path, backend=_Dense(dim=128))
    store.load()
    store.add_document(source_id="custom-a", title="Tükürük bezi", section="Baş", passage="Mukosel notu.")
    return path


def test_a_start_without_the_server_leaves_the_index_alone_and_still_searches(
    index: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    before = index.read_bytes()
    store = JsonVectorStore(path=index, backend=_fallback(monkeypatch))
    store.load()
    assert index.read_bytes() == before
    assert store.read_only
    hits = EmbeddingRagRetriever(store=store).search("tükürük bezi mukosel notu")
    assert hits and hits[0].source_id == "custom-a"


def test_changes_are_refused_before_anything_changes(index: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    before = index.read_bytes()
    store = JsonVectorStore(path=index, backend=_fallback(monkeypatch))
    store.load()
    documents = [(d.source_id, d.summary) for d in store.documents]
    row = {"title": "Yeni", "passage": "Metin."}
    for change in (
        lambda: store.add_document(source_id="custom-b", title="Yeni", section="x", passage="Metin."),
        lambda: store.add_documents_bulk([row]),
        lambda: store.set_card("custom-a", regions=[], species=[], summary="değişti", tag_source="manual"),
        lambda: store.remove_sources("custom-"),
        lambda: store.reindex_seed(),
        lambda: store.save(),
    ):
        with pytest.raises(IndexReadOnlyError):
            change()
    assert [(d.source_id, d.summary) for d in store.documents] == documents
    assert index.read_bytes() == before


def test_with_the_server_back_nothing_has_to_be_embedded_again(index: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    before = index.read_bytes()
    JsonVectorStore(path=index, backend=_fallback(monkeypatch)).load()
    dense = _Dense(dim=128)
    store = JsonVectorStore(path=index, backend=dense)
    store.load()
    assert dense.calls == 0
    assert not store.read_only and index.read_bytes() == before


def test_hash_chosen_in_the_settings_still_converts_the_index(index: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    before = index.read_bytes()
    monkeypatch.setenv("VETMIND_RAG_EMBEDDING", "hash")
    store = JsonVectorStore(path=index, backend=build_embedding_backend_with_status()[0])
    store.load()
    assert not store.read_only and index.read_bytes() != before


def test_an_index_that_never_was_dense_stays_writable(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    path = tmp_path / "rag_index.json"
    JsonVectorStore(path=path, backend=HashEmbeddingBackend(dim=64)).load()
    store = JsonVectorStore(path=path, backend=_fallback(monkeypatch))
    store.load()
    store.add_document(source_id="custom-b", title="Yeni", section="x", passage="Metin.")
    assert not store.read_only and "custom-b" in path.read_text(encoding="utf-8")


@pytest.mark.parametrize("script", ["import_atlas_pdf", "rag_bulk_ingest"])
def test_the_import_scripts_stop_with_the_reason(
    script: str, index: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    before = index.read_bytes()
    _fallback(monkeypatch)
    monkeypatch.setenv("VETMIND_RAG_STORE", "json")
    monkeypatch.setenv("VETMIND_RAG_INDEX_PATH", str(index))
    rows = tmp_path / "rows.json"
    rows.write_text('[{"title": "Yeni", "passage": "Metin."}]', encoding="utf-8")
    args = ["--remove"] if script == "import_atlas_pdf" else [str(rows), "--index", str(index)]
    monkeypatch.setattr("sys.argv", [script, *args])
    assert importlib.import_module(f"scripts.{script}").main() == 1
    assert "ollama serve" in capsys.readouterr().err
    assert index.read_bytes() == before


def test_the_api_says_why_a_source_cannot_be_added(
    index: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from app.container import AppContainer
    from app.main import create_app
    from app.settings import Settings

    _fallback(monkeypatch)
    settings = Settings(storage_backend="sqlite", sqlite_path=tmp_path / "x.sqlite3", quarantine_root=tmp_path / "q",
                        rag_index_path=index, rag_store="json")
    client = TestClient(create_app(AppContainer(settings=settings)))
    body = {"title": "Yeni kaynak", "section": "Klinik", "passage": "Yeterince uzun bir metin."}
    r = client.post("/api/v1/rag/documents", json=body, headers={"X-VetMind-Demo-Role": "admin"})
    assert (r.status_code, r.json()["detail"]["code"]) == (503, "rag_index_read_only")
    assert client.get("/api/v1/rag/search", params={"q": "tükürük bezi"}).status_code == 200
