"""#412: the same anatomy name in Turkish capitals or decomposed Unicode finds the same term."""

import json
import unicodedata
from pathlib import Path

import pytest

import app.llm.anatomy_dictionary as anatomy
from app.llm.anatomy_dictionary import AnatomyDictionary
from app.schemas.enums import Species

REAL = Path(anatomy.__file__).parent / "data" / "VetMind_AI_Search_Dictionary.json"


def _upper_tr(text: str) -> str:
    return text.replace("i", "İ").replace("ı", "I").upper()


def _nfd(text: str) -> str:
    return unicodedata.normalize("NFD", text)


def _term(term_id: str, turkish: str, labels: list[str], *, species: str = "Her ikisi") -> dict:
    return {
        "Term_ID": term_id, "Turkish_Term": turkish, "Search_Labels": labels, "Category": ["A"],
        "Species": species, "Uncertain": False, "Source_Locations": [{"pdf_page": 1}], "External_Sources": [],
    }


def _dictionary(path: Path, terms: list[dict], ambiguous: dict | None = None) -> AnatomyDictionary:
    path.write_text(json.dumps({
        "metadata": {"Schema_Version": "t", "Count": len(terms), "Ambiguous_Query_Candidates": ambiguous or {}},
        "terms": terms,
    }), encoding="utf-8")
    return AnatomyDictionary(path)


@pytest.mark.parametrize("written", [
    "beyin sapı", "BEYİN SAPI", "Beyin Sapı", "  BEYİN   SAPI ",
    _nfd("beyin sapı"), _nfd("BEYİN SAPI"),
    "BEYİN SAPI".lower(),  # an upstream lower() leaves a combining dot behind
    "brainstem", "BRAINSTEM",
])
def test_every_spelling_finds_the_same_term(tmp_path: Path, written: str) -> None:
    d = _dictionary(tmp_path / "d.json", [
        _term("stem", "beyin sapı", ["beyin sapı", "brainstem"]), _term("liver", "karaciğer", ["karaciğer"]),
    ])
    match = d.resolve(written, species=Species.CANINE)
    assert match is not None and match.term_id == "stem"
    assert match.original_location == written
    assert d.resolve(_nfd("KARACİĞER"), species=Species.CANINE).term_id == "liver"


def test_spellings_that_meet_stay_unresolved(tmp_path: Path) -> None:
    d = _dictionary(
        tmp_path / "d.json",
        [_term("a", "kılıf", ["KILIF"]), _term("b", "kilif", [_nfd("kilif")]), _term("c", "iris", ["iris"])],
        ambiguous={"İRİS": ["c", "a"]},
    )
    for written in ("kılıf", "KILIF", "kilif", "iris", _nfd("İRİS")):
        assert d.resolve(written, species=Species.CANINE) is None, written
        assert d.unresolved_reason(written, species=Species.CANINE) == "ambiguous", written


def test_species_filter_holds_for_capitals(tmp_path: Path) -> None:
    d = _dictionary(tmp_path / "d.json", [_term("cat", "beyin", ["beyin"], species="Kedi")])
    assert d.unresolved_reason("BEYİN", species=Species.CANINE) == "species_mismatch"
    assert d.resolve("BEYİN", species=Species.FELINE).term_id == "cat"


def test_real_dictionary_is_found_in_every_spelling() -> None:
    d = AnatomyDictionary(REAL)
    labels = {
        label
        for term in json.loads(REAL.read_text(encoding="utf-8"))["terms"]
        for label in (*term["Search_Labels"], term["Turkish_Term"])
    }
    resolved = {
        (label, species): match.term_id
        for label in labels
        for species in (Species.CANINE, Species.FELINE)
        if (match := d.resolve(label, species=species)) is not None
    }
    assert len(resolved) > 500
    missed = [
        (label, name)
        for (label, species), term_id in resolved.items()
        for name, respell in (("TR capitals", _upper_tr), ("NFD", _nfd), ("capitals", str.upper),
                              ("NFD capitals", lambda s: _nfd(_upper_tr(s))))
        if (m := d.resolve(respell(label), species=species)) is None or m.term_id != term_id
    ]
    assert missed == []
