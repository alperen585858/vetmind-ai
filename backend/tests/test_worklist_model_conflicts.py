"""The worklist marks and filters cases whose models disagree in the latest analysis."""

from __future__ import annotations

from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.container import AppContainer
from app.main import create_app
from app.models.interfaces import ImagingAdapterError
from app.orchestration.model_runs import conflicting_findings
from app.schemas.findings import Finding
from app.schemas.model_runs import ModelRun, ModelRunOutcome
from app.services.case_columns import CaseQuery
from app.services.repository import InMemoryCaseRepository
from app.services.sqlite_repository import SqliteCaseRepository
from tests.test_model_runs import A, B, _analyze, _runs, _wrap
from tests.test_phase6_e2e_journey import _auth_client, _hdr, _mem_settings, _token

VET = {"X-VetMind-Demo-Role": "vet"}
EXPERT = {"X-VetMind-Demo-Role": "expert"}


@pytest.fixture(params=["memory", "sqlite"])
def world(request, tmp_path: Path):
    repo = InMemoryCaseRepository() if request.param == "memory" else SqliteCaseRepository(tmp_path / "c.sqlite3")
    container = AppContainer(repo=repo, settings=_mem_settings(tmp_path))
    return TestClient(create_app(container)), container


def _list(client, **params) -> dict[str, int | None]:
    res = client.get("/api/v1/cases/worklist", params=params, headers=EXPERT)
    assert res.status_code == 200, res.text
    rows = {r["case_id"]: r["model_conflicts"] for r in res.json()}
    assert res.headers["X-Total-Count"] == str(len(rows))
    return rows


def _agree(container) -> None:
    def same(out) -> None:
        first = out.findings[0]
        out.findings = [first.model_copy(update={"finding_code": "IVDD", "anatomical_location": "C5-C6", "description": "Solda taşma.",
            "laterality": "LEFT", "finding_status": "suspected"})]

    for model in (A, B):
        _wrap(container, model, mutate=same)


def test_only_disagreeing_cases_are_marked_filtered_and_counted(world) -> None:
    client, container = world
    clash, _ = _analyze(client)
    _agree(container)
    calm, _ = _analyze(client)
    rows = _list(client)
    assert rows[clash] == 1 and rows[calm] == 0
    assert _list(client, model_conflict=True) == {clash: 1}
    counts = client.get("/api/v1/cases/worklist/counts", headers=EXPERT).json()
    assert counts["model_conflicts"] == 1 and counts["all"] == len(rows)
    only = client.get("/api/v1/cases/worklist/counts", params={"model_conflict": True}, headers=EXPERT).json()
    assert only["all"] == 1 and only["model_conflicts"] == 1


def test_the_mark_follows_the_latest_analysis(world) -> None:
    client, container = world
    case_id, _ = _analyze(client)
    _agree(container)
    assert client.post(f"/api/v1/cases/{case_id}/analyze").status_code == 200
    assert _list(client)[case_id] == 0 and _list(client, model_conflict=True) == {}


def test_a_failed_new_analysis_does_not_keep_the_old_mark(world) -> None:
    client, container = world
    case_id, _ = _analyze(client)
    for model in (A, B):
        _wrap(container, model, exc=ImagingAdapterError("down"))
    client.post(f"/api/v1/cases/{case_id}/analyze")
    assert _list(client, model_conflict=True) == {}
    # A failed analysis says nothing about agreement: unknown, never a reassuring 0.
    assert _list(client)[case_id] is None
    container.analysis.fill_model_conflicts()  # the startup pass does not invent a 0 either
    assert _list(client)[case_id] is None


def test_a_vet_learns_nothing_about_it(world) -> None:
    client, _ = world
    case_id, _ = _analyze(client)
    assert _list(client)[case_id] == 1
    # Also with auth off: the demo role decides, as for /cases/{id}/model-runs.
    record = f"/api/v1/cases/{case_id}"
    assert client.get(record, headers=EXPERT).json()["model_conflicts"]["findings"] == 1
    for role in ("vet", "clinic_owner", "owner", "expert", "admin"):
        hdr = {"X-VetMind-Demo-Role": role}
        allowed = client.get(f"{record}/model-runs", headers=hdr).status_code == 200
        res = client.get(record, headers=hdr)
        assert (res.status_code == 200 and res.json()["model_conflicts"] is not None) == allowed, role
    for path in ("/api/v1/cases", "/api/v1/cases/worklist"):
        assert all(r["model_conflicts"] is None for r in client.get(path, headers=VET).json())
    assert client.get("/api/v1/cases/worklist/counts", headers=VET).json()["model_conflicts"] is None
    for path in ("worklist", "worklist/counts"):
        assert client.get(f"/api/v1/cases/{path}", params={"model_conflict": True}, headers=VET).status_code == 403


def test_another_clinics_expert_sees_neither_row_nor_count(tmp_path: Path) -> None:
    client = _auth_client(tmp_path)
    container = client.app.state.container
    expert = _hdr(_token(client, "expert@demo.local"))
    vet = _hdr(_token(client, "vet@demo.local"))
    case_id, _ = _analyze_as(client, vet)
    # The sending vet opens the case but does not learn that the models disagree.
    assert client.get(f"/api/v1/cases/{case_id}", headers=vet).json()["model_conflicts"] is None
    assert client.get(f"/api/v1/cases/{case_id}", headers=expert).json()["model_conflicts"]["findings"] == 1
    case = container.repo.get_case(case_id)
    assert case.model_conflicts.findings == 1
    case.clinic_id, case.owner_subject = "clinic-elsewhere", "vet@elsewhere"
    container.repo.save_case(case)
    assert client.get("/api/v1/cases/worklist", params={"model_conflict": True}, headers=expert).json() == []
    assert client.get("/api/v1/cases/worklist/counts", headers=expert).json()["model_conflicts"] == 0


def _analyze_as(client, headers) -> tuple[str, dict]:
    from tests.conftest import make_payload

    made = client.post("/api/v1/cases", json=make_payload(scenario="conflicting").model_dump(mode="json"), headers=headers)
    assert made.status_code == 201, made.text
    case_id = made.json()["case_id"]
    res = client.post(f"/api/v1/cases/{case_id}/analyze", headers=headers)
    assert res.status_code == 200, res.text
    return case_id, res.json()


def test_waiting_cases_analysed_before_this_existed_are_filled_in_once(world) -> None:
    client, container = world
    case_id, _ = _analyze(client)
    case = container.repo.get_case(case_id)
    case.model_conflicts = None
    container.repo.save_case(case)
    assert _list(client)[case_id] is None and _list(client, model_conflict=True) == {}
    assert container.repo.count_cases(CaseQuery(model_conflict_unknown=True)) >= 1
    stamp = container.repo.get_case(case_id).updated_at
    assert container.analysis.fill_model_conflicts() >= 1
    assert container.repo.get_case(case_id).updated_at == stamp  # not an edit of the case
    assert _list(client, model_conflict=True) == {case_id: 1}
    assert container.analysis.fill_model_conflicts() == 0


def test_marks_counted_with_an_older_rule_are_counted_again_once(world, monkeypatch) -> None:
    """#401: after the conflict rule changes, waiting cases are counted again at startup;
    approved ones keep the mark they were approved with."""
    from app.orchestration.model_runs import CONFLICT_RULE
    from app.schemas.enums import CaseLifecycleStatus
    from app.schemas.model_runs import ModelConflictMark

    rule = CONFLICT_RULE
    client, container = world
    waiting, _ = _analyze(client)
    done, _ = _analyze(client)
    for cid, status in ((waiting, None), (done, CaseLifecycleStatus.APPROVED)):
        case = container.repo.get_case(cid)
        assert case.model_conflicts.rule == rule
        # A count the old rule got wrong: the models of these analyses disagree on one finding.
        case.model_conflicts = ModelConflictMark(job_id=case.latest_job_id, findings=0, rule=rule)
        if status is not None:
            case.status = status
        container.repo.save_case(case)
    stamps = {cid: container.repo.get_case(cid).updated_at for cid in (waiting, done)}
    assert container.analysis.fill_model_conflicts() == 0  # same rule: nothing to do

    monkeypatch.setattr("app.services.analysis_application.CONFLICT_RULE", rule + 1)
    assert container.analysis.fill_model_conflicts() == 1
    # Not an edit of either case (checked before the worklist call below, which runs SLA work).
    assert {cid: container.repo.get_case(cid).updated_at for cid in (waiting, done)} == stamps
    mark = container.repo.get_case(waiting).model_conflicts
    assert (mark.findings, mark.rule) == (1, rule + 1)
    kept = container.repo.get_case(done).model_conflicts
    assert (kept.findings, kept.rule) == (0, rule)  # approved: not counted again
    assert _list(client, model_conflict=True) == {waiting: 1}
    assert container.analysis.fill_model_conflicts() == 0  # a second start finds nothing


def test_one_unreadable_case_does_not_stop_the_start(world, monkeypatch) -> None:
    client, container = world
    bad, _ = _analyze(client)
    good, _ = _analyze(client)
    for cid in (bad, good):
        case = container.repo.get_case(cid)
        case.model_conflicts = None
        container.repo.save_case(case)
    real = container.repo.list_model_runs

    def read(case_id):
        if case_id == bad:
            raise ValueError("broken")
        return real(case_id)

    monkeypatch.setattr(container.repo, "list_model_runs", read)
    container.analysis.fill_model_conflicts()
    assert _list(client, model_conflict=True) == {good: 1}


def _run(base: dict, model: str, *findings: Finding, outcome=ModelRunOutcome.FINDINGS) -> ModelRun:
    run = ModelRun.model_validate(base)
    out = run.output.model_copy(update={"findings": list(findings)})
    return run.model_copy(update={"run_id": f"run-{model}", "model_id": model, "output": out, "outcome": outcome})


def test_counts_rows_between_models_as_the_models_tab_does(client) -> None:
    case_id, _ = _analyze(client)
    base = _runs(client, case_id)[A]
    template = Finding.model_validate(base["output"]["findings"][0])

    def f(model: str, n: int, place: str, side: str) -> Finding:
        return template.model_copy(update={
            "finding_id": f"{model}-{n}", "source_model": model, "finding_code": "IVDD",
            "anatomical_location": place, "description": "Taşma.", "laterality": side, "evidence_references": [],
        })

    left, right = f("a", 1, "C5-C6", "LEFT"), f("b", 1, "C5-C6", "RIGHT")
    assert conflicting_findings([_run(base, "a", left), _run(base, "b", right)]) == 1
    assert conflicting_findings([_run(base, "a", left), _run(base, "b", right), _run(base, "c", f("c", 1, "C5-C6", "LEFT"))]) == 1
    two = [_run(base, "a", left, f("a", 2, "L1-L2", "LEFT")), _run(base, "b", right, f("b", 2, "L1-L2", "RIGHT"))]
    assert conflicting_findings(two) == 2
    # One model against itself, and a model that gave no usable answer, are no disagreement.
    assert conflicting_findings([_run(base, "a", left, f("a", 2, "C5-C6", "RIGHT")), _run(base, "b")]) == 0
    assert conflicting_findings([_run(base, "a", left), _run(base, "b", right, outcome=ModelRunOutcome.UNSUPPORTED)]) == 0
    assert conflicting_findings([]) == 0


def test_list_rows_stored_before_the_mark_existed_are_rebuilt(tmp_path: Path) -> None:
    """A row saved by the previous projection has no mark: it is rebuilt, not shown as unknown."""
    import json

    from tests.test_phase6_e2e_journey import make_payload

    repo = SqliteCaseRepository(tmp_path / "c.sqlite3")
    client = TestClient(create_app(AppContainer(repo=repo, settings=_mem_settings(tmp_path))))
    case_id = client.post("/api/v1/cases", json=make_payload().model_dump(mode="json")).json()["case_id"]
    with repo._lock:  # as the code before the mark wrote it
        row = repo._conn.execute("SELECT summary FROM cases WHERE case_id = ?", (case_id,)).fetchone()
        old = {k: v for k, v in json.loads(row["summary"]).items() if k != "_model_conflicts"}
        repo._conn.execute("UPDATE cases SET summary = ?, summary_version = 1 WHERE case_id = ?", (json.dumps(old), case_id))
        repo._conn.commit()
    assert _list(client)[case_id] == 0  # never analysed: nothing to disagree on


def _decide(client, case_id, **body):
    entry = client.get(f"/api/v1/cases/{case_id}/model-runs", headers=EXPERT).json()[0]
    res = client.post(
        f"/api/v1/cases/{case_id}/model-decisions",
        json={"job_id": entry["job_id"], "kind": "conflict", "conflict_key": entry["conflict_rows"][0]["key"], **body},
        headers=EXPERT,
    )
    assert res.status_code == 201, res.text


def test_a_decided_conflict_leaves_the_filter_and_a_withdrawal_brings_it_back(world) -> None:
    client, container = world
    case_id, _ = _analyze(client)
    assert _list(client, model_conflict=True) == {case_id: 1}
    stamp = container.repo.get_case(case_id).updated_at
    _decide(client, case_id, conflict_choice="model", right_model_id=A)
    assert _list(client)[case_id] == 0 and _list(client, model_conflict=True) == {}
    assert container.repo.get_case(case_id).updated_at == stamp  # the mark is no edit of the case
    _decide(client, case_id, withdraw=True)
    assert _list(client, model_conflict=True) == {case_id: 1}


def test_the_start_up_count_leaves_decided_rows_out(world) -> None:
    client, container = world
    case_id, _ = _analyze(client)
    _decide(client, case_id, conflict_choice="none")
    case = container.repo.get_case(case_id)
    case.model_conflicts = None  # as if analysed before the mark existed
    container.repo.save_case(case)
    assert container.analysis.fill_model_conflicts() == 1
    assert container.repo.get_case(case_id).model_conflicts.findings == 0
