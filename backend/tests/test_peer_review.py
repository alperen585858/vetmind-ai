"""Peer review: a sample of approved reports gets a second read inside the same clinic."""

from pathlib import Path

from app.auth.passwords import hash_password
from app.schemas.workflow import ManagedUser
from app.services.peer_review import sampled
from tests.test_phase6_e2e_journey import _auth_client, _demo_upload_confirm_analyze, _hdr, _token

SECOND = "expert-a2@demo.local"


def _second_radiologist(c) -> str:
    box = c.app.state.container
    box.workflow_store.save_user(
        ManagedUser(
            email=SECOND, role="expert", clinic_id="clinic-demo-a", password_hash=hash_password("Ikinci-okuma-42")
        )
    )
    box.workflow.sync_auth_directory()
    res = c.post("/api/v1/auth/login", json={"email": SECOND, "password": "Ikinci-okuma-42"})
    assert res.status_code == 200, res.text
    return res.json()["access_token"]


def _approve(c, cid: str, token: str) -> dict:
    res = c.post(f"/api/v1/cases/{cid}/review", json={"reviewer_id": "x", "action": "approve"}, headers=_hdr(token))
    assert res.status_code == 200, res.text
    return res.json()


def _kinds(c, subject: str) -> list[str]:
    return [n.kind for n in c.app.state.container.notification_store.list_for(subject)]


def test_sampling_is_deterministic_and_respects_the_rate() -> None:
    assert not sampled("case-x", 1, 0)
    assert sampled("case-x", 1, 100)
    picks = [sampled(f"case-{i}", 1, 20) for i in range(2000)]
    assert picks == [sampled(f"case-{i}", 1, 20) for i in range(2000)]
    assert 0.15 < sum(picks) / len(picks) < 0.25


def test_clinic_owner_sets_the_rate_and_approvals_are_sampled(tmp_path: Path) -> None:
    c = _auth_client(tmp_path)
    vet, exp, owner = (_token(c, e) for e in ("vet@demo.local", "expert@demo.local", "clinic-owner@demo.local"))
    second = _second_radiologist(c)

    assert c.get("/api/v1/peer-review/policy", headers=_hdr(owner)).json() == {"rate_percent": 0}
    assert c.put("/api/v1/peer-review/policy", json={"rate_percent": 7}, headers=_hdr(owner)).status_code == 422
    assert c.put("/api/v1/peer-review/policy", json={"rate_percent": 100}, headers=_hdr(vet)).status_code == 403
    assert c.put("/api/v1/peer-review/policy", json={"rate_percent": 100}, headers=_hdr(owner)).status_code == 200

    cid = _demo_upload_confirm_analyze(c, headers=_hdr(vet))
    case = _approve(c, cid, exp)
    pr = case["peer_review"]
    assert pr["reviewer_id"] == SECOND and pr["original_reviewer_id"] == "expert@demo.local"
    assert pr["source"] == "sampled" and pr["score"] is None
    assert "peer_review_assigned" in _kinds(c, SECOND)

    # The referring vet never sees the quality review; the clinic manager does.
    seen_by_vet = c.get(f"/api/v1/cases/{cid}", headers=_hdr(vet)).json()
    assert seen_by_vet["peer_review"] is None
    assert not [e for e in seen_by_vet["activity"] if e["kind"].startswith("peer_review")]
    vet_activity = c.get(f"/api/v1/cases/{cid}/activity", headers=_hdr(vet)).json()
    assert vet_activity and not [e for e in vet_activity if e["kind"].startswith("peer_review")]
    owner_activity = c.get(f"/api/v1/cases/{cid}/activity", headers=_hdr(owner)).json()
    assert any(e["kind"] == "peer_review_assigned" for e in owner_activity)
    assert c.get(f"/api/v1/cases/{cid}", headers=_hdr(owner)).json()["peer_review"]["reviewer_id"] == SECOND

    queue = c.get("/api/v1/peer-review/queue", headers=_hdr(second)).json()
    assert [i["case_id"] for i in queue] == [cid]
    assert c.get("/api/v1/peer-review/queue", headers=_hdr(exp)).json() == []

    # Only the assigned second reader scores; a difference needs an explanation.
    body = {"score": "major", "comment": "Sol akciğerde pnömotoraks atlanmış."}
    assert c.post(f"/api/v1/peer-review/cases/{cid}", json=body, headers=_hdr(exp)).status_code == 403
    assert c.post(f"/api/v1/peer-review/cases/{cid}", json={"score": "minor"}, headers=_hdr(second)).status_code == 422
    res = c.post(f"/api/v1/peer-review/cases/{cid}", json=body, headers=_hdr(second))
    assert res.status_code == 200, res.text
    done = res.json()
    assert done["peer_review"]["score"] == "major" and done["peer_review"]["completed_at"]
    assert done["status"] == "approved"  # the approved report itself is untouched
    assert "peer_review_result" in _kinds(c, "expert@demo.local")
    assert "peer_review_result" in _kinds(c, "clinic-owner@demo.local")
    assert c.post(f"/api/v1/peer-review/cases/{cid}", json=body, headers=_hdr(second)).status_code == 409

    # The manager's drill-down lists the difference; vets and other clinics get nothing.
    found = c.get("/api/v1/peer-review/results?radiologist=EXPERT@demo.local", headers=_hdr(owner)).json()
    assert [(r["case_id"], r["score"], r["reviewer_id"]) for r in found] == [(cid, "major", SECOND)]
    assert found[0]["comment"].startswith("Sol akciğerde")
    assert c.get("/api/v1/peer-review/results?radiologist=someone@else", headers=_hdr(owner)).json() == []
    assert c.get("/api/v1/peer-review/results", headers=_hdr(vet)).status_code == 403
    assert c.get("/api/v1/peer-review/results", headers=_hdr(_token(c, "vet-b@demo.local"))).status_code == 403

    rows = c.get("/api/v1/clinic/insights", headers=_hdr(owner)).json()["radiologists"]
    mine = next(r for r in rows if r["subject"] == "expert@demo.local")
    assert (mine["peer_reviewed_90d"], mine["peer_major_90d"]) == (1, 1)


def test_no_sampling_without_a_second_radiologist_or_at_zero_rate(tmp_path: Path) -> None:
    c = _auth_client(tmp_path)
    vet, exp, owner = (_token(c, e) for e in ("vet@demo.local", "expert@demo.local", "clinic-owner@demo.local"))
    cid = _demo_upload_confirm_analyze(c, headers=_hdr(vet))
    assert _approve(c, cid, exp)["peer_review"] is None  # rate 0

    c.put("/api/v1/peer-review/policy", json={"rate_percent": 100}, headers=_hdr(owner))
    cid2 = _demo_upload_confirm_analyze(c, headers=_hdr(vet))
    assert _approve(c, cid2, exp)["peer_review"] is None  # nobody else in the clinic
    res = c.post(f"/api/v1/peer-review/cases/{cid2}/request", json={}, headers=_hdr(owner))
    assert res.status_code == 409 and res.json()["detail"]["code"] == "no_peer_reviewer"


def test_manager_requests_a_second_read_by_hand(tmp_path: Path) -> None:
    c = _auth_client(tmp_path)
    vet, exp, owner = (_token(c, e) for e in ("vet@demo.local", "expert@demo.local", "clinic-owner@demo.local"))
    _second_radiologist(c)
    vet_b = _token(c, "vet-b@demo.local")
    # A radiologist from another clinic is never a second reader, even with isolation off.
    other = ManagedUser(email="expert-x@demo.local", role="expert", clinic_id="clinic-demo-b")
    c.app.state.container.workflow_store.save_user(other)
    c.app.state.container.workflow.sync_auth_directory()
    cid = _demo_upload_confirm_analyze(c, headers=_hdr(vet))

    # Not before approval, not by a vet, not by another clinic.
    assert c.post(f"/api/v1/peer-review/cases/{cid}/request", json={}, headers=_hdr(owner)).status_code == 409
    _approve(c, cid, exp)
    assert c.post(f"/api/v1/peer-review/cases/{cid}/request", json={}, headers=_hdr(vet)).status_code == 403
    assert c.post(f"/api/v1/peer-review/cases/{cid}/request", json={}, headers=_hdr(vet_b)).status_code == 404
    # The approving radiologist cannot be their own second reader.
    own = c.post(
        f"/api/v1/peer-review/cases/{cid}/request", json={"reviewer_id": "expert@demo.local"}, headers=_hdr(owner)
    )
    assert own.status_code == 422

    res = c.post(f"/api/v1/peer-review/cases/{cid}/request", json={}, headers=_hdr(owner))
    assert res.status_code == 200, res.text
    pr = res.json()["peer_review"]
    assert pr["reviewer_id"] == SECOND
    assert pr["source"] == "requested" and pr["requested_by"] == "clinic-owner@demo.local"
    assert c.post(f"/api/v1/peer-review/cases/{cid}/request", json={}, headers=_hdr(owner)).status_code == 409


def test_second_readers_stay_inside_the_clinic_even_without_isolation(tmp_path: Path) -> None:
    from app.services.radiologist_assignment import RadiologistAssigner

    c = _auth_client(tmp_path)
    box = c.app.state.container
    vet = _token(c, "vet@demo.local")
    _second_radiologist(c)
    case = box.repo.get_case(_demo_upload_confirm_analyze(c, headers=_hdr(vet)))
    loose = RadiologistAssigner(box.app_settings, box.workflow_store, box.repo, tenant_isolation=False)
    assert "expert-b@demo.local" in loose.candidates(case)  # demo mode: anyone may open it
    peers = loose.clinic_peers(case)
    assert SECOND in peers and "expert-b@demo.local" not in peers
