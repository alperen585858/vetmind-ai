"""#347, #411: finished measurements and key images stay on the case; only their author deletes them."""

from pathlib import Path

import pytest
from fastapi import HTTPException

from app.auth.principal import AuthPrincipal
from app.schemas.case import ViewerMarkCreate
from tests.test_phase6_e2e_journey import _auth_client, _demo_upload_confirm_analyze, _hdr, _token

# ``sop_instance_uid`` comes from the case itself (``_distance``): marks on foreign slices are refused.
DISTANCE = {
    "kind": "distance",
    "sop_instance_uid": "1.2.3.4",
    "frame_index": 0,
    "points": [{"x": 10, "y": 20}, {"x": 110, "y": 20}],
    "value": 42.5,
    "unit": "mm",
    "label": "42.5 mm",
}


def _sop(c, cid: str) -> str:  # noqa: ANN001
    return c.app.state.container.repo.get_case(cid).dicom_study.series[0].instances[0].sop_instance_uid


def _distance(c, cid: str) -> dict:  # noqa: ANN001
    return {**DISTANCE, "sop_instance_uid": _sop(c, cid)}


def _url(cid: str, mark_id: str = "") -> str:
    return f"/api/v1/cases/{cid}/marks" + (f"/{mark_id}" if mark_id else "")


def test_marks_survive_a_new_read_and_only_the_author_deletes(tmp_path: Path) -> None:
    c = _auth_client(tmp_path)
    vet, exp = _token(c, "vet@demo.local"), _token(c, "expert@demo.local")
    cid = _demo_upload_confirm_analyze(c, headers=_hdr(vet))
    updated_before = c.app.state.container.repo.get_case(cid).updated_at

    res = c.post(_url(cid), json=_distance(c, cid), headers=_hdr(exp))
    assert res.status_code == 200, res.text
    [mark] = res.json()
    assert mark["author_subject"] == "expert@demo.local" and mark["value"] == 42.5

    # A new request (reload, another device) reads them back from the store.
    assert [m["mark_id"] for m in c.get(_url(cid), headers=_hdr(exp)).json()] == [mark["mark_id"]]
    stored = c.app.state.container.repo.get_case(cid)
    assert stored.viewer_marks[0].points[1].x == 110
    # Measuring is not case activity: the case does not jump up anyone's list.
    assert stored.updated_at == updated_before

    # Another reader sees the mark but cannot delete it, and adds their own.
    cases = c.app.state.container.cases
    second = AuthPrincipal(subject="second-reader@demo.local", role="expert", via="jwt", clinic_id=stored.clinic_id)
    with pytest.raises(HTTPException) as refused:
        cases.delete_viewer_mark(cid, mark["mark_id"], principal=second)
    assert refused.value.status_code == 403
    arrow = ViewerMarkCreate(kind="arrow", sop_instance_uid=_sop(c, cid), points=[{"x": 5, "y": 5}], color="red")
    marks = cases.add_viewer_mark(cid, arrow, principal=second)
    assert [m.author_subject for m in marks] == ["expert@demo.local", "second-reader@demo.local"]

    res = c.delete(_url(cid, mark["mark_id"]), headers=_hdr(exp))
    assert res.status_code == 200, res.text
    assert [m["author_subject"] for m in res.json()] == ["second-reader@demo.local"]
    assert c.delete(_url(cid, mark["mark_id"]), headers=_hdr(exp)).json()["detail"]["code"] == "mark_not_found"


def test_vets_and_other_clinics_neither_read_nor_write_marks(tmp_path: Path) -> None:
    c = _auth_client(tmp_path)
    vet, exp, vet_b = (_token(c, e) for e in ("vet@demo.local", "expert@demo.local", "vet-b@demo.local"))
    cid = _demo_upload_confirm_analyze(c, headers=_hdr(vet))
    assert c.post(_url(cid), json=_distance(c, cid), headers=_hdr(exp)).status_code == 200

    # Working marks are the radiologists', like the draft.
    assert c.get(_url(cid), headers=_hdr(vet)).status_code == 403
    assert c.post(_url(cid), json=_distance(c, cid), headers=_hdr(vet)).status_code == 403
    assert c.get(_url(cid), headers=_hdr(vet_b)).status_code == 403
    assert c.get(f"/api/v1/cases/{cid}", headers=_hdr(vet)).json()["viewer_marks"] == []
    assert len(c.get(f"/api/v1/cases/{cid}", headers=_hdr(exp)).json()["viewer_marks"]) == 1


def test_marks_freeze_with_the_approved_report(tmp_path: Path) -> None:
    c = _auth_client(tmp_path)
    vet, exp = _token(c, "vet@demo.local"), _token(c, "expert@demo.local")
    cid = _demo_upload_confirm_analyze(c, headers=_hdr(vet))
    [mark] = c.post(_url(cid), json=_distance(c, cid), headers=_hdr(exp)).json()
    res = c.post(
        f"/api/v1/cases/{cid}/review",
        json={"reviewer_id": "x", "action": "approve"},
        headers=_hdr(exp),
    )
    assert res.status_code == 200, res.text

    add = c.post(_url(cid), json=_distance(c, cid), headers=_hdr(exp))
    assert add.status_code == 409 and add.json()["detail"]["code"] == "marks_locked"
    delete = c.delete(_url(cid, mark["mark_id"]), headers=_hdr(exp))
    assert delete.status_code == 409 and delete.json()["detail"]["code"] == "marks_locked"
    assert len(c.get(_url(cid), headers=_hdr(exp)).json()) == 1


def test_bad_marks_are_refused(tmp_path: Path) -> None:
    c = _auth_client(tmp_path)
    vet, exp = _token(c, "vet@demo.local"), _token(c, "expert@demo.local")
    cid = _demo_upload_confirm_analyze(c, headers=_hdr(vet))
    for bad in (
        {**DISTANCE, "kind": "circle"},
        {**DISTANCE, "points": []},
        {**DISTANCE, "points": [{"x": 1, "y": 1}] * 13},
        {**DISTANCE, "label": "x" * 121},
        {**DISTANCE, "author_subject": "someone-else"},
        {**DISTANCE, "kind": "key"},
    ):
        assert c.post(_url(cid), json=bad, headers=_hdr(exp)).status_code == 422, bad
    assert c.get(_url(cid), headers=_hdr(exp)).json() == []


def test_a_mark_on_a_slice_of_another_study_is_refused(tmp_path: Path) -> None:
    c = _auth_client(tmp_path)
    vet, exp = _token(c, "vet@demo.local"), _token(c, "expert@demo.local")
    cid = _demo_upload_confirm_analyze(c, headers=_hdr(vet))
    for body in (DISTANCE, {"kind": "key", "sop_instance_uid": "1.2.3.4"}):
        res = c.post(_url(cid), json=body, headers=_hdr(exp))
        assert res.status_code == 422, res.text
        assert res.json()["detail"]["code"] == "mark_unknown_slice"
    assert c.get(_url(cid), headers=_hdr(exp)).json() == []


def test_key_images_are_kept_once_per_reader_and_freeze_with_the_report(tmp_path: Path) -> None:
    c = _auth_client(tmp_path)
    vet, exp = _token(c, "vet@demo.local"), _token(c, "expert@demo.local")
    cid = _demo_upload_confirm_analyze(c, headers=_hdr(vet))
    key = {"kind": "key", "sop_instance_uid": _sop(c, cid), "label": "T2 · #1"}
    [first] = c.post(_url(cid), json=key, headers=_hdr(exp)).json()
    # A double click does not list the slice twice; another reader's key image is their own.
    assert [m["mark_id"] for m in c.post(_url(cid), json=key, headers=_hdr(exp)).json()] == [first["mark_id"]]
    stored = c.app.state.container.repo.get_case(cid)
    second = AuthPrincipal(subject="second-reader@demo.local", role="expert", via="jwt", clinic_id=stored.clinic_id)
    assert len(c.app.state.container.cases.add_viewer_mark(cid, ViewerMarkCreate(**key), principal=second)) == 2

    approved = c.post(
        f"/api/v1/cases/{cid}/review", json={"reviewer_id": "x", "action": "approve"}, headers=_hdr(exp)
    )
    assert approved.status_code == 200, approved.text
    assert c.delete(_url(cid, first["mark_id"]), headers=_hdr(exp)).status_code == 409
    assert [m["kind"] for m in c.get(_url(cid), headers=_hdr(exp)).json()] == ["key", "key"]
