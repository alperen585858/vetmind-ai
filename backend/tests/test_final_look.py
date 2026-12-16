"""The last look at a report before a specialist approves it: slips between its own parts."""

from __future__ import annotations

from pathlib import Path
from types import SimpleNamespace

import pytest

from app.validation.final_look import final_look
from tests.test_care_alerts import _auth_client, _demo_upload_confirm_analyze, _hdr, _token

DOG = SimpleNamespace(species="canine", clinical_history_structured=SimpleNamespace(sex="Dişi"))


def _look(findings: str, impression: str, technique: str = "", case: object = DOG) -> list[tuple]:
    notes = final_look(technique=technique, findings=findings, impression=impression, case=case)
    return [(n.kind, n.said, n.expected) for n in notes]


@pytest.mark.parametrize(
    ("findings", "impression", "expected"),
    [
        ("Sağ frontal lobda 12 mm kitle izlenmektedir.", "Sol frontal lobda kitle.", [("side", "left", "right")]),
        ("Mass in the left lung lobe.", "Right lung mass.", [("side", "right", "left")]),
        ("T12-T13 düzeyinde disk ekstrüzyonu.", "L4-L5 düzeyinde disk ekstrüzyonu.", [("level", "L4-L5", "T12-T13")]),
        ("Dalakta 12 mm nodül.", "Dalakta 21 mm nodül.", [("size", "21 mm", "12 mm")]),
        ("Karaciğer olağan.", "Kedide belirgin patoloji yok.", [("species", None, "dog")]),
        ("Olağan.", "Kısırlaştırılmış erkek köpekte normal tetkik.", [("sex", None, "female")]),
    ],
)
def test_a_slip_is_pointed_out(findings: str, impression: str, expected: list[tuple]) -> None:
    assert _look(findings, impression) == expected


@pytest.mark.parametrize(
    ("findings", "impression"),
    [
        # agreeing, in other words
        ("Sağda 12 mm kitle, T12-T13 düzeyinde.", "Sağ taraflı 1,2 cm kitle (T13 düzeyi)."),
        # both sides described: the conclusion may pick one
        ("Solda 5 mm, sağda 9 mm nodül.", "Sağda 9 mm nodül."),
        ("Bilateral nodüller.", "Solda baskın nodüller."),
        # the other side is only mentioned as clear
        ("Sağda kitle izlenmektedir. Solda kitle izlenmedi.", "Sağda kitle."),
        ("Sağda kitle izlenmektedir.", "Sağda kitle; solda patoloji izlenmedi."),
        # nothing to compare with
        ("Kitle izlenmektedir.", "Solda 14 mm kitle, L2 düzeyinde."),
        # slice thickness is not a lesion size
        ("Kesit kalınlığı 3 mm.", "8 mm kitle."),
        # breathing is not "left", healthy is not "right"
        ("Solunum artefaktı. Sağ böbrekte kist.", "Sağlam kortikal sınırlar, sağda kist."),
        ("", ""),
    ],
)
def test_sound_reports_are_left_alone(findings: str, impression: str) -> None:
    assert _look(findings, impression) == []


def test_the_side_that_is_stated_wins_over_the_side_that_is_clear() -> None:
    found = _look("Sağda kitle izlenmektedir. Solda kitle izlenmedi.", "Solda kitle.")
    assert found == [("side", "left", "right")]


def test_citations_are_not_shown_and_the_list_stays_short() -> None:
    notes = final_look(technique="", findings="Sağda kitle.", impression="Solda kitle [F1]. " * 20, case=DOG)
    assert len(notes) == 6
    assert "[F1]" not in notes[0].sentence


def test_only_a_specialist_with_access_gets_it_and_nothing_is_saved(tmp_path: Path) -> None:
    c = _auth_client(tmp_path)
    vet, exp = _token(c, "vet@demo.local"), _token(c, "expert@demo.local")
    cid = _demo_upload_confirm_analyze(c, headers=_hdr(vet))
    url = f"/api/v1/cases/{cid}/report/final-look"
    body = {"technique": "", "findings": "Sağda kitle.", "impression": "Solda kitle."}
    before = c.app.state.container.repo.get_case(cid)
    assert c.post(url, json=body, headers=_hdr(vet)).status_code == 403
    assert c.post(url, json=body).status_code == 401
    assert c.post("/api/v1/cases/case-none/report/final-look", json=body, headers=_hdr(exp)).status_code == 404
    res = c.post(url, json=body, headers=_hdr(exp))
    assert res.status_code == 200, res.text
    assert [(n["kind"], n["said"], n["expected"]) for n in res.json()] == [("side", "left", "right")]
    assert c.app.state.container.repo.get_case(cid) == before
