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


def test_a_demo_case_read_by_a_real_model_is_still_synthetic(client: TestClient, container) -> None:  # noqa: ANN001
    case = container.repo.get_case(_approved(client, container, impression="Kitle olası."))
    for finding in case.structured_findings.findings:
        finding.synthetic = False
    case.demo_seed = True
    container.repo.save_case(case)
    export = build_gold_set(container.repo.list_cases(), name="t")
    assert export.reference_set.cases == [] and export.skipped == {"synthetic": 1}
    asked = build_gold_set(container.repo.list_cases(), name="t", include_synthetic=True).reference_set
    assert len(asked.cases) == 1 and asked.synthetic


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


def _set_synthetic(container, case_id: str, value: bool) -> None:  # noqa: ANN001
    case = container.repo.get_case(case_id)
    for finding in case.structured_findings.findings:
        finding.synthetic = value
    container.repo.save_case(case)


def test_a_mixed_set_is_real_data_not_synthetic(client: TestClient, container) -> None:  # noqa: ANN001
    """#218: one real case keeps the whole set under the real-data protections."""
    real = _approved(client, container, impression="Kitle olası.")
    demo = _approved(client, container, impression="Menenjiyom olasıdır.")
    _set_synthetic(container, real, False)
    _set_synthetic(container, demo, True)
    export = build_gold_set(container.repo.list_cases(), name="t", include_synthetic=True)
    assert len(export.reference_set.cases) == 2
    assert export.reference_set.synthetic is False


def test_only_wholly_synthetic_sets_are_marked_synthetic(client: TestClient, container) -> None:  # noqa: ANN001
    for text in ("Kitle olası.", "Menenjiyom olasıdır."):
        _set_synthetic(container, _approved(client, container, impression=text), True)
    assert build_gold_set(container.repo.list_cases(), name="t", include_synthetic=True).reference_set.synthetic


def test_a_case_with_some_real_findings_counts_as_real(client: TestClient, container) -> None:  # noqa: ANN001
    case_id = _approved(client, container, impression="Kitle olası.")
    case = container.repo.get_case(case_id)
    findings = case.structured_findings.findings
    assert len(findings) >= 1
    for i, finding in enumerate(findings):
        finding.synthetic = i > 0
    if len(findings) == 1:
        findings[0].synthetic = False
    container.repo.save_case(case)
    assert build_gold_set(container.repo.list_cases(), name="t", include_synthetic=True).reference_set.synthetic is False


def test_export_refuses_real_text_outside_the_ignored_folder_even_with_synthetic_flag(
    client: TestClient, container, monkeypatch, tmp_path  # noqa: ANN001
) -> None:
    import scripts.gold_set_export as export_script

    real = _approved(client, container, impression="Kitle olası.")
    demo = _approved(client, container, impression="Menenjiyom olasıdır.")
    _set_synthetic(container, real, False)
    _set_synthetic(container, demo, True)
    monkeypatch.setattr(export_script, "build_repository", lambda: container.repo)
    out = tmp_path / "leak.json"
    assert export_script.main(["--include-synthetic", "--out", str(out)]) == 2
    assert not out.exists()

    _set_synthetic(container, real, True)  # now wholly synthetic: allowed anywhere
    assert export_script.main(["--include-synthetic", "--out", str(out)]) == 0
    assert out.exists()
