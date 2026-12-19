"""#368: the vet dashboard is counted on the server over every visible case, not the browser store."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone

from app.auth.principal import AuthPrincipal
from app.schemas.case import CaseMessage
from app.schemas.enums import CaseLifecycleStatus as S
from app.schemas.enums import Species
from tests.conftest import make_payload

NOW = datetime(2026, 12, 17, 12, 0, tzinfo=timezone.utc)  # a Thursday
VET = "vet@x.test"


def _seed(container, monkeypatch) -> None:
    monkeypatch.setattr("app.services.case_listing.utcnow", lambda: NOW)
    base = container.cases.create_case(make_payload())
    rows = [
        # (case_id, status, species, days ago, delivered, unread message for VET)
        (base.case_id, S.CANCELLED, Species.CANINE, 1, False, False),  # never shown
        ("case-failed", S.FAILED, Species.CANINE, 2, False, True),  # failed wins over the message
        ("case-msg", S.AWAITING_REVIEW, Species.FELINE, 3, False, True),
        ("case-ready", S.APPROVED, Species.CANINE, 4, False, False),
        ("case-ready-msg", S.APPROVED, Species.OTHER, 5, False, True),  # listed under messages
        ("case-shared", S.APPROVED, Species.FELINE, 6, True, False),
        ("case-draft", S.CREATED, Species.CANINE, 7, False, False),
        ("case-ai", S.ANALYZING, Species.CANINE, 8, False, False),
        ("case-rev", S.REVISION_REQUESTED, Species.CANINE, 60, False, False),  # outside the 8 weeks
    ]
    for case_id, status, species, days, delivered, unread in rows:
        case = base.model_copy(deep=True)
        if case_id != base.case_id:
            case._row_version = None
        case.case_id = case_id
        case.status = status
        case.species = species
        case.created_at = NOW - timedelta(days=days)
        case.updated_at = case.created_at
        case.report_delivered_at = NOW if delivered else None
        case.messages = []
        # A message the vet wrote, and one the vet already read: neither is unread.
        case.messages.append(CaseMessage(case_id=case_id, author_id=VET, author_role="vet", body="synthetic"))
        case.messages.append(
            CaseMessage(case_id=case_id, author_id="rad@x.test", author_role="expert", body="seen", read_by=[VET])
        )
        if unread:
            case.messages.append(
                CaseMessage(case_id=case_id, author_id="rad@x.test", author_role="expert", body="synthetic")
            )
        container.repo.save_case(case)


def _vet() -> AuthPrincipal:
    return AuthPrincipal(subject=VET, role="vet", via="jwt")


def test_pipeline_species_weeks_and_recent(container, monkeypatch) -> None:
    _seed(container, monkeypatch)
    out = container.cases.vet_overview(principal=None, weeks=8)
    assert out["pipeline"] == {"preparing": 3, "review": 2, "ready": 2, "shared": 1}
    assert out["species"] == {"dog": 5, "cat": 2, "other": 1}  # the cancelled draft is left out
    weeks = out["weeks"]
    assert len(weeks) == 8 and weeks[-1]["start"] == "2026-12-14" and weeks[0]["start"] == "2026-10-26"
    # Dec 14-17: 1-3 days ago; Dec 7-13: 4-8 days ago; case-rev is 60 days old.
    assert [w["count"] for w in weeks] == [0, 0, 0, 0, 0, 0, 5, 2]
    assert [c.case_id for c in out["recent"]] == [
        "case-failed",
        "case-msg",
        "case-ready",
        "case-ready-msg",
        "case-shared",
    ]


def test_todos_for_the_signed_in_vet(container, monkeypatch) -> None:
    _seed(container, monkeypatch)
    out = container.cases.vet_overview(principal=_vet(), todo_limit=10)
    assert out["todo_counts"] == {"failed": 1, "messages": 2, "report": 1, "draft": 1}
    assert out["todo_total"] == 5
    assert [(t["kind"], t["case"].case_id) for t in out["todos"]] == [
        ("failed", "case-failed"),
        ("messages", "case-msg"),
        ("messages", "case-ready-msg"),
        ("report", "case-ready"),
        ("draft", "case-draft"),
    ]
    # The limit cuts the list, never the counts.
    short = container.cases.vet_overview(principal=_vet(), todo_limit=2)
    assert [t["case"].case_id for t in short["todos"]] == ["case-failed", "case-msg"]
    assert short["todo_total"] == 5


def test_reports_on_their_way_least_time_left_first(container, monkeypatch) -> None:
    _seed(container, monkeypatch)
    for case_id, hours in (("case-msg", 20), ("case-rev", 3)):
        case = container.repo.get_case(case_id)
        case.review_due_at = NOW + timedelta(hours=hours)
        container.repo.save_case(case)
    out = container.cases.vet_overview(principal=_vet())
    # Failed, draft, cancelled and finished cases are not on their way.
    assert [c.case_id for c in out["on_the_way"]][:2] == ["case-rev", "case-msg"]
    assert {c.case_id for c in out["on_the_way"]} == {"case-rev", "case-msg", "case-ai"}


def test_without_a_subject_there_are_no_message_todos(container, monkeypatch) -> None:
    _seed(container, monkeypatch)
    out = container.cases.vet_overview(principal=None, todo_limit=10)
    assert out["todo_counts"] == {"failed": 1, "messages": 0, "report": 2, "draft": 1}


def test_weeks_follow_the_viewer_calendar(container, monkeypatch) -> None:
    _seed(container, monkeypatch)
    # 14 hours ahead, it is already Friday Dec 18 (02:00): the week still starts on Monday Dec 14.
    out = container.cases.vet_overview(principal=None, weeks=1, utc_offset_minutes=14 * 60)
    assert out["weeks"] == [{"start": "2026-12-14", "count": 3}]


def test_endpoint_shape(client, container, monkeypatch) -> None:
    _seed(container, monkeypatch)
    res = client.get("/api/v1/cases/overview", params={"todo_limit": 3, "recent_limit": 2, "weeks": 4})
    assert res.status_code == 200, res.text
    body = res.json()
    assert set(body) == {"pipeline", "species", "todo_counts", "todo_total", "todos", "on_the_way", "weeks", "recent"}
    assert len(body["todos"]) == 3 and len(body["recent"]) == 2 and len(body["weeks"]) == 4
    assert client.get("/api/v1/cases/overview", params={"todo_limit": 21}).status_code == 422


def test_migration_0016_marks_delivered_reports(container, tmp_path) -> None:
    """Rows written before 0016 get the column from their payload (only approved, delivered ones)."""
    import sqlite3

    from app.services.case_columns import CaseQuery
    from app.services.sqlite_repository import SqliteCaseRepository
    from app.storage.sql import run_migrations, sqlite_url

    path = tmp_path / "c.sqlite3"
    repo = SqliteCaseRepository(path)
    base = container.cases.create_case(make_payload())
    for case_id, status, delivered in (
        ("case-shared", S.APPROVED, True),
        ("case-ready", S.APPROVED, False),
        ("case-open", S.AWAITING_REVIEW, False),
    ):
        case = base.model_copy(deep=True)
        case._row_version = None
        case.case_id = case_id
        case.status = status
        case.report_delivered_at = NOW if delivered else None
        repo.save_case(case)
    repo.close()
    with sqlite3.connect(path) as conn:  # back to before 0016
        conn.execute("ALTER TABLE cases DROP COLUMN report_delivered")
        conn.execute("UPDATE alembic_version SET version_num = '0015_case_model_conflict'")
    run_migrations(sqlite_url(path))
    repo = SqliteCaseRepository(path)
    assert [c.case_id for c in repo.query_cases(CaseQuery(report_delivered=True))] == ["case-shared"]
    repo.close()
