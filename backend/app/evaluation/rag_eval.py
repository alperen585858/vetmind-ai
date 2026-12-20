"""RAG relevance eval: does retrieval return the knowledge-base docs a case needs?

Gold labels live in ``eval/rag_relevance_set.json`` (synthetic cases, team-labelled).
A gold entry is a source_id or a prefix pattern ending in ``*`` (``suture-*``).
Cases with an empty gold list should retrieve nothing (abstain).
``relevant_extra`` holds gold entries for an optional extra source set (e.g. the CT/MRI atlas,
``atlas-ctmri-3.5-*``); it only counts when that set is loaded (``--extra-sources``).

Metrics (micro-averaged over cases):
- precision: retrieved docs that match some gold entry / all retrieved docs
- hit rate: non-empty cases with at least one relevant doc retrieved
- gold recall: gold entries matched at least once / all gold entries
- abstain rate: empty-gold cases that retrieved nothing
- irrelevant per case: mean number of non-gold docs shown to the LLM

Synthetic set, not clinical validation.
"""

from __future__ import annotations

import json
import os
from dataclasses import dataclass, field
from pathlib import Path

from app.rag.embedding_retriever import EmbeddingRagRetriever
from app.rag.embeddings import HashEmbeddingBackend
from app.rag.relevance import RagFilter, build_retrieval_query
from app.rag.vector_store import JsonVectorStore, VectorStore


@dataclass(frozen=True)
class RagEvalFinding:
    code: str
    description: str
    location: str


@dataclass(frozen=True)
class RagEvalCase:
    id: str
    title: str
    species: str
    modality: str
    region: str
    complaint: str
    history: str
    findings: tuple[RagEvalFinding, ...]
    relevant: tuple[str, ...]
    relevant_extra: tuple[str, ...] = ()

    @property
    def history_text(self) -> str:
        # Same shape as demo_seed's clinical_history ("Şikâyet: ... . <öykü>").
        return f"Şikâyet: {self.complaint}. {self.history}".strip()


@dataclass(frozen=True)
class RetrievalConfig:
    name: str
    dim: int = 64
    stem_prefix: int = 0
    stopwords: bool = False
    clean_query: bool = False
    case_filter: bool = False
    min_cosine: float = EmbeddingRagRetriever.LEGACY_MIN_COSINE
    relative_floor: float = 0.0
    broad_min_cosine: float | None = None
    # "hash" or "ollama:<model>" (e.g. "ollama:bge-m3").
    embedding: str = "hash"
    top_k: int = 4
    # Reference-book passages added after the main ranking (None = backend default).
    supplementary_min_cosine: float | None = None
    supplementary_top_k: int | None = None
    # Free search: run the knowledge-base page's ``search`` (English terms, title bonus, floors;
    # #187) instead of the plain ``retrieve`` ranking.
    free_search_expand: bool = False


@dataclass
class CaseOutcome:
    case_id: str
    retrieved: list[tuple[str, float]]
    relevant_hits: int
    gold_matched: int
    gold_total: int

    @property
    def irrelevant(self) -> int:
        return len(self.retrieved) - self.relevant_hits


@dataclass
class ConfigResult:
    config: RetrievalConfig
    outcomes: list[CaseOutcome] = field(default_factory=list)

    def _non_empty(self) -> list[CaseOutcome]:
        return [o for o in self.outcomes if o.gold_total > 0]

    def _empty(self) -> list[CaseOutcome]:
        return [o for o in self.outcomes if o.gold_total == 0]

    @property
    def precision(self) -> float:
        retrieved = sum(len(o.retrieved) for o in self.outcomes)
        return sum(o.relevant_hits for o in self.outcomes) / retrieved if retrieved else 0.0

    @property
    def hit_rate(self) -> float:
        cases = self._non_empty()
        return sum(1 for o in cases if o.relevant_hits > 0) / len(cases) if cases else 0.0

    @property
    def gold_recall(self) -> float:
        total = sum(o.gold_total for o in self.outcomes)
        return sum(o.gold_matched for o in self.outcomes) / total if total else 0.0

    @property
    def abstain_rate(self) -> float:
        cases = self._empty()
        return sum(1 for o in cases if not o.retrieved) / len(cases) if cases else 1.0

    @property
    def irrelevant_per_case(self) -> float:
        return sum(o.irrelevant for o in self.outcomes) / len(self.outcomes) if self.outcomes else 0.0

    @property
    def retrieved_per_case(self) -> float:
        return sum(len(o.retrieved) for o in self.outcomes) / len(self.outcomes) if self.outcomes else 0.0


def load_rag_eval_set(path: Path) -> list[RagEvalCase]:
    raw = json.loads(path.read_text(encoding="utf-8"))
    cases = []
    for c in raw["cases"]:
        cases.append(
            RagEvalCase(
                id=c["id"],
                title=c.get("title", c["id"]),
                species=c["species"],
                modality=c["modality"],
                region=c["region"],
                complaint=c.get("complaint", ""),
                history=c.get("history", ""),
                findings=tuple(
                    RagEvalFinding(f.get("code", ""), f.get("description", ""), f.get("location", ""))
                    for f in c.get("findings", [])
                ),
                relevant=tuple(c.get("relevant", [])),
                relevant_extra=tuple(c.get("relevant_extra", [])),
            )
        )
    return cases


def gold_matches(gold: str, source_id: str) -> bool:
    if gold.endswith("*"):
        return source_id.startswith(gold[:-1])
    return source_id == gold


def legacy_query(case: RagEvalCase) -> str:
    """Mirror of the pre-filter gateway query (enum codes + finding codes included)."""
    parts = [case.species, case.modality, case.region, case.history_text]
    for f in case.findings:
        parts.extend([f.code, f.description, f.location])
    return " ".join(p for p in parts if p)


def case_query(case: RagEvalCase, *, clean: bool) -> str:
    if not clean:
        return legacy_query(case)
    return build_retrieval_query(
        species=case.species,
        modality=case.modality,
        region=case.region,
        history=case.history_text,
        findings=[(f.description, f.location) for f in case.findings],
    )


_OLLAMA_BACKENDS: dict[str, object] = {}


def uses_dense_server() -> bool:
    """``VETMIND_RAG_EMBEDDING=openai``: the bge-m3 rows go to the OpenAI-compatible server (llama-server)."""
    return os.getenv("VETMIND_RAG_EMBEDDING", "").strip().lower() == "openai"


def dense_backend(model: str, *, cache_size: int = 2048):  # noqa: ANN201
    """bge-m3 through the app's embedding server: Ollama by default, or the OpenAI-compatible one,
    so both can be scored on the same set."""
    from app.rag.ollama_embeddings import OllamaEmbeddingBackend

    if uses_dense_server():
        return OllamaEmbeddingBackend(
            model, cache_size=cache_size, api="openai", base_url=os.getenv("VETMIND_RAG_EMBEDDING_URL", "")
        )
    return OllamaEmbeddingBackend(model, cache_size=cache_size)


def _backend_for(config: RetrievalConfig):  # noqa: ANN202
    if config.embedding.startswith("ollama:"):
        model = config.embedding.split(":", 1)[1]
        # One instance per model so its cache is shared across configs.
        return _OLLAMA_BACKENDS.setdefault(model, dense_backend(model))
    return HashEmbeddingBackend(dim=config.dim, stem_prefix=config.stem_prefix, stopwords=config.stopwords)


def build_retriever(
    config: RetrievalConfig, store_kind: str = "memory", extra_rows: list[dict] | None = None
) -> EmbeddingRagRetriever:
    """``store_kind`` "memory" (JSON store, no file), "chroma" (in-memory Chroma collection) or
    "pgvector" (a throwaway PostgreSQL database named by VETMIND_RAG_EVAL_DATABASE_URL)."""
    store: VectorStore
    if store_kind == "chroma":
        from app.rag.chroma_store import ChromaVectorStore

        store = ChromaVectorStore(backend=_backend_for(config))
    elif store_kind == "pgvector":
        import os

        from app.rag.pgvector_store import PgVectorStore

        url = os.getenv("VETMIND_RAG_EVAL_DATABASE_URL")
        if not url:
            # Never the app database: every config wipes the table.
            raise RuntimeError("--store pgvector needs VETMIND_RAG_EVAL_DATABASE_URL (a throwaway database).")
        pg_store = PgVectorStore(url, _backend_for(config))
        pg_store._conn.execute("DELETE FROM rag_chunks")  # noqa: SLF001 — fresh table per config
        pg_store._conn.commit()  # noqa: SLF001
        store = pg_store
    else:
        store = JsonVectorStore(path=None, backend=_backend_for(config))
    store.reindex_seed(persist=store_kind in {"chroma", "pgvector"})
    if extra_rows:
        from app.rag.source_cards import SourceCardTagger

        store.add_documents_bulk(extra_rows, tagger=SourceCardTagger())
    return EmbeddingRagRetriever(
        store=store,
        min_cosine=config.min_cosine,
        relative_floor=config.relative_floor,
        broad_min_cosine=config.broad_min_cosine,
        supplementary_min_cosine=config.supplementary_min_cosine,
        supplementary_top_k=config.supplementary_top_k,
    )


def run_config(
    cases: list[RagEvalCase],
    config: RetrievalConfig,
    store_kind: str = "memory",
    extra_rows: list[dict] | None = None,
) -> ConfigResult:
    retriever = build_retriever(config, store_kind, extra_rows)
    result = ConfigResult(config=config)
    for case in cases:
        filters = (
            RagFilter(region=case.region, species=case.species, modality=case.modality)
            if config.case_filter
            else None
        )
        # The score floor only applies on filtered calls; a no-region RagFilter()
        # gives "threshold without region filter" (still drops META docs).
        if filters is None and (
            config.min_cosine != EmbeddingRagRetriever.LEGACY_MIN_COSINE or config.relative_floor > 0
        ):
            filters = RagFilter()
        hits = retriever.retrieve(case_query(case, clean=config.clean_query), top_k=config.top_k, filters=filters)
        ids = [(h.source_id, h.score) for h in hits]
        gold = case.relevant + (case.relevant_extra if extra_rows else ())
        relevant_hits = sum(1 for sid, _ in ids if any(gold_matches(g, sid) for g in gold))
        gold_matched = sum(1 for g in gold if any(gold_matches(g, sid) for sid, _ in ids))
        result.outcomes.append(
            CaseOutcome(
                case_id=case.id,
                retrieved=ids,
                relevant_hits=relevant_hits,
                gold_matched=gold_matched,
                gold_total=len(gold),
            )
        )
    return result


def render_markdown(results: list[ConfigResult], cases: list[RagEvalCase], *, with_extra: bool = False) -> str:
    lines = [
        "# RAG relevance eval",
        "",
        f"Cases: {len(cases)} ({sum(1 for c in cases if not c.relevant)} expect no docs). "
        "Synthetic set — not clinical validation.",
        "",
        "| config | precision | hit rate | gold recall | abstain (empty cases) | irrelevant / case | docs / case |",
        "|---|---:|---:|---:|---:|---:|---:|",
    ]
    for r in results:
        lines.append(
            f"| {r.config.name} | {r.precision:.2f} | {r.hit_rate:.2f} | {r.gold_recall:.2f} | "
            f"{r.abstain_rate:.2f} | {r.irrelevant_per_case:.2f} | {r.retrieved_per_case:.2f} |"
        )
    lines.append("")
    by_id = {c.id: c for c in cases}
    for r in results:
        lines += [f"## {r.config.name}", "", "| case | gold | retrieved (✓ = relevant) |", "|---|---|---|"]
        for o in r.outcomes:
            case = by_id[o.case_id]
            # Same gold as the metrics: book entries count when the book was loaded.
            gold = case.relevant + (case.relevant_extra if with_extra else ())
            shown = ", ".join(
                f"{'✓' if any(gold_matches(g, sid) for g in gold) else '✗'} {sid} ({score:.2f})"
                for sid, score in o.retrieved
            ) or "— (none)"
            lines.append(f"| {o.case_id} | {', '.join(case.relevant) or '— (none)'} | {shown} |")
        lines.append("")
    return "\n".join(lines)


# ── free search (knowledge-base page, no case filter; #186/#187) ─────────────────


@dataclass(frozen=True)
class FreeSearchQuery:
    id: str
    query: str
    relevant: tuple[str, ...]
    relevant_extra: tuple[str, ...] = ()


def load_free_search_set(path: Path) -> list[FreeSearchQuery]:
    raw = json.loads(path.read_text(encoding="utf-8"))
    return [
        FreeSearchQuery(
            id=q["id"],
            query=q["query"],
            relevant=tuple(q.get("relevant", [])),
            relevant_extra=tuple(q.get("relevant_extra", [])),
        )
        for q in raw["queries"]
    ]


def free_search_gold(q: FreeSearchQuery, with_extra: bool) -> tuple[str, ...]:
    return q.relevant + (q.relevant_extra if with_extra else ())


def run_free_search(
    queries: list[FreeSearchQuery],
    config: RetrievalConfig,
    store_kind: str = "memory",
    extra_rows: list[dict] | None = None,
) -> ConfigResult:
    """Each query exactly as the knowledge-base page sends it: ``filters=None``."""
    retriever = build_retriever(config, store_kind, extra_rows)
    result = ConfigResult(config=config)
    for q in queries:
        hits = (
            retriever.search(q.query, top_k=config.top_k)
            if config.free_search_expand
            else retriever.retrieve(q.query, top_k=config.top_k, filters=None)
        )
        ids = [(h.source_id, h.score) for h in hits]
        gold = free_search_gold(q, bool(extra_rows))
        result.outcomes.append(
            CaseOutcome(
                case_id=q.id,
                retrieved=ids,
                relevant_hits=sum(1 for sid, _ in ids if any(gold_matches(g, sid) for g in gold)),
                gold_matched=sum(1 for g in gold if any(gold_matches(g, sid) for sid, _ in ids)),
                gold_total=len(gold),
            )
        )
    return result


def render_free_search_markdown(
    results: list[ConfigResult], queries: list[FreeSearchQuery], *, with_extra: bool
) -> str:
    lines = [
        "# Free search eval (knowledge-base page)",
        "",
        f"Queries: {len(queries)} ({sum(1 for q in queries if not free_search_gold(q, with_extra))} expect "
        "no docs). Synthetic set — not clinical validation.",
        "",
        "| config | precision | hit rate | gold recall | abstain (empty) | irrelevant / query | docs / query |",
        "|---|---:|---:|---:|---:|---:|---:|",
    ]
    for r in results:
        lines.append(
            f"| {r.config.name} | {r.precision:.2f} | {r.hit_rate:.2f} | {r.gold_recall:.2f} | "
            f"{r.abstain_rate:.2f} | {r.irrelevant_per_case:.2f} | {r.retrieved_per_case:.2f} |"
        )
    lines.append("")
    by_id = {q.id: q for q in queries}
    for r in results:
        lines += [f"## {r.config.name}", "", "| query | retrieved (✓ = relevant) |", "|---|---|"]
        for o in r.outcomes:
            q = by_id[o.case_id]
            gold = free_search_gold(q, with_extra)
            shown = ", ".join(
                f"{'✓' if any(gold_matches(g, sid) for g in gold) else '✗'} {sid} ({score:.2f})"
                for sid, score in o.retrieved
            ) or "— (none)"
            lines.append(f"| {q.query} | {shown} |")
        lines.append("")
    return "\n".join(lines)
