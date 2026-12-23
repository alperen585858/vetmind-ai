"""scripts/rag_search_check.py runs against the live index, so it must never change it."""

from __future__ import annotations

import importlib.util
from pathlib import Path

import pytest

from app.rag.embeddings import HashEmbeddingBackend
from app.rag.ollama_embeddings import EmbeddingStatus
from app.rag.vector_store import JsonVectorStore

SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "rag_search_check.py"


def _script():  # noqa: ANN202
    spec = importlib.util.spec_from_file_location("rag_search_check", SCRIPT)
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


@pytest.fixture
def index(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    path = tmp_path / "rag_index.json"
    JsonVectorStore(path=path, backend=HashEmbeddingBackend(dim=64)).load()
    monkeypatch.setenv("VETMIND_RAG_STORE", "json")
    monkeypatch.setenv("VETMIND_RAG_INDEX_PATH", str(path))
    return path


def test_an_index_made_with_another_model_is_not_rewritten(index: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    before = index.read_bytes()
    script = _script()
    other = HashEmbeddingBackend(dim=128), EmbeddingStatus("ollama", "ollama", "bge-m3")
    monkeypatch.setattr(script, "build_embedding_backend_with_status", lambda: other)
    assert script.open_read_only() is not None
    assert index.read_bytes() == before
    JsonVectorStore(path=index, backend=other[0]).load()
    assert index.read_bytes() != before  # the app's own load does rewrite it


def test_it_stops_when_the_model_does_not_answer(index: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    before = index.read_bytes()
    script = _script()
    fallback = HashEmbeddingBackend(dim=128), EmbeddingStatus("ollama", "hash", "hash")
    monkeypatch.setattr(script, "build_embedding_backend_with_status", lambda: fallback)
    assert script.main() == 2
    assert index.read_bytes() == before
