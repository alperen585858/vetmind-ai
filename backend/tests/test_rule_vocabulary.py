"""Written example phrases for the side, level and size rules (no case needed).

The rules feed the draft warnings, the notes a specialist must acknowledge before approval and the
comparison of models, so a phrase they miss is a missed slip and a phrase they misread stops a
sound report. New wording seen in a report belongs here first.
"""

from __future__ import annotations

import time
from types import SimpleNamespace

import pytest

from app.llm.consistency import _NOT_A_SIZE_RE, _levels, _sides, _sizes_mm, place_without_sides
from app.llm.grounding import _sentences
from app.validation.final_look import final_look

L, R, BOTH, NONE = {"left"}, {"right"}, {"left", "right"}, set()


@pytest.mark.parametrize(
    ("text", "sides"),
    [
        # every case ending of "sol" / "sağ", with or without an apostrophe
        *[(w, L) for w in ("sol", "solda", "soldan", "soldaki", "soldakinin", "sola", "solu", "solun", "soluna",
                           "solunda", "solundan", "solundaki", "solundadır", "SOLUNDA", "sol'da", "sol taraflı")],
        *[(w, R) for w in ("sağ", "sağda", "sağdan", "sağdaki", "sağdakinin", "sağa", "sağı", "sağın", "sağına",
                           "sağında", "sağından", "sağındaki", "sağındadır", "SAĞINDAN", "sağ’da", "sağ taraflı")],
        # Latin and English
        ("lobus sinister", L), ("sinistra", L), ("left-sided mass", L),
        ("lobus dexter", R), ("dextra", R), ("lobi dextri", R), ("dekstra", R), ("right-sided mass", R),
        # both sides
        *[(w, BOTH) for w in ("sağlı sollu nodüller", "iki yanlı", "iki yanda", "çift yanlı", "iki taraflı", "her iki böbrek",
                              "bilateral", "bilat. nodüller", "sağ ve sol böbrek", "both kidneys")],
        # words that only look like a side
        *[(w, NONE) for w in ("sağlam", "sağlıklı", "sağaltım", "sağrı", "solunum", "soluk", "solid kitle", "solüsyon",
                              "solgun", "solak", "iki yanıt", "dextrose", "asimetrik")],
        # how the patient lay is not where the lesion is
        *[(w, NONE) for w in ("Sağ lateral grafide", "sol lateral dekübitus", "sağ ve sol lateral grafiler", "sol yan yatış",
                              "right lateral recumbency", "left lateral radiograph", "sağ lateral ve VD grafilerde")],
        ("sağ lateral ventrikül", R), ("left lateral ventricle", L),
        ("Sağ lateral grafide sol akciğerde nodül", L),
        # where the midline is pushed is not where the lesion is
        ("Sağda kitle, orta hat sola kaymış", R),
        ("Sağ hemisferde kitle orta hattı sola doğru 3 mm itmektedir", R),
        ("Right-sided mass with midline shift to the left", R),
        ("Left mass with rightward shift", L),
        # … unless nothing else names a side
        ("Orta hat sola deviye", L), ("Soldan sağa kayma", R), ("midline shift to the right", R),
        # a denied symmetry is not "both sides"
        ("sağ tarafta simetrik değil", R),
        # "both" / "symmetric" next to one named side stay that side; "not symmetric" is no side
        ("Sol C6-C7 seviyesinde simetrik olmayan disk protrüzyonu", L),
        ("Left C6-C7 extrusion; both adjacent endplates normal", L),
        ("Sağ böbrekte kist, her iki üreter normal", R),
        ("simetrik olmayan genişleme", NONE), ("non-symmetric widening", NONE),
        ("simetrik genişleme", BOTH),
        # extension is a place, not a shift
        ("Kitle sola uzanmaktadır", L),
    ],
)
def test_sides(text: str, sides: set[str]) -> None:
    assert _sides(text) == sides


def test_the_place_without_its_side_knows_the_same_endings() -> None:
    assert place_without_sides("Frontal lobun solunda") == place_without_sides("Frontal lobun sağında") == "frontal lobun"


@pytest.mark.parametrize(
    ("text", "spans"),
    [
        # C1 = 1 … C7 = 7, T1 = 8 … T13 = 20, L1 = 21 … L7 = 27, S1 = 28
        *[(w, [(20, 21)]) for w in ("T13-L1", "T13–L1", "T13 - L1", "Th13-L1", "TH13–L1", "T13 ile L1 arası", "T13 to L1",
                                    "T13'ten L1'e")],
        ("Th 12-13", [(19, 20)]), ("T12-13", [(19, 20)]), ("L7-S1", [(27, 28)]),
        ("C2-C3-C4", [(2, 4)]), ("L4-5-6", [(24, 26)]),
        *[(w, [(24, 24)]) for w in ("L4 vertebra", "L4 seviyesinde", "L4 düzeyi", "vertebra L4", "L4'te kırık", "L4’teki lezyon",
                                    "L4 korpusunda", "L4 spinal segmenti", "L4 pedikülü", "L4 nerve root",
                                    "4. lomber vertebra", "4. lumbar vertebra", "4th lumbar vertebra")],
        ("7. servikal vertebra", [(7, 7)]), ("13. torakal omur", [(20, 20)]),
        ("T12, T13 ve L1 vertebralarda", [(19, 19), (20, 20), (21, 21)]),
        ("T1 ve T2 vertebralar", [(8, 8), (9, 9)]),
        ("T1-T2 düzeyinde", [(8, 9)]), ("T2 vertebra", [(9, 9)]),
        # MR sequences are not vertebrae
        *[(w, []) for w in ("T2 hiperintens", "T1 ağırlıklı", "T1-T2 ağırlıklı görüntüler", "T1 ve T2 ağırlıklı", "T1/T2 sekansları",
                            "T1 ile T2 ağırlıklı seriler", "T1-T2 weighted", "T2'de hiperintens", "T2 spinal kordda sinyal",
                            "T2-FLAIR", "T2/STIR")],
        ("T2, L3 düzeyinde hiperintens", [(23, 23)]),
        # numbers no dog or cat has
        ("L9 vertebra", []), ("T15-T16", []), ("9. lomber vertebra", []),
        ("Cd1-Cd2", []), ("4. ventrikül", []), ("1. lomber omurga olağan", []),
    ],
)
def test_levels(text: str, spans: list[tuple[int, int]]) -> None:
    assert sorted((a, b) for _, a, b in _levels(text)) == spans


@pytest.mark.parametrize(
    ("text", "sizes"),
    [
        *[(w, [12.0]) for w in ("12 mm", "12mm", "12 MM", "1,2 cm", "1.2 cm", "12 mm'lik", "12 mm’lik", "12 mmlik", "12 milimetre",
                                "12 milimetrelik", "12 milimlik", "1,2 santimetrelik", "1,2 santimlik", "Ø12 mm", "~12 mm",
                                "12 millimeters", "1.2 centimetre")],
        *[(w, [12.0, 8.0]) for w in ("12x8 mm", "12 × 8 mm", "12 mm x 8 mm", "12 by 8 mm", "1,2 x 0,8 cm")],
        *[(w, [12.0, 14.0]) for w in ("12-14 mm", "12–14 mm", "12 ila 14 mm", "12 to 14 mm")],
        ("12x8x5 mm", [12.0, 8.0, 5.0]),
        ("L4-L5 düzeyinde 12 mm", [12.0]), ("Seri 3 - 12 mm nodül", [12.0]),
        # areas, volumes and "millimetric" are not a length
        *[(w, []) for w in ("12 mm²", "3 cm³", "3 cm3", "12 milimetrekare", "3 santimetreküp", "1 milimetrik odak")],
    ],
)
def test_sizes(text: str, sizes: list[float]) -> None:
    assert [round(mm, 3) for _, mm in _sizes_mm(text)] == sizes


@pytest.mark.parametrize(
    "text",
    ["Kesit kalınlığı 3 mm", "Slice spacing 3 mm", "Voksel boyutu 0,5 mm", "Voxel size 0.5 mm", "Slab 3 mm", "Kolimasyon 1 mm",
     "1 mm rekonstrüksiyon", "Field of view 20 cm", "FOV 20 cm"],
)
def test_scan_settings_are_not_lesion_sizes(text: str) -> None:
    assert _NOT_A_SIZE_RE.search(text)


def test_a_number_that_opens_a_sentence_is_kept_and_a_list_number_is_not() -> None:
    assert _sentences("12 mm çaplı kitle. 1,2 cm nodül.") == ["12 mm çaplı kitle.", "1,2 cm nodül."]
    assert _sentences("4. lomber vertebrada kırık.") == ["4. lomber vertebrada kırık."]
    assert _sentences("1. Sağda kitle.\n2) solda kist.\n- 3 mm nodül.\n• Kist.") == [
        "Sağda kitle.", "solda kist.", "3 mm nodül.", "Kist.",
    ]
    assert _sentences("1. solda kist [F1].") == ["solda kist [F1]."]
    assert _sentences("1.1. Sağda kitle.") == ["Sağda kitle."]
    assert _sentences("3. ventrikül geniş.") == ["3. ventrikül geniş."]


@pytest.mark.parametrize("piece", ["L4, ", "L4-", "1-", "1 ila ", "1x", "1 x ", "12 ", "1. ", "-*. ", "sola 3 ", "sağ ve ", "1.1."])
def test_repeated_text_from_a_model_is_read_quickly(piece: str) -> None:
    """An unbounded chain took 17 s ("L4, ") and 2 s per 4000 characters ("1-"), growing with the square."""
    text = piece * (20_000 // len(piece))
    start = time.perf_counter()
    for read in (_levels, _sides, _sizes_mm, _sentences):
        read(text)
    assert time.perf_counter() - start < 3


def _notes(findings: str, impression: str) -> list[tuple]:
    case = SimpleNamespace(species="canine", clinical_history_structured=None)
    return [(n.kind, n.said, n.expected) for n in final_look(technique="", findings=findings, impression=impression, case=case)]


@pytest.mark.parametrize(
    ("findings", "impression", "expected"),
    [
        ("Trakeanın solunda kitle izlenmektedir.", "Trakeanın sağında kitle.", [("side", "right", "left")]),
        ("Sağ lateral grafide sol kranial lobda nodül.", "Sağ kranial lobda nodül.", [("side", "right", "left")]),
        ("Sağda kitle, orta hat sola kaymış.", "Sol hemisferde kitle.", [("side", "left", "right")]),
        ("Orta hat sola kaymış.", "Orta hatta sağa kayma.", [("side", "right", "left")]),
        ("Th13-L1 düzeyinde ekstrüzyon.", "L4'te ekstrüzyon.", [("level", "L4", "Th13-L1")]),
        ("12 mm çaplı kitle izlenmektedir.", "21 milimetrelik kitle.", [("size", "21 milimetrelik", "12 mm")]),
    ],
)
def test_slips_in_other_words_are_pointed_out(findings: str, impression: str, expected: list[tuple]) -> None:
    assert _notes(findings, impression) == expected


@pytest.mark.parametrize(
    ("findings", "impression"),
    [
        ("Sol akciğerde nodül.", "Sağ lateral grafide seçilen nodül."),
        ("Sağ hemisferde kitle.", "Kitleye bağlı orta hatta sola kayma."),
        ("Sağ hemisferde kitle, orta hat sola kaymış.", "Sağda kitle; orta hat sola deviye."),
        ("Sağlı sollu nodüller.", "Solda baskın nodüller."),
        ("L4-L5 düzeyinde protrüzyon.", "4. lomber vertebra kaudalinde protrüzyon."),
        ("L4-L5 düzeyinde lezyon.", "T1-T2 ağırlıklı görüntülerde hiperintens lezyon."),
        ("12-14 mm nodüller.", "En küçüğü 12 mm olan nodüller."),
    ],
)
def test_sound_reports_in_other_words_are_left_alone(findings: str, impression: str) -> None:
    assert _notes(findings, impression) == []
