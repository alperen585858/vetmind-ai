"""English equivalents of Turkish query terms (for English reference-book sources)."""

from __future__ import annotations

from app.rag.query_terms import english_terms


def test_dictionary_terms_with_turkish_suffixes() -> None:
    terms = english_terms("C2–C3 seviyesinde ekstradural omurilik basısı")
    assert "spinal cord" in terms and "compression" in terms and "extradural" in terms


def test_clinical_signs_from_the_supplement() -> None:
    assert english_terms("köpek kusma ve karın ağrısı") == ["dog", "vomiting", "abdomen", "pain"]
    assert "head tilt" in english_terms("ani başlayan baş eğikliği")


def test_longest_term_wins_and_results_are_unique() -> None:
    terms = english_terms("servikal omurilik ve servikal omurilikte bası")
    assert terms.count("cervical spinal cord") == 1
    assert "spinal cord" not in terms  # covered by the longer term


def test_hedging_words_and_empty_input_add_nothing() -> None:
    assert "suspected" not in english_terms("şüpheli kitle")
    assert english_terms("") == []
