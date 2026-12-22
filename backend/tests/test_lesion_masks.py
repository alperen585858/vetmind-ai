"""Painted lesions: kept with the case, for radiologists, changed by their author, frozen on approval."""

from pathlib import Path

import pytest
from fastapi import HTTPException

from app.auth.principal import AuthPrincipal
from app.dicom.fixtures import brain_mri_multisequence_files
from app.schemas.enums import Modality
from app.schemas.lesion_mask import LesionMaskInput
from tests.test_phase6_e2e_journey import _auth_client, _hdr, _token


def _case(c, cid: str):  # noqa: ANN001, ANN202
    return c.app.state.container.repo.get_case(cid)


def _body(c, cid: str, *, series: int = 0, slices: int = 2, runs=(3, 4)) -> dict:  # noqa: ANN001
    instances = _case(c, cid).dicom_study.series[series].instances[:slices]
    return {
        "label": "Kitle",
        "slices": [
            {"sop_instance_uid": i.sop_instance_uid, "rows": i.rows, "columns": i.columns, "runs": list(runs)}
            for i in instances
        ],
    }


def _url(cid: str, mask_id: str = "") -> str:
    return f"/api/v1/cases/{cid}/lesion-masks" + (f"/{mask_id}" if mask_id else "")


def _start(tmp_path: Path):  # noqa: ANN202
    c = _auth_client(tmp_path)
    vet, exp = _token(c, "vet@demo.local"), _token(c, "expert@demo.local")
    # Two synthetic MR series with full geometry tags; the demo study has none.
    up = c.post(
        "/api/v1/dicom/upload",
        data={"patient_name": "SynthPax", "species": "canine", "clinical_history": "Synthetic."},
        files=[("files", (name, data, "application/dicom")) for name, data in brain_mri_multisequence_files()],
        headers=_hdr(vet),
    )
    assert up.status_code == 201, up.text
    conf = c.post(
        f"/api/v1/dicom/ingestions/{up.json()['ingest_id']}/confirm",
        json={
            "accept_suggestion": True,
            "owner_name": "Demo Owner",
            "owner_email": "owner@demo.local",
            "owner_email_consent": True,
            "imaging_source_permission_verified": True,
            "imaging_analysis_consent_verified": True,
        },
        headers=_hdr(vet),
    )
    assert conf.status_code == 200, conf.text
    cid = conf.json()["case_id"]
    assert c.post(f"/api/v1/cases/{cid}/analyze", headers=_hdr(vet)).status_code == 200
    return c, _hdr(vet), _hdr(exp), cid


def test_a_lesion_is_kept_changed_and_deleted_by_its_author(tmp_path: Path) -> None:
    c, _, exp, cid = _start(tmp_path)
    res = c.post(_url(cid), json=_body(c, cid), headers=exp)
    assert res.status_code == 200, res.text
    [mask] = res.json()
    # The T2 series: 0.5 x 0.5 mm pixels, 3 mm between slices; 2 slices of 4 voxels.
    assert (mask["voxel_count"], mask["volume_problem"]) == (8, None)
    assert mask["volume_mm3"] == pytest.approx(8 * 0.5 * 0.5 * 3)
    assert c.get(_url(cid), headers=exp).json() == [mask]

    second = AuthPrincipal(
        subject="second-reader@demo.local", role="expert", via="jwt", clinic_id=_case(c, cid).clinic_id
    )
    with pytest.raises(HTTPException) as refused:
        c.app.state.container.cases.delete_lesion_mask(cid, mask["mask_id"], principal=second)
    assert refused.value.status_code == 403

    wider = {**_body(c, cid, runs=(3, 6)), "revision": 1}
    [changed] = c.put(_url(cid, mask["mask_id"]), json=wider, headers=exp).json()
    assert (changed["voxel_count"], changed["revision"], changed["created_at"]) == (12, 2, mask["created_at"])
    stale = c.put(_url(cid, mask["mask_id"]), json=wider, headers=exp)
    assert stale.status_code == 409 and stale.json()["detail"]["code"] == "mask_changed"

    assert c.delete(_url(cid, mask["mask_id"]), headers=exp).json() == []
    assert c.delete(_url(cid, mask["mask_id"]), headers=exp).status_code == 404


def test_vets_and_other_clinics_neither_read_nor_write(tmp_path: Path) -> None:
    c, vet, exp, cid = _start(tmp_path)
    body = _body(c, cid)
    [mask] = c.post(_url(cid), json=body, headers=exp).json()
    for who in (vet, _hdr(_token(c, "vet-b@demo.local"))):
        assert c.get(_url(cid), headers=who).status_code == 403
        assert c.post(_url(cid), json=body, headers=who).status_code == 403
        assert c.put(_url(cid, mask["mask_id"]), json={**body, "revision": 1}, headers=who).status_code == 403
        assert c.delete(_url(cid, mask["mask_id"]), headers=who).status_code == 403

    # A reader of another clinic has the right role, and still does not reach the case.
    other = AuthPrincipal(subject="reader@other.local", role="expert", via="jwt", clinic_id="clinic-other")
    cases = c.app.state.container.cases
    for call in (
        lambda: cases.list_lesion_masks(cid, principal=other),
        lambda: cases.add_lesion_mask(cid, LesionMaskInput(**body), principal=other),
        lambda: cases.delete_lesion_mask(cid, mask["mask_id"], principal=other),
    ):
        with pytest.raises(HTTPException) as refused:
            call()
        assert refused.value.status_code in {403, 404}
    assert len(_case(c, cid).lesion_masks) == 1


def test_lesions_freeze_with_the_approved_report_and_stay_out_of_case_responses(tmp_path: Path) -> None:
    c, vet, exp, cid = _start(tmp_path)
    body = _body(c, cid)
    [mask] = c.post(_url(cid), json=body, headers=exp).json()
    for who in (vet, exp):
        assert c.get(f"/api/v1/cases/{cid}", headers=who).json()["lesion_masks"] == []
    approved = c.post(f"/api/v1/cases/{cid}/review", json={"reviewer_id": "x", "action": "approve"}, headers=exp)
    assert approved.status_code == 200, approved.text
    assert approved.json()["lesion_masks"] == []
    for res in (
        c.post(_url(cid), json=body, headers=exp),
        c.put(_url(cid, mask["mask_id"]), json={**body, "revision": 1}, headers=exp),
        c.delete(_url(cid, mask["mask_id"]), headers=exp),
    ):
        assert res.status_code == 409 and res.json()["detail"]["code"] == "marks_locked"
    # Leaving them out of the answers did not remove them from the case.
    assert c.get(_url(cid), headers=exp).json() == [mask]


def test_masks_that_do_not_fit_the_images_are_refused(tmp_path: Path) -> None:
    c, _, exp, cid = _start(tmp_path)
    good = _body(c, cid)
    first = good["slices"][0]
    size = first["rows"] * first["columns"]

    def refused(body: dict) -> str | None:
        res = c.post(_url(cid), json=body, headers=exp)
        assert res.status_code == 422, res.text
        detail = res.json()["detail"]
        return detail.get("code") if isinstance(detail, dict) else None

    assert refused({"slices": [{**first, "sop_instance_uid": "1.2.3.4"}]}) == "mark_unknown_slice"
    assert refused({"slices": [{**first, "rows": first["rows"] + 1}]}) == "mask_wrong_size"
    both = [*good["slices"], *_body(c, cid, series=1)["slices"]]
    assert refused({"slices": both}) == "mask_several_series"
    for runs in ([], [1], [5, 0], [5, 3, 6, 2], [size - 1, 2], [-1, 2]):
        refused({"slices": [{**first, "runs": runs}]})
    refused({"slices": [first, first]})
    refused({**good, "volume_mm3": 5})
    assert c.get(_url(cid), headers=exp).json() == []

    # A radiograph has one plane: it stays with the 2D marks.
    case = _case(c, cid)
    case.dicom_study.series[0].modality = Modality.XR
    c.app.state.container.repo.save_case(case)
    assert refused(good) == "mask_needs_mr_or_ct"


def test_a_case_holds_a_limited_number(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    c, _, exp, cid = _start(tmp_path)
    monkeypatch.setattr("app.services.case_lesion_masks.LESION_MASKS_PER_CASE", 1)
    [mask] = c.post(_url(cid), json=_body(c, cid), headers=exp).json()
    full = c.post(_url(cid), json=_body(c, cid), headers=exp)
    assert full.status_code == 409 and full.json()["detail"]["code"] == "masks_full"
    # A full case can still be corrected.
    edit = {**_body(c, cid, runs=(0, 2)), "revision": 1}
    assert c.put(_url(cid, mask["mask_id"]), json=edit, headers=exp).status_code == 200
