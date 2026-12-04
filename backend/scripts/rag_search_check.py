#!/usr/bin/env python3
"""Knowledge-base free search on the live store: is the right chapter first, and what else shows?

Run where the real vector store is reachable (e.g. inside the Docker backend):
  docker compose exec backend python scripts/rag_search_check.py

Each query lists the title words its right answer must contain. Prints hit@1 / hit@3 and the
number of hits that match none of them ("noise"). Needs the CT/MRI atlas imported
(scripts/import_atlas_pdf.py) and a dense embedding backend; on the hash backend the numbers
are not meaningful.
"""

from __future__ import annotations

import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from app.container import AppContainer  # noqa: E402

# (query, any of these words in the title marks a right answer)
CHECKS: list[tuple[str, tuple[str, ...]]] = [
    ("feline hypertrophic cardiomyopathy radiograph", ("hypertrophic cardiomyopathy",)),
    ("köpek omurilik disk hernisi", ("disk extrusion", "disk protrusion", "disk herniation")),
    ("disk fıtığı", ("disk extrusion", "disk protrusion", "disk herniation", "disk degeneration")),
    ("mesane taşı", ("calculi", "urolith")),
    ("kedi kalp büyümesi", ("kardiyak", "cardiomyopathy", "cardiac", "cardiomegaly")),
    ("köpek karında sıvı", ("effusion",)),
    ("menenjiyom", ("meningioma",)),
    ("pnömotoraks", ("pneumothorax",)),
    ("kedi astım bronş", ("bronch", "asthma")),
]


def main() -> int:
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    rag = AppContainer().rag
    if not hasattr(rag, "search"):
        print("Lexical RAG mode: no free search to check.", file=sys.stderr)
        return 2
    at1 = at3 = noise = total = 0
    for query, words in CHECKS:
        hits = rag.search(query, top_k=5)
        right = [any(w in h.title.lower() for w in words) for h in hits]
        at1 += bool(right[:1] and right[0])
        at3 += any(right[:3])
        noise += right.count(False)
        total += len(hits)
        print(f"\n{'✓' if right[:1] and right[0] else '✗'} {query}")
        for ok, h in zip(right, hits):
            print(f"   {'·' if ok else '!'} {h.score:.3f} {h.title[:80]}")
    n = len(CHECKS)
    print(f"\nhit@1 {at1}/{n} · hit@3 {at3}/{n} · noise {noise}/{total} hits")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
