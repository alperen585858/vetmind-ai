#!/usr/bin/env python3
"""Import the "Atlas of Small Animal CT and MRI" PDF into the RAG knowledge base.

The book is split along its own structure (chapter -> subsection -> topic heading, plus
figure-case captions per chapter and species); references, index and front matter are left
out. Region tags come from the book's sections (see app/rag/atlas_import.py). Sources are
added as not approved, like every other upload.

Run from backend/ (uses the same store and embedding as the app: pgvector on PostgreSQL,
data/rag_index.json on SQLite; bge-m3 through Ollama):

  python scripts/import_atlas_pdf.py ~/Desktop/atlas.pdf --dry-run          # preview only
  python scripts/import_atlas_pdf.py ~/Desktop/atlas.pdf                    # import
  python scripts/import_atlas_pdf.py ~/Desktop/atlas.pdf --chapters 2 3 4   # some sections
  python scripts/import_atlas_pdf.py --remove                               # take it out again

Re-running replaces the earlier import (every source id starts with "atlas-ctmri-").
The extracted text is the book's copyrighted text: --out writes it under data/ (git-ignored)
and nothing from the book belongs in the repository.
"""

from __future__ import annotations

import argparse
import json
import sys
import time
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from app.rag.atlas_import import SOURCE_PREFIX, AtlasSource, atlas_sources_from_pdf  # noqa: E402


def _summary(sources: list[AtlasSource]) -> str:
    chars = sum(len(s.passage) for s in sources)
    kinds = Counter(s.kind for s in sources)
    regions = Counter(r for s in sources for r in (s.regions or ("—",)))
    lines = [
        f"{len(sources)} sources ({kinds['text']} text topics, {kinds['figures']} figure cases), "
        f"{chars:,} characters",
        "regions: " + ", ".join(f"{r} {n}" for r, n in sorted(regions.items())),
    ]
    return "\n".join(lines)


def _open_store():  # noqa: ANN202
    from app.rag.ollama_embeddings import build_embedding_backend_with_status
    from app.rag.stores import build_vector_store, resolve_rag_store
    from app.settings import load_settings

    settings = load_settings()
    backend, status = build_embedding_backend_with_status()
    if status.active != "ollama":
        print(
            "WARNING: bge-m3 (Ollama) is not reachable, using hash embeddings. The book is in English and "
            "hash embeddings do not match Turkish queries to English text; start Ollama "
            "(ollama serve; ollama pull bge-m3) and run again.",
            file=sys.stderr,
        )
    store = build_vector_store(settings, backend)
    # Same as app start-up: read what the store holds (seed, clinic sources, earlier import),
    # so removing / replacing the atlas sees the existing rows and keeps everything else.
    store.load()
    return store, resolve_rag_store(settings), status


def _add_with_retry(store, rows: list[dict], tagger, attempts: int = 4) -> list:  # noqa: ANN001
    """Ollama now and then stalls on one request (read timeout); a retry goes through."""
    from app.rag.ollama_embeddings import OllamaEmbeddingError

    for attempt in range(1, attempts + 1):
        try:
            return store.add_documents_bulk(rows, tagger=tagger)
        except OllamaEmbeddingError as exc:
            if attempt == attempts:
                raise
            print(f"\n  {exc}; retrying ({attempt}/{attempts - 1})", file=sys.stderr)
            time.sleep(5 * attempt)
    return []


def main() -> int:
    from app.rag.vector_store import IndexReadOnlyError

    try:
        return _run()
    except IndexReadOnlyError as exc:  # embedding server down: the stored index is kept
        print(f"Stopped, nothing was changed. {exc}", file=sys.stderr)
        return 1


def _run() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("pdf", nargs="?", type=Path, help="the atlas PDF")
    parser.add_argument("--chapters", nargs="*", default=None, help='sections or chapters, e.g. "2 3 4.1"')
    parser.add_argument("--dry-run", action="store_true", help="parse and report only, do not import")
    parser.add_argument("--out", type=Path, help="also write the sources as JSON (keep it under data/)")
    parser.add_argument("--remove", action="store_true", help="remove the imported atlas sources and exit")
    parser.add_argument("--allow-hash", action="store_true", help="import even if bge-m3 is not reachable (not into an index bge-m3 built)")
    args = parser.parse_args()

    if args.remove:
        store, kind, _ = _open_store()
        n = store.remove_sources(SOURCE_PREFIX)
        print(f"Removed {n} atlas sources from the {kind} store.")
        return 0

    if args.pdf is None or not args.pdf.is_file():
        print("PDF not found. Usage: python scripts/import_atlas_pdf.py <atlas.pdf>", file=sys.stderr)
        return 1

    t0 = time.monotonic()
    sources = atlas_sources_from_pdf(str(args.pdf), chapters=args.chapters)
    print(f"Parsed in {time.monotonic() - t0:.0f} s")
    print(_summary(sources))
    if not sources:
        print("Nothing to import (wrong file or chapter filter?).", file=sys.stderr)
        return 1
    if args.out:
        args.out.parent.mkdir(parents=True, exist_ok=True)
        args.out.write_text(json.dumps([s.as_row() for s in sources], ensure_ascii=False, indent=1), encoding="utf-8")
        print(f"Wrote {args.out}")
    if args.dry_run:
        return 0

    store, kind, status = _open_store()
    if status.active != "ollama" and not args.allow_hash:
        print("Stopped: start Ollama with bge-m3, or pass --allow-hash.", file=sys.stderr)
        return 1
    from app.rag.source_cards import SourceCardTagger

    removed = store.remove_sources(SOURCE_PREFIX)
    if removed:
        print(f"Replaced the earlier import ({removed} sources).")
    t0 = time.monotonic()
    rows = [s.as_row() for s in sources]
    added = 0
    batch = 25
    for i in range(0, len(rows), batch):
        added += len(_add_with_retry(store, rows[i : i + batch], SourceCardTagger()))
        print(f"  {min(i + batch, len(rows))}/{len(rows)} sources embedded", end="\r", flush=True)
    chunks = sum(len(g) for g in store.sources(prefix=SOURCE_PREFIX))
    print(
        f"\nImported {added} sources ({chunks} chunks) into the {kind} store with {status.model} "
        f"in {time.monotonic() - t0:.0f} s. Store now holds {len(store)} chunks."
    )
    if kind == "json":
        print("The app reads data/rag_index.json at start-up: restart the backend to see the new sources.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
