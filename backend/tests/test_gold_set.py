"""Gold set export: approved reports → reference set (app/evaluation/gold_set.py)."""

from __future__ import annotations

from fastapi.testclient import TestClient

from app.evaluation.gold_set import build_gold_set, gold_case_id
from app.evaluation.reference_eval import ReferenceSet
from tests.conftest import make_payload


def _approved(client: TestClient, container, *, impression: str, opt_in: bool = True) -> str:  # noqa: ANN001
    case_id = client.post("/api/v1/cases", json=make_payload().model_dump(mode="json")).json()["case_id"]
    client.post(f"/api/v1/cases/{case_id}/analyze")
    client.put(f"/api/v1/cases/{case_id}/report/draft", json={"editor_id": "expert-1", "impression": impression})
    r = client.post(f"/api/v1/cases/{case_id}/review", json={"reviewer_id": "expert-demo", "action": "approve"})
    assert r.status_code == 200, r.text
    case = container.repo.get_case(case_id)
    case.training_opt_in = opt_in
    container.repo.save_case(case)
    return case_id


def test_approved_reports_become_anonymous_reference_cases(client: TestClient, container) -> None:  # noqa: ANN001
    kept = _approved(client, container, impression="Pax için menenjiyom olasıdır.")
    _approved(client, container, impression="Kitle olası.", opt_in=False)
    _approved(client, container, impression="Sahibi ali@example.com adresinden ulaşılabilir.")

    export = build_gold_set(container.repo.list_cases(), name="t", include_synthetic=True)
    ReferenceSet.model_validate(export.reference_set.model_dump())  # loads like a hand-made set
    assert export.skipped == {"no_opt_in": 1}
    by_id = {c.id: c for c in export.reference_set.cases}
    case = by_id[gold_case_id(kept)]
    assert kept not in case.id
    assert "Pax" not in case.reference_report.impression and "menenjiyom" in case.reference_report.impression
    assert case.findings  # the system's findings the radiologist did not reject
    assert not any("ali@example.com" in c.reference_report.impression for c in export.reference_set.cases)
    assert export.reference_set.synthetic  # demo findings


def test_text_the_scanner_still_flags_is_left_out(client: TestClient, container, monkeypatch) -> None:  # noqa: ANN001
    import app.evaluation.gold_set as gold

    _approved(client, container, impression="Kitle olası.")
    monkeypatch.setattr(gold, "check_text", lambda text, rel: ["leak"] if "Kitle" in text else [])
    export = build_gold_set(container.repo.list_cases(), name="t", include_synthetic=True)
    assert export.reference_set.cases == [] and export.skipped == {"personal_data_left": 1}


def test_demo_cases_stay_out_unless_asked(client: TestClient, container) -> None:  # noqa: ANN001
    _approved(client, container, impression="Kitle olası.")
    export = build_gold_set(container.repo.list_cases(), name="t")
    assert export.reference_set.cases == [] and export.skipped == {"synthetic": 1}


def test_findings_the_radiologist_rejected_are_left_out(client: TestClient, container) -> None:  # noqa: ANN001
    case_id = _approved(client, container, impression="Kitle olası.")
    case = container.repo.get_case(case_id)
    first = case.structured_findings.findings[0]
    for ev in first.evidence_references:
        ev.review_status = "rejected"
    container.repo.save_case(case)
    [gold] = build_gold_set(container.repo.list_cases(), name="t", include_synthetic=True).reference_set.cases
    n = len(case.structured_findings.findings)
    assert len(gold.findings) == (n - 1 if first.evidence_references else n)


def test_a_breed_holding_the_patient_name_is_dropped(client: TestClient, container) -> None:  # noqa: ANN001
    case_id = _approved(client, container, impression="Kitle olası.")
    case = container.repo.get_case(case_id)
    case.breed = case.patient_name
    container.repo.save_case(case)
    [gold] = build_gold_set(container.repo.list_cases(), name="t", include_synthetic=True).reference_set.cases
    assert gold.breed is None
