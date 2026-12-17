"""The referring vet (and the clinic manager) sees the radiologist's approved report, never the
unreviewed AI draft or AI findings. The radiologist keeps seeing the working draft."""

from __future__ import annotations

from pathlib import Path

from tests.test_phase6_e2e_journey import _auth_client, _demo_upload_confirm_analyze, _hdr, _token


def _setup(tmp_path: Path):
    c = _auth_client(tmp_path)
    vet, exp = _token(c, "vet@demo.local"), _token(c, "expert@demo.local")
    cid = _demo_upload_confirm_analyze(c, headers=_hdr(vet))
    return c, vet, exp, cid


def test_before_approval_the_vet_gets_no_ai_draft_or_findings(tmp_path: Path) -> None:
    c, vet, exp, cid = _setup(tmp_path)
    case = c.get(f"/api/v1/cases/{cid}", headers=_hdr(vet)).json()
    assert case["draft_report"] is None and case["structured_findings"] is None
    assert all(v["status"] == "approved" for v in case["report_versions"])
    for path in (f"/api/v1/cases/{cid}/report", f"/api/v1/cases/{cid}/findings"):
        res = c.get(path, headers=_hdr(vet))
        assert res.status_code == 404, (path, res.status_code)
        assert res.json()["detail"]["code"] == "report_not_approved"
    assert c.get(f"/api/v1/cases/{cid}/report/versions", headers=_hdr(vet)).json() == []
    assert c.get(f"/api/v1/cases/{cid}/report/versions/1", headers=_hdr(vet)).status_code == 404
    # The radiologist still works on the draft.
    full = c.get(f"/api/v1/cases/{cid}", headers=_hdr(exp)).json()
    assert full["draft_report"] is not None and full["structured_findings"] is not None
    assert c.get(f"/api/v1/cases/{cid}/report", headers=_hdr(exp)).status_code == 200


def test_the_analyze_answer_to_a_vet_carries_no_draft(tmp_path: Path) -> None:
    c, vet, _exp, cid = _setup(tmp_path)
    body = c.post(f"/api/v1/cases/{cid}/analyze", headers=_hdr(vet))
    if body.status_code == 200:  # a re-run may be refused once the case moved on; then nothing leaks
        data = body.json()
        assert data.get("report") is None and data.get("findings") is None


def test_after_approval_the_vet_sees_the_approved_report(tmp_path: Path) -> None:
    c, vet, exp, cid = _setup(tmp_path)
    res = c.post(f"/api/v1/cases/{cid}/review", headers=_hdr(exp),
                 json={"reviewer_id": "x", "action": "approve", "comment": "ok"})
    assert res.status_code == 200, res.text
    case = c.get(f"/api/v1/cases/{cid}", headers=_hdr(vet)).json()
    assert case["draft_report"] is not None and case["draft_report"]["status"] == "approved"
    report = c.get(f"/api/v1/cases/{cid}/report", headers=_hdr(vet))
    assert report.status_code == 200 and report.json()["status"] == "approved"
    versions = c.get(f"/api/v1/cases/{cid}/report/versions", headers=_hdr(vet)).json()
    assert versions and all(v["status"] == "approved" for v in versions)
