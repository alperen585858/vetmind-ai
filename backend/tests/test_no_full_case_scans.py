"""#342: admin and report paths no longer read every case document at once.

The world is the shared multi-clinic seed on a SQLite store. After it is built,
``list_cases`` raises, so any path that still reads the whole table fails here. Each
result is compared with the old computation over the full list (taken before the
switch), and the training export is checked from a second clinic's radiologist.
"""

from __future__ import annotations

from dataclasses import replace

import pytest
from fastapi.testclient import TestClient

from app.auth.principal import AuthPrincipal
from app.auth.tenancy import can_access_owned
from app.container import AppContainer
from app.demo_seed import seed_clinic_world
from app.evaluation.model_review import CaseReview, summarize_reviews
from app.llm.feedback import collect_feedback, export_chat_jsonl, export_jsonl, summarize
from app.llm.warning_feedback import minor_checks, summarize_verdicts
from app.main import create_app
from app.schemas.enums import CaseLifecycleStatus
from app.security.retention import apply_case_retention, open_case_ids
from app.services.architecture_status import RECENT_CASES, _recent_usage
from app.services.sqlite_repository import SqliteCaseRepository
from tests.test_phase6_e2e_journey import _hdr, _mem_settings

STAFF = "No-Scan-World-2026!"


def _no_full_scan(*_a, **_k):
    raise AssertionError("list_cases() read every case (#342)")


@pytest.fixture(scope="module")
def world(tmp_path_factory):
    tmp = tmp_path_factory.mktemp("noscan")
    settings = _mem_settings(
        tmp,
        auth_enabled=True,
        jwt_secret="noscan-test-secret",
        auth_api_key="noscan-key",
        tenant_isolation=True,
        audit_log_path=tmp / "audit.jsonl",
    )
    repo = SqliteCaseRepository(tmp / "cases.sqlite3")
    container = AppContainer(repo=repo, settings=settings)
    seed_clinic_world(container, staff_password=STAFF)
    for case in repo.list_cases():  # approved world reports count for training feedback
        if case.status == CaseLifecycleStatus.APPROVED:
            case.training_opt_in = True
            case.demo_seed = False  # feedback leaves scripted demo approvals out
            repo.save_case(case)
    container.retention_policy = replace(container.retention_policy, dicom_days=30, reports_days=30)
    full = repo.list_cases()  # the old computations' input, read once before the switch
    repo.list_cases = _no_full_scan  # type: ignore[method-assign]
    client = TestClient(create_app(container))
    tokens = {}
    for email in ("admin@demo.local", "expert-b@demo.local"):
        res = client.post("/api/v1/auth/login", json={"email": email, "password": "demo1234"})
        assert res.status_code == 200, res.text
        tokens[email] = _hdr(res.json()["access_token"])
    return client, container, full, tokens


def test_model_review_summary_reads_runs_in_bulk(world) -> None:
    client, container, full, tokens = world
    repo = container.repo
    old = []
    for case in full:
        runs = repo.list_model_runs(case.case_id)
        if runs:
            old.append(CaseReview(case.case_id, runs, repo.list_model_decisions(case.case_id)))
    assert old, "no model runs in the world, the check would prove nothing"
    settings = container.settings
    want = summarize_reviews(old, min_decisions=settings.review_min_decisions, min_cases=settings.review_min_cases)
    res = client.get("/api/v1/models/review-summary", headers=tokens["admin@demo.local"])
    assert res.status_code == 200, res.text
    assert res.json() == want


def test_feedback_summaries_and_exports_match(world) -> None:
    client, container, full, tokens = world
    admin = tokens["admin@demo.local"]
    records = collect_feedback(full)
    assert records, "no expert-reviewed drafts, the check would prove nothing"
    res = client.get("/api/v1/llm/feedback", headers=admin)
    assert res.status_code == 200 and res.json() == summarize(records)
    res = client.get("/api/v1/llm/warning-feedback", headers=admin)
    assert res.status_code == 200
    assert res.json() == summarize_verdicts(full, minor_checks(container.app_settings))

    def lines(text: str) -> list[str]:  # cases created in the same instant may swap places
        return sorted(text.splitlines())

    res = client.get("/api/v1/llm/feedback/export", headers=admin)
    assert res.status_code == 200 and lines(res.text) == lines(export_jsonl(records))
    res = client.get("/api/v1/llm/feedback/export?format=chat", headers=admin)
    want = export_chat_jsonl(full, language=container.settings.llm_report_language)
    assert res.status_code == 200 and lines(res.text) == lines(want) and want


def test_retention_plan_matches(world) -> None:
    client, container, full, tokens = world
    res = client.get("/api/v1/admin/retention/plan", headers=tokens["admin@demo.local"])
    assert res.status_code == 200, res.text
    old = apply_case_retention(full, container.retention_policy, quarantine=container.quarantine, dry_run=True)
    planned = [(i.kind, i.target, i.blocked) for i in old.planned]
    assert planned, "nothing planned, the check would prove nothing"
    # Same items; cases created in the same instant may come in another order.
    assert sorted((p["kind"], p["target"], p["blocked"]) for p in res.json()["planned"]) == sorted(planned)


def test_open_cases_for_artifact_retention_match(world) -> None:
    _, container, full, _ = world
    from app.api.admin_retention import _open_case_ids

    assert _open_case_ids(container) == open_case_ids(full)


def test_architecture_counts_and_recent_cases_match(world) -> None:
    _, container, full, _ = world
    usage = _recent_usage(container)
    waiting = {CaseLifecycleStatus.AWAITING_REVIEW, CaseLifecycleStatus.MANUAL_REVIEW}
    assert usage["awaiting_review"] == sum(c.status in waiting for c in full)
    assert usage["approved"] == sum(c.status == CaseLifecycleStatus.APPROVED for c in full)
    recent = sorted(full, key=lambda c: c.updated_at, reverse=True)[:RECENT_CASES]
    assert usage["jobs_seen"] == sum(1 for c in recent if c.latest_job_id and container.repo.get_job(c.latest_job_id))


def test_payout_sync_reads_approved_cases_only(world) -> None:
    _, container, full, _ = world
    approved = [c for c in full if c.status == CaseLifecycleStatus.APPROVED]
    service = container.radiologist_payouts
    service.sync_from_cases()
    assert all(service._store.get_by_case(c.case_id) is not None for c in approved)  # noqa: SLF001
    assert service.sync_from_cases() == 0


def test_training_export_stays_in_the_callers_clinic(world) -> None:
    """The radiologist of clinic B exports only what the old full read allowed them."""
    client, container, full, tokens = world
    expert_b = AuthPrincipal(subject="expert-b@demo.local", role="expert", via="jwt", clinic_id="clinic-demo-b")
    isolation = True
    want = [c.case_id for c in full if can_access_owned(expert_b, c, isolation=isolation)][:200]
    assert want and all(c.clinic_id == "clinic-demo-b" for c in full if c.case_id in want)
    res = client.post(
        "/api/v1/training/export",
        json={"dataset_version": "noscan-1", "policy": "all"},
        headers=tokens["expert-b@demo.local"],
    )
    assert res.status_code == 200, res.text
    assert sorted(res.json()["manifest"]["source_case_ids"]) == sorted(want)


def test_interrupted_analysis_recovery_closes_an_analyzing_case(world) -> None:
    _, container, full, _ = world
    from app.schemas.jobs import JobStatus

    case = container.repo.get_case(full[0].case_id)
    assert case is not None and case.latest_job_id
    job = container.repo.get_job(case.latest_job_id)
    assert job is not None
    job.status = JobStatus.RUNNING
    container.repo.save_job(job)
    case.status = CaseLifecycleStatus.ANALYZING
    container.repo.save_case(case)
    assert container.analysis.recover_interrupted_jobs() == 1
    assert container.repo.get_job(job.job_id).status == JobStatus.FAILED  # type: ignore[union-attr]
    assert container.repo.get_case(case.case_id).status != CaseLifecycleStatus.ANALYZING  # type: ignore[union-attr]


def test_recovery_closes_the_job_of_a_case_approved_during_reanalysis(world) -> None:
    """A case can leave ANALYZING while its re-analysis job still runs (approved or rejected
    meanwhile). After a restart that job must still be closed, as the old full scan did."""
    _, container, full, _ = world
    from app.schemas.jobs import JobStatus

    case = next(c for c in (container.repo.get_case(f.case_id) for f in full) if c and c.latest_job_id)
    job = container.repo.get_job(case.latest_job_id)  # type: ignore[arg-type]
    assert job is not None
    job.status = JobStatus.RUNNING
    container.repo.save_job(job)
    case.status = CaseLifecycleStatus.APPROVED
    container.repo.save_case(case)
    assert container.analysis.recover_interrupted_jobs() == 1
    assert container.repo.get_job(job.job_id).status == JobStatus.FAILED  # type: ignore[union-attr]
    assert container.repo.get_case(case.case_id).status == CaseLifecycleStatus.APPROVED  # type: ignore[union-attr]
