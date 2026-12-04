"""Negated and "normal" statements in Turkish / English clinical text.

Shared by retrieval (``drop_negated``: a statement of absence must not steer the search) and by
the draft consistency checks (app/llm/consistency.py). Embedding models barely see negation:
"disk kaynaklı bası izlenmedi" lands next to disc-compression sources, so a case of myelitis
*without* compression was handed disc-extrusion reports (scripts/rag_eval.py,
tl-myelitis-no-compression-dog).
"""

from __future__ import annotations

import re

NEGATED_RE = re.compile(
    # Negated verb forms only: "izlenmemiştir", "izlenmedi(ğinden)", "izlenmeden",
    # "bulunmamaktadır" — not the positive "izlenmektedir" / "bulunmaktadır".
    r"\b(?:izlen|saptan|görül|gözlen|tespit edil|bulun|rastlan|değerlendiril)"
    r"m[ae](?:d[ıi]|d[ae]n\b|m[ıi]ş|mekte|makta|z\b|y[ae]n)"
    r"|\byok(?:tur)?\b|\bolmaksızın\b|\bolmadan\b|\bdeğil\w*|\bdaha az olas\w*"
    r"|\bolağan\w*|\bkorunmuş\w*|\bdışlan\w*|\bekarte\b"
    r"|\bno\b|\bnot\b|\bwithout\b|\babsen(?:t|ce)\b|\bless likely\b|\bnegative for\b"
    r"|\bunremarkable\b|\bpreserved\b|\bruled out\b",
    re.I,
)

# "without X" negates only X: drop the phrase, keep the rest of the clause
# ("bası olmadan fokal T2 hiperintensitesi", "Bası izlenmeden uzun segment hiperintensite").
_WITHOUT_RE = re.compile(
    r"(?:[^\s,;.]+\s+){1,2}(?:olmadan|olmaksızın|\w+m[ae]d[ae]n)\b|\bwithout\s+(?:any\s+)?[^\s,;.]+(?:\s+[^\s,;.]+)?",
    re.I,
)
_SENTENCE_SPLIT_RE = re.compile(r"((?<=[.!?])\s+|\n+)")
_LIST_ITEM_MAX_WORDS = 4


def _reduce(sentence: str) -> str:
    """One sentence without its negated parts (see ``drop_negated``)."""
    kept: list[str] = []
    for clause in _WITHOUT_RE.sub(" ", sentence).split(";"):
        pieces = clause.split(",")
        out = list(pieces)
        for i in range(len(pieces) - 1, -1, -1):
            if not NEGATED_RE.search(pieces[i]):
                continue
            out[i] = ""
            j = i - 1
            while j >= 0 and len(pieces[j].split()) <= _LIST_ITEM_MAX_WORDS and not NEGATED_RE.search(pieces[j]):
                out[j] = ""
                j -= 1
        rest = " ".join(",".join(p for p in out if p.strip()).split()).strip(" ,.;")
        if rest:
            kept.append(rest)
    return "; ".join(kept)


def drop_negated(text: str) -> str:
    """``text`` without its negated / normal statements; other sentences stay exactly as written.

    Sentences and ";"-clauses that negate are dropped. In a comma list ending in a negation
    ("Disk herniasyonu, bası veya ekstrüzyon saptanmamıştır") the short items before it are the
    negated subjects and go too; a longer clause before the comma is kept
    ("uzun segment intramedüller hiperintensite ve şişme, bası izlenmedi"). "Without X"
    ("bası olmadan", "izlenmeden") drops only X."""
    parts = _SENTENCE_SPLIT_RE.split(text or "")
    out: list[str] = []
    for i in range(0, len(parts), 2):
        sentence, sep = parts[i], parts[i + 1] if i + 1 < len(parts) else ""
        if NEGATED_RE.search(sentence) or _WITHOUT_RE.search(sentence):
            sentence = _reduce(sentence)
        if sentence.strip():
            out.append(sentence + sep)
    return "".join(out).strip()
