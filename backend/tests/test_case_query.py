"""Initiative 1 phase A: SQL case queries match the reference semantics and never leak tenants."""

from __future__ import annotations

import json
import os
import random
import sqlite3
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

import pytest

from app.auth.principal import AuthPrincipal
from app.auth.tenancy import can_access_owned
from app.schemas.case import CaseMessage, CaseRecord, CriticalFinding, FollowUpPlan, PeerReview
from app.schemas.enums import AnatomicalRegion, CaseLifecycleStatus, Modality, Species
from app.schemas.workflow import InfoRequest
from app.services.case_columns import (
    CaseQuery,
    TenantScope,
    apply_query,
    case_columns,
    scope_for_principal,
    summary_projection,
    unread_in_projection,
)
from app.services.repository import InMemoryCaseRepository
from app.services.sqlite_repository import SqlCaseRepository, SqliteCaseRepository
from app.storage.sql import Database, run_migrations, sqlite_url

PG_URL = os.getenv("VETMIND_TEST_DATABASE_URL")
BACKENDS = ["sqlite", pytest.param("postgres", marks=pytest.mark.postgres)]


def _fresh_postgres() -> Database:
    if not PG_URL:
        pytest.skip("Set VETMIND_TEST_DATABASE_URL to run the Postgres parity tests.")
    import psycopg

    with psycopg.connect(PG_URL, autocommit=True) as conn:
        conn.execute("DROP SCHEMA public CASCADE")
        conn.execute("CREATE SCHEMA public")
    return Database(PG_URL)

CLINICS = ["clinic-a", "clinic-b", "clinic-c", None]
PEOPLE = ["vet@a.local", "vet@b.local", "Expert@A.local", "expert@b.local", None]
PET_OWNERS = ["pet1@x.local", "pet2@x.local", None]
STATUSES = list(CaseLifecycleStatus)
BASE = datetime(2026, 11, 1, tzinfo=timezone.utc)


def _synthetic_cases(n: int, seed: int = 7) -> list[CaseRecord]:
    rnd = random.Random(seed)
    out = []
    for i in range(n):
        status = rnd.choice(STATUSES)
        case = CaseRecord(
            case_id=f"case-{i:05d}",
            patient_name=f"Synthetic {i}",
            species=Species.CANINE,
            modality=Modality.MR,
            anatomical_region=AnatomicalRegion.BRAIN,
            status=status,
            clinic_id=rnd.choice(CLINICS),
            owner_subject=rnd.choice(PEOPLE),
            pet_owner_subject=rnd.choice(PET_OWNERS),
            assigned_reviewer_id=rnd.choice(PEOPLE),
            patient_id=rnd.choice(["pat-1", "pat-2", None]),
            # Same timestamp for some rows: order must fall back to case_id identically everywhere.
            # Some with microseconds: isoformat drops ".000000", which must still sort right.
            created_at=BASE + timedelta(minutes=rnd.randint(0, 40), microseconds=rnd.choice([0, 0, 1, 250000])),
            review_due_at=BASE + timedelta(days=2) if rnd.random() < 0.4 else None,
        )
        case.priority = rnd.choice(["normal", "normal", "urgent", "stat", "high"])
        case.breed = rnd.choice([None, "Golden Retriever", "Tekir 50%_x"])
        if rnd.random() < 0.1:
            case.hidden_for = [rnd.choice(["vet@a.local", "expert@a.local"])]
        for _ in range(rnd.choice([0, 0, 1, 2])):
            case.messages.append(
                CaseMessage(
                    author_id=rnd.choice(["vet@a.local", "Expert@A.local", "expert@b.local"]),
                    author_role="vet",
                    body="synthetic",
                    read_by=rnd.choice([[], ["vet@a.local"], ["expert@b.local", "vet@a.local"]]),
                )
            )
        # Without a random draw, so the other fields stay as they were (#368 vet dashboard).
        if status == CaseLifecycleStatus.APPROVED and len(case.messages) != 1:
            case.report_delivered_at = BASE
        if i % 5 == 0:
            case.info_requests = [
                InfoRequest(from_role="vet", from_subject="vet@a.local", to_role="expert", body="synthetic", status=s)
                for s in (["ANSWERED", "OPEN"] if i % 10 == 0 else ["CLOSED"])
            ]
        if rnd.random() < 0.3:
            case.peer_review = PeerReview(
                reviewer_id=rnd.choice(["Expert@A.local", "expert@b.local"]),
                report_version=1,
                completed_at=BASE if rnd.random() < 0.5 else None,
            )
        if status == CaseLifecycleStatus.APPROVED and rnd.random() < 0.5:
            case.critical_finding = CriticalFinding(
                note="synthetic", flagged_by="expert@a.local", acknowledged_at=BASE if rnd.random() < 0.5 else None
            )
        if status == CaseLifecycleStatus.APPROVED and rnd.random() < 0.5:
            case.follow_up = FollowUpPlan(
                due_date=date(2026, 12, 1), weeks=4, set_by="expert@a.local",
                dismissed_at=BASE if rnd.random() < 0.5 else None,
            )
        out.append(case)
    return out


PRINCIPALS = [
    AuthPrincipal(subject="vet@a.local", role="vet", via="jwt", clinic_id="clinic-a"),
    AuthPrincipal(subject="vet@b.local", role="vet", via="jwt", clinic_id="clinic-b"),
    AuthPrincipal(subject="Expert@A.local", role="expert", via="jwt", clinic_id="clinic-a"),
    AuthPrincipal(subject="solo@nowhere.local", role="vet", via="jwt", clinic_id=None),
    AuthPrincipal(subject="vet@b.local", role="vet", via="jwt", clinic_id=None),
    AuthPrincipal(subject="pet1@x.local", role="owner", via="jwt"),
    AuthPrincipal(subject="admin@demo.local", role="admin", via="jwt"),
    AuthPrincipal(subject="clinic-owner@a.local", role="clinic_owner", via="jwt", clinic_id="clinic-a"),
]

QUERIES = [
    CaseQuery(),
    CaseQuery(order="created_asc"),
    CaseQuery(limit=7, offset=3),
    CaseQuery(clinic_ids=frozenset({"clinic-a", "clinic-c"})),
    CaseQuery(clinic_ids=frozenset()),
    CaseQuery(statuses=frozenset({"approved", "awaiting_review"})),
    CaseQuery(assigned_reviewer="EXPERT@a.local"),
    CaseQuery(peer_reviewer_open="expert@a.local"),
    CaseQuery(has_open_peer_review=True),
    CaseQuery(patient_id="pat-2"),
    CaseQuery(owner_subject="vet@a.local"),
    CaseQuery(has_review_due=True),
    CaseQuery(has_review_due=False, order="created_asc", limit=5),
    CaseQuery(care_open=True),
    CaseQuery(care_open=False, statuses=frozenset({"approved"})),
    CaseQuery(report_delivered=True),
    CaseQuery(report_delivered=False, statuses=frozenset({"approved"})),
    CaseQuery(questions="open"),
    CaseQuery(questions="done", scope=TenantScope(clinic_id="clinic-a"), order="updated_desc", limit=5),
    CaseQuery(unread_for="vet@a.local"),
    CaseQuery(unread_for="Expert@A.local", order="created_asc", limit=9),
    CaseQuery(no_unread_for="vet@a.local", statuses=frozenset({"approved", "created"})),
    CaseQuery(scope=TenantScope(clinic_id="clinic-a"), no_unread_for="expert@b.local", report_delivered=False),
    CaseQuery(case_ids=frozenset({"case-00001", "case-00002", "missing"})),
    CaseQuery(scope=TenantScope()),
    CaseQuery(order="priority"),
    CaseQuery(order="due", limit=30, offset=5),
    CaseQuery(modalities=frozenset({"MR"}), priorities=frozenset({"urgent", "stat"})),
    CaseQuery(unassigned=True, order="priority"),
    CaseQuery(unassigned=False, statuses=frozenset({"awaiting_review"})),
    CaseQuery(search="synthetic 1"),
    CaseQuery(search="CASE-0001"),
    CaseQuery(search="50%_x"),  # LIKE wildcards are matched literally
    CaseQuery(search="%"),
    CaseQuery(not_hidden_for="vet@a.local"),
    CaseQuery(patient_ids=frozenset({"pat-1", "nope"})),
    CaseQuery(has_patient_id=False, created_after=(BASE + timedelta(minutes=20)).isoformat()),
    CaseQuery(has_patient_id=True, order="created_asc"),
    *(CaseQuery(scope=scope_for_principal(p, isolation=True)) for p in PRINCIPALS),
    CaseQuery(exclude_statuses=frozenset({"cancelled", "approved"})),
    CaseQuery(peer_completed_after=(BASE - timedelta(days=1)).isoformat(), clinic_ids=frozenset({"clinic-a"})),
    # Paged multi-term scopes are read per term and merged: every order, several pages.
    *(
        CaseQuery(scope=scope_for_principal(p, isolation=True), order=o, limit=7, offset=off)
        for p in (PRINCIPALS[0], PRINCIPALS[5], PRINCIPALS[4])
        for o in ("created_desc", "created_asc", "priority", "due")
        for off in (0, 7, 30)
    ),
    CaseQuery(
        scope=scope_for_principal(PRINCIPALS[2], isolation=True),
        exclude_statuses=frozenset({"cancelled"}),
        not_hidden_for="expert@a.local",
        order="priority",
        limit=10,
        offset=10,
    ),
]


@pytest.fixture(scope="module", params=BACKENDS)
def repos(request, tmp_path_factory) -> tuple[list[CaseRecord], InMemoryCaseRepository, SqlCaseRepository]:
    cases = _synthetic_cases(240)
    mem = InMemoryCaseRepository()
    if request.param == "postgres":
        db = _fresh_postgres()
        run_migrations(db.url)
        sql: SqlCaseRepository = SqlCaseRepository(db.connect())
    else:
        sql = SqliteCaseRepository(tmp_path_factory.mktemp("cq") / "cases.sqlite3")
    for c in cases:
        mem.save_case(c)
        sql.save_case(c)
    return cases, mem, sql


@pytest.mark.parametrize("query", QUERIES, ids=lambda q: repr(q)[:80])
def test_sql_and_memory_agree_with_reference(repos, query: CaseQuery) -> None:
    cases, mem, sql = repos
    expected = [c.case_id for c in apply_query(query, cases)]
    assert [c.case_id for c in mem.query_cases(query)] == expected
    assert [c.case_id for c in sql.query_cases(query)] == expected
    total = len(apply_query(query.unpaged(), cases))
    assert mem.count_cases(query.unpaged()) == total
    assert sql.count_cases(query.unpaged()) == total
    # The list projection: same rows, same order, same content.
    reference = [summary_projection(c) for c in apply_query(query, cases)]
    assert mem.query_summaries(query) == reference
    assert sql.query_summaries(query) == reference
    # SQL aggregates (dashboard counters).
    assert sql.count_by_status_priority(query) == mem.count_by_status_priority(query)
    by_reviewer: dict[str, int] = {}
    for c in apply_query(query.unpaged(), cases):
        if c.assigned_reviewer_id:
            key = c.assigned_reviewer_id.lower()
            by_reviewer[key] = by_reviewer.get(key, 0) + 1
    assert mem.count_by_reviewer(query) == by_reviewer
    assert sql.count_by_reviewer(query) == by_reviewer
    for who in ("vet@a.local", "Expert@A.local", "nobody@x.local"):
        assert sql.count_unread_messages(query, who) == mem.count_unread_messages(query, who)
    assert sql.count_by_column(query, "species") == mem.count_by_column(query, "species")


@pytest.mark.parametrize("isolation", [True, False])
@pytest.mark.parametrize("principal", PRINCIPALS, ids=lambda p: f"{p.role}:{p.subject}:{p.clinic_id}")
def test_scope_never_hides_a_visible_case(repos, principal: AuthPrincipal, isolation: bool) -> None:
    """The SQL scope may over-fetch, never under-fetch: every case the Python gate allows is in it."""
    cases, _mem, sql = repos
    visible = {c.case_id for c in cases if can_access_owned(principal, c, isolation=isolation)}
    scoped = {c.case_id for c in sql.query_cases(CaseQuery(scope=scope_for_principal(principal, isolation=isolation)))}
    assert visible <= scoped
    if isolation and principal.role in {"vet", "expert", "clinic_owner", "owner"}:
        # And it really narrows: other tenants' rows are not loaded.
        assert scoped == visible


def test_columns_follow_every_save(tmp_path: Path) -> None:
    repo = SqliteCaseRepository(tmp_path / "c.sqlite3")
    case = _synthetic_cases(1)[0].model_copy(
        update={"status": CaseLifecycleStatus.APPROVED, "clinic_id": "clinic-a", "critical_finding": None, "follow_up": None}
    )
    repo.save_case(case)
    assert repo.count_cases(CaseQuery(care_open=True)) == 0
    case.critical_finding = CriticalFinding(note="urgent", flagged_by="expert@a.local")
    repo.save_case(case)
    assert [c.case_id for c in repo.query_cases(CaseQuery(care_open=True))] == [case.case_id]
    case.clinic_id = "clinic-b"
    repo.save_case(case)
    assert repo.count_cases(CaseQuery(clinic_ids=frozenset({"clinic-a"}))) == 0
    assert repo.count_cases(CaseQuery(clinic_ids=frozenset({"clinic-b"}))) == 1


def test_message_rows_follow_every_save(tmp_path: Path) -> None:
    """Rows are updated in place: a new read, a removed message and a bulk save all land."""
    repo = SqliteCaseRepository(tmp_path / "c.sqlite3")
    case = _synthetic_cases(1)[0].model_copy(update={"messages": []})
    case.messages = [
        CaseMessage(case_id=case.case_id, author_id="vet@a.local", author_role="vet", body="a", read_by=["vet@a.local"]),
        CaseMessage(case_id=case.case_id, author_id="vet@a.local", author_role="vet", body="b", read_by=["vet@a.local"]),
    ]
    repo.save_case(case)

    def rows() -> dict[str, str]:
        with repo._lock:  # noqa: SLF001 — the side table itself is under test
            got = repo._conn.execute(
                "SELECT message_id, read_by FROM case_messages WHERE case_id = ?", (case.case_id,)
            ).fetchall()
        return {r["message_id"]: r["read_by"] for r in got}

    first, second = case.messages
    first.read_by.append("expert@a.local")
    repo.save_case(case)
    assert rows()[first.message_id] == "|vet@a.local|expert@a.local|"
    case.messages = [first]
    repo.save_case(case)
    assert list(rows()) == [first.message_id]
    case.messages = []
    repo.save_cases([case])
    assert rows() == {}


@pytest.mark.parametrize("backend", BACKENDS)
def test_migrations_backfill_existing_rows(tmp_path: Path, backend: str) -> None:
    """Rows written before 0007/0008 (payload only) get their columns on upgrade; nothing is lost."""
    cases = _synthetic_cases(60, seed=11)
    if backend == "postgres":
        import psycopg
        from psycopg.rows import dict_row

        url = _fresh_postgres().url
        run_migrations(url, "0006_rag_pgvector")
        with psycopg.connect(PG_URL, autocommit=True) as conn:
            for c in cases:
                conn.execute(
                    "INSERT INTO cases (case_id, created_at, payload) VALUES (%s, %s, %s::jsonb)",
                    (c.case_id, c.created_at.isoformat(), c.model_dump_json()),
                )
        run_migrations(url, "head")
        with psycopg.connect(PG_URL, row_factory=dict_row) as conn:
            rows = {r["case_id"]: r for r in conn.execute("SELECT * FROM cases").fetchall()}
    else:
        db = tmp_path / "old.sqlite3"
        run_migrations(sqlite_url(db), "0006_rag_pgvector")
        with sqlite3.connect(db) as conn:
            for c in cases:
                conn.execute(
                    "INSERT INTO cases (case_id, created_at, payload) VALUES (?, ?, ?)",
                    (c.case_id, c.created_at.isoformat(), c.model_dump_json()),
                )
        run_migrations(sqlite_url(db), "head")
        with sqlite3.connect(db) as conn:
            conn.row_factory = sqlite3.Row
            rows = {r["case_id"]: dict(r) for r in conn.execute("SELECT * FROM cases")}
    assert len(rows) == len(cases)
    for c in cases:
        row = rows[c.case_id]
        payload = row["payload"] if isinstance(row["payload"], dict) else json.loads(row["payload"])
        assert payload["case_id"] == c.case_id
        expected = case_columns(c)
        # The migration copies timestamps exactly as stored in JSON; compare them as instants.
        for key in ("review_due_at", "updated_at"):
            got, want = row[key], expected[key]
            assert (got is None) == (want is None)
            if got is not None:
                assert datetime.fromisoformat(got.replace("Z", "+00:00")) == datetime.fromisoformat(want)
        for key in set(expected) - {"review_due_at", "updated_at", "summary", "summary_version"}:
            assert row[key] == expected[key], (c.case_id, key)
        # The list projection is not built by the migration (it would need the app) ...
        assert row["summary"] is None and row["summary_version"] is None
    # ... the repository rebuilds it from the payload on first read and writes it back.
    repo: SqlCaseRepository = (
        SqlCaseRepository(Database(PG_URL).connect()) if backend == "postgres" else SqliteCaseRepository(db)  # type: ignore[arg-type]
    )
    by_id = {c.case_id: c for c in cases}
    projections = repo.query_summaries(CaseQuery())
    assert [p["case_id"] for p in projections] == [c.case_id for c in apply_query(CaseQuery(), cases)]
    for proj in projections:
        assert proj == summary_projection(by_id[proj["case_id"]])
    assert repo.count_cases(CaseQuery()) == len(cases)
    # Messages went to the side table: unread counters agree with the reference.
    for who in ("vet@a.local", "expert@b.local"):
        assert repo.count_unread_messages(CaseQuery(), who) == sum(
            unread_in_projection(summary_projection(c), who) for c in cases
        )


def test_sqlite_store_with_auth_keeps_clinics_apart(tmp_path: Path) -> None:
    """Real app, SQLite store, JWT + tenant isolation: each clinic's lists come from SQL scoping."""
    from fastapi.testclient import TestClient

    from app.container import AppContainer
    from app.main import create_app
    from app.settings import Settings
    from tests.test_phase6_e2e_journey import _demo_upload_confirm_analyze, _hdr, _token

    settings = Settings(
        storage_backend="sqlite",
        sqlite_path=tmp_path / "s.sqlite3",
        quarantine_root=tmp_path / "q",
        async_analyze_delay_ms=0,
        rag_backend="embedding",
        auth_enabled=True,
        jwt_secret="case-query-test-secret-123456789",
        auth_api_key="case-query-key",
        tenant_isolation=True,
        malware_scan_required=False,
        audit_log_path=tmp_path / "audit.jsonl",
        analyze_gate_path=tmp_path / "gate.count",
    )
    client = TestClient(create_app(AppContainer(repo=SqliteCaseRepository(tmp_path / "s.sqlite3"), settings=settings)))
    vet_a, vet_b = _hdr(_token(client, "vet@demo.local")), _hdr(_token(client, "vet-b@demo.local"))
    exp_a, exp_b = _hdr(_token(client, "expert@demo.local")), _hdr(_token(client, "expert-b@demo.local"))
    a_ids = {_demo_upload_confirm_analyze(client, headers=vet_a) for _ in range(2)}
    b_ids = {_demo_upload_confirm_analyze(client, headers=vet_b)}

    def ids(path: str, hdr: dict[str, str]) -> set[str]:
        res = client.get(path, headers=hdr)
        assert res.status_code == 200, res.text
        return {row["case_id"] for row in res.json()}

    assert ids("/api/v1/cases", vet_a) == a_ids
    assert ids("/api/v1/cases", vet_b) == b_ids
    assert ids("/api/v1/cases/worklist", exp_a) <= a_ids
    assert ids("/api/v1/cases/worklist", exp_b) <= b_ids
    for cid in b_ids:
        assert client.get(f"/api/v1/cases/{cid}", headers=vet_a).status_code == 404
    assert client.get("/api/v1/notifications", headers=vet_a).status_code == 200
    assert client.get("/api/v1/peer-review/queue", headers=exp_a).json() == []

    # Paged list: X-Total-Count is the unpaged total; pages tile the full list in order.
    full = client.get("/api/v1/cases", headers=vet_a).json()
    page1 = client.get("/api/v1/cases?limit=1", headers=vet_a)
    page2 = client.get("/api/v1/cases?limit=1&offset=1", headers=vet_a)
    assert page1.headers["X-Total-Count"] == str(len(full)) == "2"
    assert [r["case_id"] for r in page1.json() + page2.json()] == [r["case_id"] for r in full]
    assert client.get("/api/v1/cases?limit=0", headers=vet_a).status_code == 422
    assert client.get("/api/v1/cases?sort=payload", headers=vet_a).status_code == 422
    # Another clinic's search never reaches clinic A's rows.
    assert client.get("/api/v1/cases/worklist?q=synthpax", headers=exp_b).headers["X-Total-Count"] == str(
        len(ids("/api/v1/cases/worklist", exp_b))
    )
    # #306: the case list searches every visible case on the server, never another clinic's.
    one = next(iter(a_ids))
    found = client.get(f"/api/v1/cases?q={one.upper()}&limit=50", headers=vet_a)
    assert [r["case_id"] for r in found.json()] == [one] and found.headers["X-Total-Count"] == "1"
    assert client.get(f"/api/v1/cases?q={one}", headers=vet_b).json() == []
    assert client.get("/api/v1/cases?q=" + "x" * 201, headers=vet_a).status_code == 422

    # Clinic insights: computed once per minute per owner.
    owner = _hdr(_token(client, "clinic-owner@demo.local"))
    first = client.get("/api/v1/clinic/insights", headers=owner).json()
    again = client.get("/api/v1/clinic/insights", headers=owner).json()
    assert first["generated_at"] == again["generated_at"]


def test_request_path_sla_sweep_is_throttled(monkeypatch) -> None:
    from app.container import AppContainer

    container = AppContainer(repo=InMemoryCaseRepository())
    svc = container.cases
    runs: list[int] = []
    monkeypatch.setattr(svc, "backfill_and_emit_sla_warnings", lambda: runs.append(1) or 0)
    svc.sla_sweep_interval_s = 60.0
    svc.sweep_sla_if_due()
    svc.sweep_sla_if_due()
    assert len(runs) == 1  # the bell poll and the worklist do not re-scan every request
    svc.sla_sweep_interval_s = 0.0
    svc.sweep_sla_if_due()
    assert len(runs) == 2
