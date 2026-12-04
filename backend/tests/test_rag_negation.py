"""Negated statements stay out of the retrieval query (app/rag/negation.py)."""

from __future__ import annotations

import pytest

from app.rag.negation import drop_negated
from app.rag.relevance import build_retrieval_query


@pytest.mark.parametrize(
    ("text", "kept"),
    [
        # the spine pattern of the first real cases: myelitis-like signal, no compression
        (
            "T12-L3 arasında uzun segment boyunca omurilik içi T2/STIR hiperintensitesi ve hafif şişme; "
            "disk kaynaklı bası izlenmedi.",
            "T12-L3 arasında uzun segment boyunca omurilik içi T2/STIR hiperintensitesi ve hafif şişme",
        ),
        # "without X" drops X only
        ("L4-L5 seviyesinde, bası olmadan omurilik içinde fokal T2 hiperintensitesi.",
         "L4-L5 seviyesinde, omurilik içinde fokal T2 hiperintensitesi"),
        ("Bası izlenmeden uzun segment hiperintensite.", "uzun segment hiperintensite"),
        # a negated list takes its short items with it
        ("Disk herniasyonu, bası veya ekstrüzyon saptanmamıştır.", ""),
        ("Omur gövdeleri ve hizalanma olağan.", ""),
        # positive statements stay exactly as written, including "izlenmektedir"
        ("T13-L1 seviyesinde ventral ekstradural disk materyali.", "T13-L1 seviyesinde ventral ekstradural disk materyali."),
        ("Sol frontal lobda kitle izlenmektedir, çevresinde ödem mevcuttur.",
         "Sol frontal lobda kitle izlenmektedir, çevresinde ödem mevcuttur."),
        ("Kitle izlenmektedir. Ödem yoktur.\nKanama olası.", "Kitle izlenmektedir. Kanama olası."),
    ],
)
def test_drop_negated(text: str, kept: str) -> None:
    assert drop_negated(text) == kept


def test_retrieval_query_leaves_out_negated_findings_and_history() -> None:
    q = build_retrieval_query(
        species="canine",
        modality="MR",
        region="THORACOLUMBAR",
        history="Arka bacak güçsüzlüğü. Travma öyküsü yok.",
        findings=[("Uzun segment intramedüller hiperintensite; disk kaynaklı bası izlenmedi.", "T12-L3")],
    )
    assert "intramedüller hiperintensite" in q and "güçsüzlüğü" in q
    assert "bası" not in q and "disk" not in q and "Travma" not in q
