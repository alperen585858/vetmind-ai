"""Cosine-similarity RAG over seeded / persisted vector store.

Reference-book sources (ids starting with ``SUPPLEMENTARY_PREFIXES``, e.g. the English CT/MRI
atlas) are kept apart in case searches: the curated / clinic sources are ranked exactly as
before, and at most ``supplementary_top_k`` book passages are added after them, found with an
English query (the English equivalents of the case's Turkish terms, app/rag/query_terms.py)
and their own score floor. A large English book therefore never
pushes a precise Turkish source out of the draft's context.

Free search (the knowledge-base page, no case filter) is ``search`` (#187).
"""

from __future__ import annotations

import re
from collections.abc import Sequence

from app.rag.query_terms import english_terms, fold_tokens
from app.rag.relevance import RagFilter
from app.rag.vector_store import JsonVectorStore, VectorStore
from app.schemas.rag import RagPassage

# Species words name no topic: every passage is about a dog or a cat.
_SPECIES_TERMS = frozenset({"dog", "cat", "canine", "feline"})
_CONCEPT_STEM = 6  # "calculi" ~ "calculus", "herniation" ~ "hernia" … prefix match on folded words


def _concepts(query: str, terms: list[str]) -> list[list[str]]:
    """What a passage title should name: the English terms, else the query's longer words."""
    if terms:
        return [fold_tokens(t) for t in terms if fold_tokens(t)]
    return [[w] for w in fold_tokens(query) if len(w) >= 5]


def _concept_share(concepts: list[list[str]], doc: object) -> float:
    if not concepts:
        return 0.0
    label = " ".join(
        fold_tokens(" ".join([getattr(doc, "title", ""), getattr(doc, "section", ""), *getattr(doc, "keywords", [])]))
    )
    named = sum(all(re.search(rf"\b{re.escape(w[:_CONCEPT_STEM])}", label) for w in words) for words in concepts)
    return named / len(concepts)


class EmbeddingRagRetriever:
    method = "hash_embedding_cosine"

    # Raw-cosine floor of the old free search (before #187); the eval ladder's early rows still
    # pass it as ``min_cosine``. Every call now uses ``min_cosine`` so weak matches are dropped
    # instead of padding the top-k.
    LEGACY_MIN_COSINE = 0.05
    # Tuned with scripts/rag_eval.py on the default hash backend (synthetic set).
    CASE_MIN_COSINE = 0.10
    CASE_RELATIVE_FLOOR = 0.7
    # Chunked uploads (#100): cap how many chunks of one source a single search returns.
    MAX_CHUNKS_PER_SOURCE = 2
    # Reference-book sources (see module docstring).
    SUPPLEMENTARY_PREFIXES: tuple[str, ...] = ("atlas-ctmri-",)
    SUPPLEMENTARY_TOP_K = 2
    # Hash vectors can't match Turkish queries to English text: book passages need a
    # dense multilingual backend, which sets its own floor (case_supplementary_min_cosine).
    SUPPLEMENTARY_MIN_COSINE = 1.0
    # Free search: score added when a passage's title / section / keywords name the query's
    # concepts (share of concepts named). Chosen on the live atlas: lifts the right chapter
    # above near-identical dense scores without letting a title word outrank a clear match.
    LEXICAL_BONUS = 0.10

    def __init__(
        self,
        store: VectorStore | None = None,
        *,
        min_cosine: float | None = None,
        relative_floor: float | None = None,
        broad_min_cosine: float | None = None,
        supplementary_min_cosine: float | None = None,
        supplementary_top_k: int | None = None,
    ) -> None:
        if store is None:
            store = JsonVectorStore(path=None)
            store.reindex_seed(persist=False)
        self._store = store
        # Floors are per embedding backend (dense vectors score unrelated text much higher).
        backend = store.backend
        if min_cosine is None:
            min_cosine = float(getattr(backend, "case_min_cosine", self.CASE_MIN_COSINE))
        if relative_floor is None:
            relative_floor = float(getattr(backend, "case_relative_floor", self.CASE_RELATIVE_FLOOR))
        self._min_cosine = min_cosine
        # OTHER/UNKNOWN region: no region filter protects the result, so demand stronger evidence.
        if broad_min_cosine is None:
            broad_min_cosine = float(getattr(backend, "case_broad_min_cosine", min_cosine))
        self._broad_min_cosine = max(min_cosine, broad_min_cosine)
        # Filtered calls also drop hits far below the best one (cos < ratio * best).
        self._relative_floor = relative_floor
        if supplementary_min_cosine is None:
            supplementary_min_cosine = float(
                getattr(backend, "case_supplementary_min_cosine", self.SUPPLEMENTARY_MIN_COSINE)
            )
        self._supp_min_cosine = supplementary_min_cosine
        self._supp_top_k = self.SUPPLEMENTARY_TOP_K if supplementary_top_k is None else supplementary_top_k

    @property
    def store(self) -> VectorStore:
        return self._store

    @property
    def searches_book(self) -> bool:
        """Whether case retrieval reads the reference book (only a dense backend sets its floor)."""
        return self._supp_top_k > 0 and self._supp_min_cosine < 1.0

    def misses_book(self) -> bool:
        """The store holds reference-book passages that this retriever cannot read."""
        return not self.searches_book and any(self._is_supplementary(d) for d in self._store.documents)

    def retrieve_with_mode(
        self, query: str, *, top_k: int = 4, filters: RagFilter | None = None
    ) -> tuple[list[RagPassage], bool]:
        """``retrieve`` plus whether the search was limited (``misses_book``)."""
        return self.retrieve(query, top_k=top_k, filters=filters), self.misses_book()

    def retrieve(
        self,
        query: str,
        *,
        top_k: int = 4,
        filters: RagFilter | None = None,
    ) -> list[RagPassage]:
        q = (query or "").strip()
        if not q:
            return []
        if filters is None:
            floor = self._min_cosine
        elif filters.region and filters.allowed_regions() is None:
            floor = self._broad_min_cosine
        else:
            floor = self._min_cosine
        qv = self._store.backend.embed(q)
        # Enough candidates for the floors and the per-source cap; the store applies the filter.
        candidates = self._store.search(qv, filters=filters, limit=max(100, top_k * 20))
        if filters is None:
            # Plain ranking over every source (scripts/rag_eval.py baseline); the knowledge-base
            # page uses ``search`` instead.
            return self._select(candidates, floor=floor, relative=False, top_k=top_k)
        main = [(c, d) for c, d in candidates if not self._is_supplementary(d)]
        hits = self._select(main, floor=floor, relative=True, top_k=top_k)
        if self._supp_top_k > 0 and self._supp_min_cosine < 1.0:
            hits += self._supplementary(q, filters, max(floor, self._supp_min_cosine))
        return hits

    def search(self, query: str, *, top_k: int = 5) -> list[RagPassage]:
        """Knowledge-base page search (#187): one ranking over every source, Turkish and English.

        Dense scores of unrelated passages bunch together (0.82 vs 0.84 for a wrong vs the right
        atlas figure), so a score floor alone cannot separate them. Three things do:
        - the Turkish query and its English terms (query_terms.py) are embedded separately and
          each passage keeps its better score, so Turkish notes and the English atlas both match;
        - a passage whose title / section / keywords name the query's concepts gets
          ``LEXICAL_BONUS``;
        - the backend's tuned floor and the relative floor drop what falls far behind the best.
        """
        query = (query or "").strip()
        if not query:
            return []
        terms = [t for t in english_terms(query) if t.lower() not in _SPECIES_TERMS]
        texts = [query] + ([" ".join(terms)] if terms else [])
        best: dict[str, tuple[float, object]] = {}
        for text in texts:
            qv = self._store.backend.embed(text)
            for cos, doc in self._store.search(qv, filters=None, limit=max(100, top_k * 20)):
                key = str(getattr(doc, "source_id", id(doc)))
                if key not in best or cos > best[key][0]:
                    best[key] = (cos, doc)
        concepts = _concepts(query, terms)
        candidates = [
            (cos + self.LEXICAL_BONUS * _concept_share(concepts, doc), doc)
            for cos, doc in best.values()
            if cos > self._min_cosine
        ]
        candidates.sort(key=lambda c: c[0], reverse=True)
        return self._select(candidates, floor=-1.0, relative=True, top_k=top_k)

    @staticmethod
    def _english_query(query: str, terms: list[str]) -> str:
        """The English terms alone separate English book chapters best; with fewer than two,
        the original query keeps its own words."""
        return " ".join(terms) if len(terms) >= 2 else f"{query} {' '.join(terms)}"

    def _is_supplementary(self, doc: object) -> bool:
        return str(getattr(doc, "source_key", "")).startswith(self.SUPPLEMENTARY_PREFIXES)

    def _supplementary(self, query: str, filters: RagFilter, floor: float) -> list[RagPassage]:
        """Book passages for a case: English query, own floor, one passage per source.
        A Turkish query matches English text weakly (all scores bunch together); the English
        terms alone separate the right chapter far better (scripts/rag_eval.py, config 8)."""
        qv = self._store.backend.embed(self._english_query(query, english_terms(query)))
        pool = [
            (c, d) for c, d in self._store.search(qv, filters=filters, limit=200) if self._is_supplementary(d)
        ]
        return self._select(pool, floor=floor, relative=True, top_k=self._supp_top_k, per_source=1)

    def _select(
        self,
        candidates: Sequence[tuple[float, object]],
        *,
        floor: float,
        relative: bool,
        top_k: int,
        per_source: int | None = None,
    ) -> list[RagPassage]:
        limit = self.MAX_CHUNKS_PER_SOURCE if per_source is None else per_source
        passing = [(cos, doc) for cos, doc in candidates if cos > floor]
        if relative and passing and self._relative_floor > 0:
            best_cos = max(cos for cos, _ in passing)
            passing = [(cos, doc) for cos, doc in passing if cos >= self._relative_floor * best_cos]
        scored = [
            (min(0.97, max(0.0, (cos + 1) / 2)), doc) for cos, doc in sorted(passing, key=lambda x: x[0], reverse=True)
        ]
        hits: list[RagPassage] = []
        counts: dict[str, int] = {}
        for score, doc in scored:
            if len(hits) >= max(1, top_k):
                break
            # One long source must not fill every slot (#100): at most N chunks per source.
            key = doc.source_key  # type: ignore[attr-defined]
            if counts.get(key, 0) >= limit:
                continue
            counts[key] = counts.get(key, 0) + 1
            section = doc.section  # type: ignore[attr-defined]
            if doc.chunk_count > 1:  # type: ignore[attr-defined]
                section = f"{section} · parça {doc.chunk_index + 1}/{doc.chunk_count}"  # type: ignore[attr-defined]
            hits.append(
                RagPassage(
                    source_id=doc.source_id,  # type: ignore[attr-defined]
                    title=doc.title,  # type: ignore[attr-defined]
                    section=section,
                    passage=doc.passage,  # type: ignore[attr-defined]
                    score=round(score, 3),
                    keywords=list(doc.keywords),  # type: ignore[attr-defined]
                )
            )
        return hits

    def reindex(self) -> int:
        return self._store.reindex_seed(persist=self._store.persistent)
