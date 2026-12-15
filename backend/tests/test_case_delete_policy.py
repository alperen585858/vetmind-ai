"""#78: "hide" removes a case from your own list; only an admin deletes permanently
(with a reason), and that also removes the case's files. Approved reports are kept."""

from pathlib import Path

from tests.test_phase6_e2e_journey import _auth_client, _demo_upload_confirm_analyze, _hdr, _token


def _ids(c, token) -> set[str]:
    return {row["case_id"] for row in c.get("/api/v1/cases", headers=_hdr(token)).json()}


def _approved_case(c, vet, exp) -> str:
    cid = _demo_upload_confirm_analyze(c, headers=_hdr(vet))
    res = c.post(f"/api/v1/cases/{cid}/review", json={"reviewer_id": "x", "action": "approve"}, headers=_hdr(exp))
    assert res.status_code == 200, res.text
    return cid


def test_hiding_an_approved_case_keeps_the_record(tmp_path: Path) -> None:
    c = _auth_client(tmp_path)
    vet, exp, admin = (_token(c, f"{r}@demo.local") for r in ("vet", "expert", "admin"))
    clinic = _token(c, "clinic-owner@demo.local")
    cid = _approved_case(c, vet, exp)

    for token in (clinic, exp, vet):
        assert c.delete(f"/api/v1/cases/{cid}?reason=deneme", headers=_hdr(token)).status_code == 403
        assert c.post(f"/api/v1/cases/{cid}/hide", headers=_hdr(token)).status_code == 204
        assert cid not in _ids(c, token)
    assert cid in _ids(c, admin)  # record kept for everyone who did not hide it
    assert c.get(f"/api/v1/cases/{cid}", headers=_hdr(admin)).status_code == 200


def test_vet_cannot_hard_delete_an_unapproved_case(tmp_path: Path) -> None:
    c = _auth_client(tmp_path)
    vet, admin = _token(c, "vet@demo.local"), _token(c, "admin@demo.local")
    cid = _demo_upload_confirm_analyze(c, headers=_hdr(vet))
    assert c.delete(f"/api/v1/cases/{cid}?reason=deneme", headers=_hdr(vet)).status_code == 403
    assert c.get(f"/api/v1/cases/{cid}", headers=_hdr(admin)).status_code == 200


def test_admin_hard_deletes_case_with_its_files(tmp_path: Path) -> None:
    c = _auth_client(tmp_path)
    vet, exp, admin = (_token(c, f"{r}@demo.local") for r in ("vet", "expert", "admin"))
    cid = _approved_case(c, vet, exp)
    store = c.app.state.container.evidence_store
    working = store.root / "_evidence" / cid
    working.mkdir(parents=True, exist_ok=True)
    (working / "overlay.png").write_bytes(b"x")
    frozen = store.root / "_report_evidence" / cid / "v1"
    frozen.mkdir(parents=True, exist_ok=True)
    assert c.delete(f"/api/v1/cases/{cid}?reason=KVKK silme talebi", headers=_hdr(admin)).status_code == 204
    assert c.get(f"/api/v1/cases/{cid}", headers=_hdr(admin)).status_code == 404
    assert not working.exists()
    assert not frozen.parent.exists()


def test_hard_delete_erases_uploaded_study_and_ingestion_record(tmp_path: Path) -> None:
    """#339: the quarantined DICOM and its parsed headers go with the case (KVKK erasure)."""
    c = _auth_client(tmp_path)
    vet, admin = _token(c, "vet@demo.local"), _token(c, "admin@demo.local")
    container = c.app.state.container
    cid = _demo_upload_confirm_analyze(c, headers=_hdr(vet))
    other = _demo_upload_confirm_analyze(c, headers=_hdr(vet))
    case = container.repo.get_case(cid)
    ingest_id = case.dicom_ingest_id
    folder = container.quarantine.root / ingest_id
    assert ingest_id and folder.is_dir() and container.repo.get_ingestion(ingest_id) is not None
    other_ingest = container.repo.get_case(other).dicom_ingest_id
    # An ingest confirmed into another case, attached here as well, must survive.
    from app.schemas.workflow import AttachmentRef

    case.attachment_refs.append(AttachmentRef(kind="dicom", ingest_id=other_ingest, uploaded_by="vet@demo.local"))
    container.repo.save_case(case)

    assert c.delete(f"/api/v1/cases/{cid}?reason=KVKK silme talebi", headers=_hdr(admin)).status_code == 204
    assert not folder.exists()
    assert container.repo.get_ingestion(ingest_id) is None
    assert (container.quarantine.root / other_ingest).is_dir()
    assert container.repo.get_ingestion(other_ingest) is not None
    assert c.get(f"/api/v1/cases/{other}/dicom/files", headers=_hdr(admin)).json()["files"]
    files_event = [e for e in container.audit.list_events(limit=50) if e["event_type"] == "case.delete_files"]
    assert files_event and files_event[0]["detail"] == f"ingests removed=1; kept (other case)={other_ingest}"


def test_hard_delete_revokes_report_links_and_drops_case_notifications(tmp_path: Path) -> None:
    """#339: nothing that points at the erased case is left behind."""
    from app.services.report_view_tokens import ReportViewTokenError

    c = _auth_client(tmp_path)
    vet, exp, admin = (_token(c, f"{r}@demo.local") for r in ("vet", "expert", "admin"))
    container = c.app.state.container
    cid = _approved_case(c, vet, exp)
    other = _approved_case(c, vet, exp)
    link = container.report_view_tokens.issue(case_id=cid, report_version=1)
    other_link = container.report_view_tokens.issue(case_id=other, report_version=1)
    for case_id in (cid, other):
        container.notifications.notify(
            recipient_subject="vet@demo.local", kind="radiologist_assigned", title="t", body="b",
            link_path=f"/cases/{case_id}", dedupe_key=f"test:{case_id}", case_id=case_id,
        )

    assert c.delete(f"/api/v1/cases/{cid}?reason=KVKK silme talebi", headers=_hdr(admin)).status_code == 204

    try:
        container.report_view_tokens.peek(link)
        raise AssertionError("the report link of an erased case must not open")
    except ReportViewTokenError:
        pass
    assert container.report_view_tokens.peek(other_link).case_id == other
    left = {n.case_id for n in container.notification_store.list_for("vet@demo.local")}
    assert cid not in left and other in left
