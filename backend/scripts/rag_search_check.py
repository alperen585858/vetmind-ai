#!/usr/bin/env python3
"""Knowledge-base free search on the live store: is a right source first, and what comes back empty?

Never writes to the store: loading an index with another embedding backend re-embeds and saves it, so
saving is switched off here and the check stops when the dense model does not answer. The Docker image has no scripts folder, so pipe the file into the running backend
(from the repository root, in bash):
  docker compose exec -T backend python - < backend/scripts/rag_search_check.py

Asks every query of eval/rag_free_search_set.json and lists the ones that go wrong: nothing found,
no right source in the top 5, or an answer to an off-topic query. Needs the CT/MRI atlas imported
(scripts/import_atlas_pdf.py) and a dense embedding backend; on the hash backend the numbers are
not meaningful. Synthetic queries, not clinical validation.
"""

from __future__ import annotations

import sys
from pathlib import Path

_FILE = Path(globals().get("__file__", ""))
ROOT = _FILE.resolve().parents[1] if _FILE.is_file() else Path.cwd()  # piped in: no file, run from /app
sys.path.insert(0, str(ROOT))

from app.evaluation.rag_eval import free_search_gold, gold_matches, load_free_search_set  # noqa: E402
from app.rag.embedding_retriever import EmbeddingRagRetriever  # noqa: E402
from app.rag.ollama_embeddings import build_embedding_backend_with_status  # noqa: E402
from app.rag.stores import build_vector_store  # noqa: E402
from app.settings import load_settings  # noqa: E402


def open_read_only() -> EmbeddingRagRetriever | None:
    """The live store behind the page's search; None when the dense model does not answer."""
    settings = load_settings()
    backend, status = build_embedding_backend_with_status()
    if settings.rag_backend == "lexical" or status.active == "hash":
        return None
    store = build_vector_store(settings, backend)

    def no_write(*_args: object, **_kwargs: object) -> None:
        return None

    # ``_write`` too: pgvector copies an old JSON index in through it.
    vars(store).update(save=no_write, _write=no_write)
    store.load()
    return EmbeddingRagRetriever(store=store)


def main() -> int:
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    rag = open_read_only()
    if rag is None:
        print("No dense embedding model answers (or lexical mode): nothing to check.", file=sys.stderr)
        return 2
    queries = load_free_search_set(ROOT / "eval" / "rag_free_search_set.json")
    first = top5 = empty = noise = total = topics = answered = 0
    for q in queries:
        gold = free_search_gold(q, with_extra=True)
        hits = rag.search(q.query, top_k=5)
        right = [any(gold_matches(g, h.source_id) for g in gold) for h in hits]
        noise += right.count(False)
        total += len(hits)
        if gold:
            topics += 1
            first += bool(right and right[0])
            top5 += any(right)
            empty += not hits
            problem = "" if any(right) else "nothing found" if not hits else "no right source"
        else:
            answered += bool(hits)
            problem = "off-topic, but answered" if hits else ""
        if problem:
            print(f"{problem}: {q.query}")
            for h in hits:
                print(f"   {h.score:.3f} {h.title[:80]}")
    print(
        f"\nfirst {first}/{topics} · top 5 {top5}/{topics} · empty {empty}/{topics} · "
        f"noise {noise}/{total} hits · off-topic answered {answered}/{len(queries) - topics}"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
