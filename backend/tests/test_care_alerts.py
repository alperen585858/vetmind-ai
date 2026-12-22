"""Critical results must be confirmed by the clinic; follow-up studies are recalled when due."""

from datetime import timedelta
from pathlib import Path

from app.services.care_alerts import urgent_note_for
from app.services.pdf_report import urgent_note_lines
from tests.test_phase6_e2e_journey import _auth_client, _demo_upload_confirm_analyze, _hdr, _token


def _kinds(c, subject: str) -> list[str]:
    return [n.kind for n in c.app.state.container.notification_store.list_for(subject)]


def _approve(c, cid: str, exp: str, **extra) -> dict:
    res = c.post(
        f"/api/v1/cases/{cid}/review",
        json={"reviewer_id": "x", "action": "approve", **extra},
        headers=_hdr(exp),
    )
    assert res.status_code == 200, res.text
    return res.json()


def _control_study(c, vet: str, previous: str) -> str:
    """Synthetic fixtures have a fixed 2020 acquisition day; model a real new control."""
    cid = _demo_upload_confirm_analyze(c, headers=_hdr(vet))
    repo = c.app.state.container.repo
    plan = repo.get_case(previous).follow_up
    case = repo.get_case(cid)
    case.dicom_study.study_date = plan.set_at.strftime("%Y%m%d")
    repo.save_case(case)
    return cid


def test_critical_finding_reaches_the_vet_and_needs_confirmation(tmp_path: Path) -> None:
    c = _auth_client(tmp_path)
    vet, exp, vet_b = (_token(c, e) for e in ("vet@demo.local", "expert@demo.local", "vet-b@demo.local"))
    cid = _demo_upload_confirm_analyze(c, headers=_hdr(vet))
    case = _approve(c, cid, exp, critical_note="  Pnömotoraks;  acil  müdahale gerekir. ", follow_up_weeks=4)

    assert case["critical_finding"]["note"] == "Pnömotoraks; acil müdahale gerekir."
    assert case["critical_finding"]["acknowledged_at"] is None
    assert case["follow_up"]["weeks"] == 4
    assert "critical_finding" in _kinds(c, "vet@demo.local")

    overview = c.get("/api/v1/care/overview", headers=_hdr(vet)).json()
    assert [i["case_id"] for i in overview["critical"]] == [cid]
    assert overview["follow_ups"][0]["state"] == "scheduled"
    assert overview["follow_ups"][0]["days_left"] == 28
    # Another clinic sees nothing and cannot confirm.
    assert c.get("/api/v1/care/overview", headers=_hdr(vet_b)).json() == {"critical": [], "follow_ups": []}
    assert c.post(f"/api/v1/care/cases/{cid}/critical/ack", headers=_hdr(vet_b)).status_code == 404
    # Confirming is the referring clinic's job, not the radiologist's.
    assert c.post(f"/api/v1/care/cases/{cid}/critical/ack", headers=_hdr(exp)).status_code == 403

    res = c.post(f"/api/v1/care/cases/{cid}/critical/ack", headers=_hdr(vet))
    assert res.status_code == 200, res.text
    assert res.json()["critical_finding"]["acknowledged_by"] == "vet@demo.local"
    assert "critical_acknowledged" in _kinds(c, "expert@demo.local")
    assert c.get("/api/v1/care/overview", headers=_hdr(vet)).json()["critical"] == []
    activity = [e["kind"] for e in c.get(f"/api/v1/cases/{cid}/activity", headers=_hdr(vet)).json()]
    assert {"critical_finding", "follow_up_planned", "critical_acknowledged"} <= set(activity)


def test_a_new_urgent_flag_keeps_the_earlier_one_on_the_earlier_report(tmp_path: Path) -> None:
    c = _auth_client(tmp_path)
    vet, owner_side, exp = (_token(c, e) for e in ("vet@demo.local", "clinic-owner@demo.local", "expert@demo.local"))
    cid = _demo_upload_confirm_analyze(c, headers=_hdr(vet))

    def revise() -> None:
        res = c.post(
            f"/api/v1/cases/{cid}/review",
            json={"reviewer_id": "x", "action": "request_revision", "comment": "Ek bilgi geldi, netleştirin."},
            headers=_hdr(exp),
        )
        assert res.status_code == 200, res.text

    _approve(c, cid, exp, critical_note="Birinci acil not.")
    assert c.post(f"/api/v1/care/cases/{cid}/critical/ack", headers=_hdr(owner_side)).status_code == 200
    revise()
    _approve(c, cid, exp)
    revise()
    _approve(c, cid, exp, critical_note="Üçüncü acil not.")

    case = c.app.state.container.repo.get_case(cid)
    versions = sorted(v.version for v in case.report_versions if v.immutable)
    first, second, third = versions[-3:]
    assert urgent_note_for(case, first).note == "Birinci acil not."
    assert urgent_note_for(case, first).acknowledged_at is not None
    assert urgent_note_for(case, second).note == "Birinci acil not."
    assert urgent_note_for(case, third).note == "Üçüncü acil not."
    assert urgent_note_for(case, first - 1) is None


def test_a_specialist_withdraws_a_wrong_urgent_flag(tmp_path: Path) -> None:
    c = _auth_client(tmp_path)
    vet, owner, admin, exp = (
        _token(c, e) for e in ("vet@demo.local", "clinic-owner@demo.local", "admin@demo.local", "expert@demo.local")
    )
    cid = _demo_upload_confirm_analyze(c, headers=_hdr(vet))
    url = f"/api/v1/care/cases/{cid}/critical/withdraw"
    body = {"reason": "Yanlış hastaya işaretlendi."}
    _approve(c, cid, exp, critical_note="Yanlış acil not.")
    for token in (vet, owner, admin):  # urgent is a specialist's call, and so is taking it back
        assert c.post(url, json=body, headers=_hdr(token)).status_code == 403
    assert c.post(url, json={"reason": "kısa"}, headers=_hdr(exp)).status_code == 422
    assert c.post(url, json={"reason": " " * 12}, headers=_hdr(exp)).status_code == 422

    before = len(c.app.state.container.mailer.outbox)
    res = c.post(url, json=body, headers=_hdr(exp))
    assert res.status_code == 200, res.text
    assert res.json()["critical_finding"] is None
    assert c.post(url, json=body, headers=_hdr(exp)).status_code == 409
    assert c.get("/api/v1/care/overview", headers=_hdr(vet)).json()["critical"] == []
    assert "critical_withdrawn" in _kinds(c, "vet@demo.local")
    assert "critical_withdrawn" not in _kinds(c, "vet-b@demo.local")
    mails = list(c.app.state.container.mailer.outbox)[before:]
    assert [m.subject for m in mails] == ["VetMind AI — Acil işareti geri çekildi"]
    assert "Yanlış" not in mails[0].body  # the reason stays in the app

    # The approved report keeps the note and says it was withdrawn; the corrected one carries none.
    case = c.app.state.container.repo.get_case(cid)
    first = case.current_report_version
    assert "geri çekildi. Gerekçe: Yanlış hastaya işaretlendi." in urgent_note_lines(case, first)[-1]
    res = c.post(
        f"/api/v1/cases/{cid}/review",
        json={"reviewer_id": "x", "action": "request_revision", "comment": "Acil notu yanlıştı, düzeltin."},
        headers=_hdr(exp),
    )
    assert res.status_code == 200, res.text
    _approve(c, cid, exp)
    case = c.app.state.container.repo.get_case(cid)
    assert case.current_report_version > first
    assert urgent_note_lines(case, case.current_report_version) == []
    assert urgent_note_lines(case, first)


def _old_flag(c, vet: str, exp: str, *, hours: int) -> str:
    cid = _demo_upload_confirm_analyze(c, headers=_hdr(vet))
    _approve(c, cid, exp, critical_note="Yanlış acil not.")
    repo = c.app.state.container.repo
    case = repo.get_case(cid)
    case.critical_finding.flagged_at -= timedelta(hours=hours)
    repo.save_case(case)
    return cid


def _withdraw(c, cid: str, token: str):
    return c.post(
        f"/api/v1/care/cases/{cid}/critical/withdraw", json={"reason": "Yanlış vakaya verildi."}, headers=_hdr(token)
    )


def test_a_warned_clinic_owner_hears_of_the_withdrawal_even_when_the_vet_read_it_later(tmp_path: Path) -> None:
    c = _auth_client(tmp_path)
    vet, exp = _token(c, "vet@demo.local"), _token(c, "expert@demo.local")
    cid = _old_flag(c, vet, exp, hours=2)
    assert c.post(f"/api/v1/care/cases/{cid}/critical/ack", headers=_hdr(vet)).status_code == 200
    assert _withdraw(c, cid, exp).status_code == 200
    assert "critical_withdrawn" in _kinds(c, "clinic-owner@demo.local")


def test_an_owner_hears_of_the_withdrawal_only_when_told_of_the_flag(tmp_path: Path) -> None:
    c = _auth_client(tmp_path)
    vet, owner, exp = (_token(c, e) for e in ("vet@demo.local", "clinic-owner@demo.local", "expert@demo.local"))
    assert _withdraw(c, _old_flag(c, vet, exp, hours=0), exp).status_code == 200
    assert "critical_withdrawn" not in _kinds(c, "clinic-owner@demo.local")
    cid = _old_flag(c, vet, exp, hours=0)
    assert c.post(f"/api/v1/care/cases/{cid}/critical/ack", headers=_hdr(owner)).status_code == 200
    assert _withdraw(c, cid, exp).status_code == 200
    assert "critical_withdrawn" in _kinds(c, "clinic-owner@demo.local")  # they had confirmed reading it


def test_a_specialist_of_another_clinic_cannot_withdraw(tmp_path: Path) -> None:
    c = _auth_client(tmp_path)
    vet, exp = _token(c, "vet@demo.local"), _token(c, "expert@demo.local")
    cid = _old_flag(c, vet, exp, hours=0)
    assert _withdraw(c, cid, _token(c, "expert-b@demo.local")).status_code == 404
    assert c.app.state.container.repo.get_case(cid).critical_finding is not None


def test_unconfirmed_critical_result_escalates_to_the_clinic_owner(tmp_path: Path) -> None:
    c = _auth_client(tmp_path)
    vet, exp = _token(c, "vet@demo.local"), _token(c, "expert@demo.local")
    cid = _demo_upload_confirm_analyze(c, headers=_hdr(vet))
    _approve(c, cid, exp, critical_note="Mide dilatasyonu-volvulus şüphesi")
    box = c.app.state.container

    box.cases.backfill_and_emit_sla_warnings()
    assert "critical_unacknowledged" not in _kinds(c, "clinic-owner@demo.local")

    case = box.repo.get_case(cid)
    case.critical_finding = case.critical_finding.model_copy(
        update={"flagged_at": case.critical_finding.flagged_at - timedelta(hours=2)}
    )
    box.repo.save_case(case)
    box.cases.backfill_and_emit_sla_warnings()
    box.cases.backfill_and_emit_sla_warnings()  # deduplicated: one notice, not one per sweep
    assert _kinds(c, "clinic-owner@demo.local").count("critical_unacknowledged") == 1


def test_due_follow_up_reminds_the_vet_and_can_be_closed(tmp_path: Path) -> None:
    c = _auth_client(tmp_path)
    vet, exp = _token(c, "vet@demo.local"), _token(c, "expert@demo.local")
    cid = _demo_upload_confirm_analyze(c, headers=_hdr(vet))
    _approve(c, cid, exp, follow_up_weeks=2, follow_up_reason="Kırık iyileşmesi")
    box = c.app.state.container

    case = box.repo.get_case(cid)
    case.follow_up = case.follow_up.model_copy(update={"due_date": case.follow_up.due_date - timedelta(days=15)})
    box.repo.save_case(case)
    box.cases.backfill_and_emit_sla_warnings()
    assert "follow_up_due" in _kinds(c, "vet@demo.local")
    item = c.get("/api/v1/care/overview", headers=_hdr(vet)).json()["follow_ups"][0]
    assert item["state"] == "overdue" and item["reason"] == "Kırık iyileşmesi"

    assert c.post(f"/api/v1/care/cases/{cid}/follow-up/dismiss", json={}, headers=_hdr(exp)).status_code == 403
    res = c.post(f"/api/v1/care/cases/{cid}/follow-up/dismiss", json={"reason": "Sahip istemedi"}, headers=_hdr(vet))
    assert res.status_code == 200, res.text
    assert res.json()["follow_up"]["dismiss_reason"] == "Sahip istemedi"
    assert c.get("/api/v1/care/overview", headers=_hdr(vet)).json()["follow_ups"] == []

    # Closed by mistake: the same plan, with the specialist's date, is back on the list.
    due = res.json()["follow_up"]["due_date"]
    assert c.post(f"/api/v1/care/cases/{cid}/follow-up/reopen", headers=_hdr(exp)).status_code == 403
    for _ in range(2):  # pressing twice is harmless
        res = c.post(f"/api/v1/care/cases/{cid}/follow-up/reopen", headers=_hdr(vet))
        assert res.status_code == 200, res.text
    plan = res.json()["follow_up"]
    assert (plan["due_date"], plan["dismissed_at"], plan["dismiss_reason"]) == (due, None, None)
    (item,) = c.get("/api/v1/care/overview", headers=_hdr(vet)).json()["follow_ups"]
    assert item["state"] == "overdue"
    kinds = [e["kind"] for e in c.get(f"/api/v1/cases/{cid}/activity", headers=_hdr(vet)).json()]
    assert kinds.count("follow_up_reopened") == 1


def test_new_study_for_the_same_animal_completes_the_follow_up(tmp_path: Path) -> None:
    c = _auth_client(tmp_path)
    vet, exp = _token(c, "vet@demo.local"), _token(c, "expert@demo.local")
    cid = _demo_upload_confirm_analyze(c, headers=_hdr(vet))
    _approve(c, cid, exp, follow_up_weeks=6)
    assert len(c.get("/api/v1/care/overview", headers=_hdr(vet)).json()["follow_ups"]) == 1

    _control_study(c, vet, cid)  # the control study arrives
    assert c.get("/api/v1/care/overview", headers=_hdr(vet)).json()["follow_ups"] == []


def test_approval_without_flags_sets_nothing_and_ack_without_flag_conflicts(tmp_path: Path) -> None:
    c = _auth_client(tmp_path)
    vet, exp = _token(c, "vet@demo.local"), _token(c, "expert@demo.local")
    cid = _demo_upload_confirm_analyze(c, headers=_hdr(vet))
    case = _approve(c, cid, exp, critical_note="   ")
    assert case["critical_finding"] is None and case["follow_up"] is None
    assert c.post(f"/api/v1/care/cases/{cid}/critical/ack", headers=_hdr(vet)).status_code == 409
    bad = c.post(
        f"/api/v1/cases/{cid}/review",
        json={"reviewer_id": "x", "action": "approve", "follow_up_weeks": 0},
        headers=_hdr(exp),
    )
    assert bad.status_code == 422


def test_critical_finding_emails_the_vet_without_health_data(tmp_path: Path) -> None:
    c = _auth_client(tmp_path)
    vet, exp = _token(c, "vet@demo.local"), _token(c, "expert@demo.local")
    cid = _demo_upload_confirm_analyze(c, headers=_hdr(vet))
    outbox = c.app.state.container.mailer.outbox
    before = len(outbox)
    _approve(c, cid, exp, critical_note="Pnömotoraks")
    mails = [m for m in list(outbox)[before:] if "kritik bulgu" in m.subject.lower()]
    assert len(mails) == 1
    assert mails[0].to == "vet@demo.local"
    assert f"/vakalar/{cid}" in mails[0].body
    assert "Pnömotoraks" not in mails[0].body  # the note stays in the app


def test_clinic_insights_report_care_quality(tmp_path: Path) -> None:
    from datetime import datetime, timezone

    from app.services.care_alerts import build_care_quality

    c = _auth_client(tmp_path)
    vet, exp = _token(c, "vet@demo.local"), _token(c, "expert@demo.local")
    owner = _token(c, "clinic-owner@demo.local")
    acked = _demo_upload_confirm_analyze(c, headers=_hdr(vet))
    _approve(c, acked, exp, critical_note="Acil", follow_up_weeks=1)
    open_one = _control_study(c, vet, acked)
    _approve(c, open_one, exp, critical_note="Acil 2")
    assert c.post(f"/api/v1/care/cases/{acked}/critical/ack", headers=_hdr(vet)).status_code == 200

    care = c.get("/api/v1/clinic/insights", headers=_hdr(owner)).json()["care"]
    assert care["critical_30d"] == 2
    assert care["critical_open"] == 1
    assert care["critical_ack_median_minutes"] is not None
    # The second upload came after the first follow-up was set: it counts as the control study.
    assert care["follow_ups_open"] == 0

    box = c.app.state.container
    case = box.repo.get_case(acked)
    case.follow_up = case.follow_up.model_copy(update={"set_at": datetime.now(timezone.utc)})
    box.repo.save_case(case)
    later = datetime.now(timezone.utc) + timedelta(days=8)
    q = build_care_quality(box.repo.list_cases(), now=later)
    assert (q.follow_ups_open, q.follow_ups_overdue, q.follow_ups_due_90d, q.follow_ups_done_90d) == (1, 1, 1, 0)


def test_patient_history_shows_critical_and_open_follow_up(tmp_path: Path) -> None:
    c = _auth_client(tmp_path)
    vet, exp = _token(c, "vet@demo.local"), _token(c, "expert@demo.local")
    pid = c.post("/api/v1/patients", json={"name": "Pax", "species": "canine"}, headers=_hdr(vet)).json()["patient_id"]
    cid = _demo_upload_confirm_analyze(c, headers=_hdr(vet))
    assert c.put(f"/api/v1/cases/{cid}/patient", json={"patient_id": pid}, headers=_hdr(vet)).status_code == 200
    _approve(c, cid, exp, critical_note="Pnömotoraks", follow_up_weeks=4)

    study = c.get(f"/api/v1/patients/{pid}/studies", headers=_hdr(vet)).json()["studies"][0]
    assert study["critical_note"] == "Pnömotoraks" and study["critical_open"] is True
    assert study["follow_up_due"]

    c.post(f"/api/v1/care/cases/{cid}/critical/ack", headers=_hdr(vet))
    c.post(f"/api/v1/care/cases/{cid}/follow-up/dismiss", json={}, headers=_hdr(vet))
    study = c.get(f"/api/v1/patients/{pid}/studies", headers=_hdr(vet)).json()["studies"][0]
    assert study["critical_open"] is False and study["follow_up_due"] is None


def test_unrelated_or_unsent_case_does_not_close_the_follow_up(tmp_path: Path) -> None:
    """#293: only a sent study of the same region is the control; the list and the patient
    history agree."""
    c = _auth_client(tmp_path)
    vet, exp = _token(c, "vet@demo.local"), _token(c, "expert@demo.local")
    pid = c.post("/api/v1/patients", json={"name": "Pax", "species": "canine"}, headers=_hdr(vet)).json()["patient_id"]
    cid = _demo_upload_confirm_analyze(c, headers=_hdr(vet))
    assert c.put(f"/api/v1/cases/{cid}/patient", json={"patient_id": pid}, headers=_hdr(vet)).status_code == 200
    region = c.get(f"/api/v1/cases/{cid}", headers=_hdr(vet)).json()["anatomical_region"]
    _approve(c, cid, exp, follow_up_weeks=4)

    def still_open() -> tuple[int, bool]:
        follow_ups = c.get("/api/v1/care/overview", headers=_hdr(vet)).json()["follow_ups"]
        studies = c.get(f"/api/v1/patients/{pid}/studies", headers=_hdr(vet)).json()["studies"]
        mine = next(s for s in studies if s["case_id"] == cid)
        return len(follow_ups), mine["follow_up_due"] is not None

    other_region = "THORAX" if region != "THORAX" else "ABDOMEN"
    draft = c.post(
        "/api/v1/cases",
        json={"patient_name": "Pax", "species": "canine", "modality": "XR", "anatomical_region": other_region,
              "patient_id": pid, "clinical_history": "Sentetik"},
        headers=_hdr(vet),
    )
    assert draft.status_code == 201, draft.text
    assert still_open() == (1, True)


def test_sweep_records_the_fulfilling_study_so_the_case_is_no_longer_care_open(tmp_path: Path) -> None:
    """A plan done by a later study is written onto the plan; the indexed care_open column
    then drops the case instead of loading it on every overview and sweep forever."""
    from app.services.case_columns import CaseQuery

    c = _auth_client(tmp_path)
    vet, exp = _token(c, "vet@demo.local"), _token(c, "expert@demo.local")
    box = c.app.state.container
    cid = _demo_upload_confirm_analyze(c, headers=_hdr(vet))
    _approve(c, cid, exp, follow_up_weeks=6)
    assert cid in {x.case_id for x in box.repo.query_cases(CaseQuery(care_open=True))}

    control = _control_study(c, vet, cid)
    box.cases.backfill_and_emit_sla_warnings()

    plan = box.repo.get_case(cid).follow_up
    assert plan.done_by_case_id == control and plan.done_at is not None
    assert cid not in {x.case_id for x in box.repo.query_cases(CaseQuery(care_open=True))}
    assert c.get("/api/v1/care/overview", headers=_hdr(vet)).json()["follow_ups"] == []
    assert "follow_up_due" not in _kinds(c, "vet@demo.local")


def test_follow_up_reopens_when_its_control_study_is_deleted(tmp_path: Path) -> None:
    """A recorded fulfilment must not outlive the study: once it is erased the plan is open again."""
    from app.services.case_columns import CaseQuery

    c = _auth_client(tmp_path)
    vet, exp, admin = (_token(c, f"{r}@demo.local") for r in ("vet", "expert", "admin"))
    box = c.app.state.container
    cid = _demo_upload_confirm_analyze(c, headers=_hdr(vet))
    _approve(c, cid, exp, follow_up_weeks=6)
    control = _control_study(c, vet, cid)
    box.cases.backfill_and_emit_sla_warnings()
    assert box.repo.get_case(cid).follow_up.done_by_case_id == control

    assert c.delete(f"/api/v1/cases/{control}?reason=KVKK silme talebi", headers=_hdr(admin)).status_code == 204
    plan = box.repo.get_case(cid).follow_up
    assert plan.done_by_case_id is None and plan.done_at is None
    assert cid in {x.case_id for x in box.repo.query_cases(CaseQuery(care_open=True))}
    assert [f["case_id"] for f in c.get("/api/v1/care/overview", headers=_hdr(vet)).json()["follow_ups"]] == [cid]


def test_the_clinic_tells_the_radiologist_how_the_case_ended(tmp_path: Path) -> None:
    c = _auth_client(tmp_path)
    vet, exp, vet_b = (_token(c, e) for e in ("vet@demo.local", "expert@demo.local", "vet-b@demo.local"))
    cid = _demo_upload_confirm_analyze(c, headers=_hdr(vet))
    url = f"/api/v1/care/cases/{cid}/outcome"
    found = {"source": "surgery", "match": "partly", "note": " T12-T13 disk materyali çıkarıldı. "}

    early = c.put(url, json=found, headers=_hdr(vet))  # nothing approved to compare with
    assert early.status_code == 409 and early.json()["detail"]["code"] == "report_not_approved"
    before = _approve(c, cid, exp)
    assert c.put(url, json=found, headers=_hdr(exp)).status_code == 403  # the radiologist does not grade themselves
    # The admin runs the platform; only the referring clinic knows how the case ended.
    assert c.put(url, json=found, headers=_hdr(_token(c, "admin@demo.local"))).status_code == 403
    # Another clinic can neither see nor grade the case.
    assert c.put(url, json=found, headers=_hdr(vet_b)).status_code == 404
    assert c.get(f"/api/v1/cases/{cid}", headers=_hdr(vet)).json().get("outcome") is None
    assert c.put(url, json={**found, "note": "  "}, headers=_hdr(vet)).status_code == 422
    assert c.put(url, json={**found, "match": "wrong"}, headers=_hdr(vet)).status_code == 422

    res = c.put(url, json=found, headers=_hdr(vet))
    assert res.status_code == 200, res.text
    after = res.json()
    assert after["outcome"]["note"] == "T12-T13 disk materyali çıkarıldı."
    assert (after["outcome"]["recorded_by"], after["outcome"]["report_version"]) == ("vet@demo.local", 1)
    assert (after["status"], after["report_versions"]) == (before["status"], before["report_versions"])
    assert _kinds(c, "expert@demo.local").count("case_outcome") == 1
    assert c.get(f"/api/v1/cases/{cid}", headers=_hdr(exp)).json()["outcome"]["match"] == "partly"

    # The pathology report arrives later: it replaces the first word, and both steps stay in the history.
    res = c.put(url, json={**found, "source": "pathology", "match": "differs"}, headers=_hdr(vet))
    assert res.json()["outcome"]["source"] == "pathology"
    kinds = [e["kind"] for e in c.get(f"/api/v1/cases/{cid}/activity", headers=_hdr(vet)).json()]
    assert kinds.count("outcome_recorded") == 2


def test_historical_acquisition_uploaded_after_plan_does_not_complete_it(tmp_path: Path) -> None:
    from app.schemas.dicom import DicomStudyMeta

    c = _auth_client(tmp_path)
    vet, exp = _token(c, "vet@demo.local"), _token(c, "expert@demo.local")
    cid = _demo_upload_confirm_analyze(c, headers=_hdr(vet))
    _approve(c, cid, exp, follow_up_weeks=4)
    box = c.app.state.container
    plan = box.repo.get_case(cid).follow_up
    assert plan is not None

    historic_id = _demo_upload_confirm_analyze(c, headers=_hdr(vet))
    historic = box.repo.get_case(historic_id)
    historic.dicom_study = DicomStudyMeta(
        study_instance_uid="1.2.3",
        study_date=(plan.set_at.date() - timedelta(days=30)).strftime("%Y%m%d"),
    )
    box.repo.save_case(historic)
    assert [i["case_id"] for i in c.get("/api/v1/care/overview", headers=_hdr(vet)).json()["follow_ups"]] == [cid]
    from app.auth.principal import AuthPrincipal
    from app.services.care_alerts import build_care_quality

    principal = AuthPrincipal(subject="vet@demo.local", role="vet", via="jwt", clinic_id=historic.clinic_id)
    visible = box.cases.insight_cases(principal=principal, since=plan.set_at - timedelta(days=90))
    assert build_care_quality(visible, now=plan.set_at).follow_ups_open == 1
    box.cases.backfill_and_emit_sla_warnings()
    assert box.repo.get_case(cid).follow_up.done_by_case_id is None

    # DA has day precision only; preserve the existing sent-time rule on the same day.
    recent_id = _control_study(c, vet, cid)
    assert c.get("/api/v1/care/overview", headers=_hdr(vet)).json()["follow_ups"] == []
    box.cases.backfill_and_emit_sla_warnings()
    assert box.repo.get_case(cid).follow_up.done_by_case_id == recent_id
