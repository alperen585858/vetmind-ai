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


def test_approval_needs_each_note_on_the_approved_text_acknowledged(tmp_path: Path) -> None:
    """A side slip in the approved text is approved only knowingly; the acknowledgement is recorded."""
    c = _auth_client(tmp_path)
    vet, exp = _token(c, "vet@demo.local"), _token(c, "expert@demo.local")
    cid = _demo_upload_confirm_analyze(c, headers=_hdr(vet))
    repo = c.app.state.container.repo
    url = f"/api/v1/cases/{cid}/review"
    texts = {"edited_findings": "Sağ frontal lobda kitle izlenmektedir.", "edited_impression": "Sol frontal lobda kitle."}
    # A copy: the in-memory store hands out the stored object itself.
    before = repo.get_case(cid).model_copy(deep=True)

    res = c.post(url, json={"reviewer_id": "expert-demo", "action": "approve", **texts}, headers=_hdr(exp))
    assert res.status_code == 409, res.text
    detail = res.json()["detail"]
    assert detail["code"] == "final_look_unacknowledged"
    [note] = detail["notes"]
    assert (note["kind"], note["section"], note["sentence"]) == ("side", "impression", "Sol frontal lobda kitle.")
    assert repo.get_case(cid) == before  # refused: nothing changed

    # An acknowledgement of another sentence does not count.
    other = {"kind": "side", "section": "impression", "sentence": "Sağ frontal lobda kitle."}
    res = c.post(url, json={"reviewer_id": "expert-demo", "action": "approve", **texts, "acknowledged_notes": [other]}, headers=_hdr(exp))
    assert res.status_code == 409, res.text
    assert repo.get_case(cid) == before

    ack = {"kind": "side", "section": "impression", "sentence": " Sol frontal  lobda kitle. "}
    warning = "Grounding: unknown reference [F9] in impression"
    res = c.post(
        url,
        json={"reviewer_id": "expert-demo", "action": "approve", **texts, "acknowledged_notes": [ack], "acknowledged_warnings": [warning]},
        headers=_hdr(exp),
    )
    assert res.status_code == 200, res.text
    case = repo.get_case(cid)
    assert case.status.value == "approved"
    last = case.review_history[-1]
    assert [(n.kind, n.sentence) for n in last.acknowledged_notes] == [("side", " Sol frontal  lobda kitle. ")]
    assert last.acknowledged_warnings == [warning]
    [event] = [e for e in c.app.state.container.audit.list_events(limit=50) if e["event_type"] == "review.approve"]
    assert event["detail"] == "notes=side; open_warnings=1"  # kinds only, never the report text


def test_a_report_without_notes_is_approved_without_acknowledgement(tmp_path: Path) -> None:
    c = _auth_client(tmp_path)
    vet, exp = _token(c, "vet@demo.local"), _token(c, "expert@demo.local")
    cid = _demo_upload_confirm_analyze(c, headers=_hdr(vet))
    body = {"reviewer_id": "expert-demo", "action": "approve", "edited_findings": "Sağda kitle.", "edited_impression": "Sağ taraflı kitle."}
    res = c.post(f"/api/v1/cases/{cid}/review", json=body, headers=_hdr(exp))
    assert res.status_code == 200, res.text
    [event] = [e for e in c.app.state.container.audit.list_events(limit=50) if e["event_type"] == "review.approve"]
    assert event["detail"] is None


@pytest.mark.parametrize(
    ("findings", "expected"),
    [
        # A quoted source passage speaks about the literature, not this patient.
        ("Menenjiyom, yaşlı kedilerde en sık primer beyin tümörüdür [S1].", []),
        ("[kb-5] Atlas (benzerlik=0.738): İntrakraniyal menenjiyom, yaşlı kedilerde en sıktır.", []),
        # A sentence about this patient's findings is still checked, with or without a source.
        ("Kedide frontal lobda kitle izlenmektedir [F1][S1].", [("species", None, "dog")]),
        ("Kedide frontal lobda kitle izlenmektedir.", [("species", None, "dog")]),
    ],
)
def test_a_sentence_quoting_a_source_is_not_about_the_patient(findings: str, expected: list[tuple]) -> None:
    assert _look(findings, "Olağan.") == expected
