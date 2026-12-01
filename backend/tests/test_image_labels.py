"""Radiologist image labels: pick a finding type, and approval turns own marks into training data."""

from pathlib import Path

from app.ml.training_export import iter_export_rows
from tests.test_phase6_e2e_journey import _auth_client, _demo_upload_confirm_analyze, _hdr, _token

BOX = {"x_min": 10, "y_min": 12, "x_max": 60, "y_max": 70}


def _setup(tmp_path: Path):
    c = _auth_client(tmp_path)
    vet, exp = _token(c, "vet@demo.local"), _token(c, "expert@demo.local")
    cid = _demo_upload_confirm_analyze(c, headers=_hdr(vet))
    return c, vet, exp, cid


def _mark(c, token, cid, **body):
    return c.post(f"/api/v1/cases/{cid}/evidence", json={"bbox": BOX, **body}, headers=_hdr(token))


def test_catalog_lists_finding_types(tmp_path: Path) -> None:
    c, vet, _exp, _cid = _setup(tmp_path)
    rows = c.get("/api/v1/labels/catalog", headers=_hdr(vet)).json()
    codes = {r["code"] for r in rows}
    assert {"CARDIOMEGALY_SUSPECTED", "FRACTURE", "OTHER"} <= codes
    assert all(r["tr"] and r["en"] for r in rows)


def test_radiologist_adds_a_new_finding_with_a_box(tmp_path: Path) -> None:
    c, _vet, exp, cid = _setup(tmp_path)
    res = _mark(c, exp, cid, new_finding_code="CARDIOMEGALY_SUSPECTED")
    assert res.status_code == 200, res.text
    added = next(f for f in res.json()["findings"] if f["source_model"] == "radiologist")
    assert added["finding_code"] == "CARDIOMEGALY_SUSPECTED" and added["description"] == "Kardiyomegali"
    (ev,) = added["evidence_references"]
    assert ev["origin"] == "vet_manual" and ev["bbox"]["x_max"] == 60


def test_bad_label_requests_are_refused(tmp_path: Path) -> None:
    c, _vet, exp, cid = _setup(tmp_path)
    assert _mark(c, exp, cid).status_code == 422  # neither finding nor type
    assert _mark(c, exp, cid, new_finding_code="NOPE").status_code == 400
    assert _mark(c, exp, cid, new_finding_code="OTHER").status_code == 400  # "Other" needs words
    ok = _mark(c, exp, cid, new_finding_code="OTHER", new_finding_text="Splenik nodül")
    assert ok.status_code == 200
    assert any(f["description"] == "Splenik nodül" for f in ok.json()["findings"])


def test_approval_turns_own_marks_into_training_labels(tmp_path: Path) -> None:
    c, _vet, exp, cid = _setup(tmp_path)
    assert _mark(c, exp, cid, new_finding_code="FRACTURE").status_code == 200
    before = c.get(f"/api/v1/cases/{cid}", headers=_hdr(exp)).json()["structured_findings"]
    ai_states = {
        e["evidence_id"]: e["expert_verification_status"]
        for f in before["findings"] if f["source_model"] != "radiologist"
        for e in f["evidence_references"]
    }
    assert c.post(
        f"/api/v1/cases/{cid}/review", json={"reviewer_id": "expert@demo.local", "action": "approve"}, headers=_hdr(exp)
    ).status_code == 200

    after = c.get(f"/api/v1/cases/{cid}", headers=_hdr(exp)).json()["structured_findings"]
    mine = next(f for f in after["findings"] if f["source_model"] == "radiologist")
    (ev,) = mine["evidence_references"]
    assert ev["expert_verification_status"] == "verified" and ev["expert_verified_by"] == "expert@demo.local"
    # AI marks are untouched: accepting is not verifying.
    for f in after["findings"]:
        for e in f["evidence_references"]:
            if e["evidence_id"] in ai_states:
                assert e["expert_verification_status"] == ai_states[e["evidence_id"]]

    container = c.app.state.container
    # Verified labels still stay out until the radiologist marks the report for training.
    assert not iter_export_rows(list(container.repo.list_cases()), dataset_version="t1", policy="verified_only")
    assert c.put(f"/api/v1/cases/{cid}/report/training", json={"opt_in": True}, headers=_hdr(exp)).status_code == 200
    rows = iter_export_rows(list(container.repo.list_cases()), dataset_version="t1", policy="verified_only")
    assert any(r.finding_code == "FRACTURE" and r.bbox and r.bbox["x_max"] == 60 for r in rows)
