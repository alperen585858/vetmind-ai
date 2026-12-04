"""First-vs-final measurement of the automatic revision round (app/evaluation/auto_revision.py).

A fake provider answers; no model runs."""

from __future__ import annotations

from pathlib import Path

from app.evaluation.auto_revision import render_pairs_markdown, run_pairs, summarize_pairs
from app.evaluation.llm_eval import load_eval_set
from app.rag.retriever import LexicalRagRetriever
from tests.test_llm_eval import GOOD, _provider, _set

TRAPS = Path(__file__).resolve().parents[1] / "eval" / "llm_eval_traps.json"
# GOOD puts the mass on the right, as the finding does; this one says left.
WRONG_SIDE = {**GOOD, "findings": GOOD["findings"].replace("Sağ frontal", "Sol frontal")}


def test_first_and_final_draft_of_one_generation_are_compared() -> None:
    results = run_pairs(_set("brain-mass-01"), _provider(WRONG_SIDE, GOOD), rag=LexicalRagRetriever())
    (r,) = results
    assert r.ok and r.round_ran and r.kept == "revised" and r.calls == 2
    assert "side" in r.first_issues and r.final_issues == []
    assert r.first_weight > r.final_weight
    s = summarize_pairs(results)
    assert s["with_fixable_issues"] == 1 and s["revised_kept"] == 1 and s["issues_final"] == 0


def test_a_clean_draft_costs_no_round_and_a_failure_is_recorded() -> None:
    clean, failed = run_pairs(_set("brain-mass-01"), _provider(GOOD, 503), rag=LexicalRagRetriever(), repeats=2)
    assert clean.ok and not clean.round_ran and clean.calls == 1
    assert not failed.ok and failed.error
    md = render_pairs_markdown([clean, failed], model="fake", set_name="seed")
    assert "İlk taslak" in md and "tur yok" in md and "hata:" in md


def test_trap_set_is_valid_and_synthetic() -> None:
    traps = load_eval_set(TRAPS)
    assert {c.id for c in traps.cases} >= {"trap-myelitis-no-compression", "trap-left-mass-size"}
    assert "SENTETİK" in traps.note
