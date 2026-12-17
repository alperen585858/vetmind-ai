#!/usr/bin/env python3
"""Do bge-m3 vectors from the configured embedding server match the ones Ollama produced?

Same weights do not guarantee the same vectors (tokenizer, pooling, precision, runtime). This
re-embeds the texts of a cache written by ``scripts/rag_eval.py --embed-cache`` (Ollama's
bge-m3 vectors) through the server in ``VETMIND_RAG_EMBEDDING*`` and compares:

- cosine between the two vectors of each text (1.0 = identical direction);
- nearest-neighbour agreement: for every text as a query, the overlap of its top-k neighbours
  among all cached texts, computed once with each set of vectors.

Run (llama-server on the workstation; its origin must be trusted):
  cd backend
  VETMIND_RAG_EMBEDDING=openai VETMIND_RAG_EMBEDDING_URL=http://<ip>:8081/v1 \\
  VETMIND_TRUSTED_MODEL_ORIGINS=http://<ip>:8081 \\
  .venv/bin/python scripts/embedding_compat.py --cache data/rag_embed_cache.json
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import time
from datetime import datetime
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from app.rag.ollama_embeddings import OllamaEmbeddingBackend  # noqa: E402


def neighbour_overlap(a: np.ndarray, b: np.ndarray, k: int) -> tuple[float, float]:
    """Mean top-k overlap and top-1 agreement; rows are unit vectors, a text is not its own neighbour."""
    def top(m: np.ndarray) -> np.ndarray:
        sims = m @ m.T
        np.fill_diagonal(sims, -np.inf)
        return np.argsort(-sims, axis=1)[:, :k]

    ta, tb = top(a), top(b)
    overlap = np.mean([len(set(x) & set(y)) / k for x, y in zip(ta, tb)])
    return float(overlap), float(np.mean(ta[:, 0] == tb[:, 0]))


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--cache", type=Path, default=ROOT / "data" / "rag_embed_cache.json")
    ap.add_argument("--limit", type=int, default=0, help="first N texts only (0 = all)")
    ap.add_argument("--k", type=int, default=10)
    ap.add_argument("--out", type=Path, default=ROOT / "eval" / "results")
    args = ap.parse_args()

    if os.getenv("VETMIND_RAG_EMBEDDING", "").strip().lower() != "openai":
        ap.error("set VETMIND_RAG_EMBEDDING=openai and VETMIND_RAG_EMBEDDING_URL (the server to check)")
    reference: dict[str, list[float]] = json.loads(args.cache.read_text(encoding="utf-8"))
    texts = list(reference)[: args.limit or None]
    backend = OllamaEmbeddingBackend(
        os.getenv("VETMIND_RAG_EMBEDDING_MODEL", "bge-m3"),
        api="openai", base_url=os.getenv("VETMIND_RAG_EMBEDDING_URL", ""), cache_size=len(texts) + 1,
    )
    started = time.perf_counter()
    got = np.asarray(backend.embed_many(texts), dtype=np.float64)
    seconds = time.perf_counter() - started
    ref = np.asarray([reference[t] for t in texts], dtype=np.float64)
    ref /= np.linalg.norm(ref, axis=1, keepdims=True)

    cos = np.sum(ref * got, axis=1)
    overlap, top1 = neighbour_overlap(ref, got, args.k)
    worst = np.argsort(cos)[:3]
    lines = [
        "# bge-m3: embedding server vs. cached Ollama vectors",
        "",
        f"Server: `{backend.base_url}` (`{backend.model}`), cache: `{args.cache.name}`, texts: {len(texts)}",
        "",
        "| Measure | Value |",
        "|---|---|",
        f"| Cosine, mean | {cos.mean():.6f} |",
        f"| Cosine, min | {cos.min():.6f} |",
        f"| Cosine, 1st percentile | {np.percentile(cos, 1):.6f} |",
        f"| Texts below 0.999 / 0.99 | {int((cos < 0.999).sum())} / {int((cos < 0.99).sum())} |",
        f"| Top-{args.k} neighbour overlap | {overlap:.1%} |",
        f"| Same nearest neighbour | {top1:.1%} |",
        f"| Embedding time | {seconds:.1f} s ({len(texts) / seconds:.1f} texts/s) |",
        "",
        "Lowest-cosine texts (first 80 characters):",
        "",
        *[f"- {cos[i]:.6f}: {texts[i][:80]!r}" for i in worst],
    ]
    report = "\n".join(lines) + "\n"
    print(report)
    args.out.mkdir(parents=True, exist_ok=True)
    path = args.out / f"embcompat-{datetime.now():%Y%m%d-%H%M%S}.md"
    path.write_text(report, encoding="utf-8")
    print(f"wrote {path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
