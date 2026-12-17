"""#368: the radiologist worklist pages, filters, sorts and counts on the server.

One clinic holds ``WORKLIST_TEST_CASES`` (default 3 000) synthetic cases on a SQLite store,
spread over statuses, priorities, modalities, regions, species, reviewers and review due
times. Every API answer is compared with the worklist screen's own browser rules
(``ReviewQueue.tsx`` / ``queueFilters.ts`` / ``ExpertWorklistTable.tsx`` before #368)
applied to the full set in Python. A second clinic's cases must never appear.
"""

from __future__ import annotations

import importlib.util
import os
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.container import AppContainer
from app.demo_seed import seed_clinic_world
from app.main import create_app
from app.schemas.clinical import CasePriority
from app.schemas.enums import AnatomicalRegion, CaseLifecycleStatus, Modality, Species
from app.services.case_columns import case_columns
from app.services.sqlite_repository import SqliteCaseRepository
from tests.test_phase6_e2e_journey import _hdr, _mem_settings

N = int(os.environ.get("WORKLIST_TEST_CASES", "3000"))
CLINIC = "clinic-demo-a"
OTHER = "clinic-demo-b"
ME = "expert@demo.local"
STATUSES = [CaseLifecycleStatus.AWAITING_REVIEW, CaseLifecycleStatus.AWAITING_REVIEW, CaseLifecycleStatus.APPROVED]
SPECIES = list(Species)
MODALITIES = [Modality.MR, Modality.CT, Modality.XR]
REGIONS = list(AnatomicalRegion)
PRIORITIES: list[CasePriority] = ["normal", "high", "urgent", "stat"]
REVIEWERS = [None, ME, "Rad-Two@Demo.local"]
RANK = {"stat": 0, "urgent": 1, "high": 2, "normal": 3}
SPECIES_TR = {"canine": "Köpek", "feline": "Kedi", "other": "Diğer"}


def _v(x: object) -> str:
    return str(getattr(x, "value", x))


@pytest.fixture(scope="module")
def world(tmp_path_factory):
    tmp = tmp_path_factory.mktemp("worklist")
    settings = _mem_settings(
        tmp, auth_enabled=True, jwt_secret="worklist-test-secret", auth_api_key="worklist-key", tenant_isolation=True
    )
    repo = SqliteCaseRepository(tmp / "cases.sqlite3")
    container = AppContainer(repo=repo, settings=settings)
    seed_clinic_world(container, staff_password="Worklist-World-2026!")
    template = next(c for c in repo.list_cases() if c.clinic_id == CLINIC)
    other_template = next(c for c in repo.list_cases() if c.clinic_id == OTHER)
    now = datetime.now(timezone.utc)
    base = now - timedelta(days=60)
    batch = []
    for i in range(N):
        case = template.model_copy(deep=True)
        case._row_version = None
        case.case_id = f"case-wl{i:05d}"
        case.created_at = base + timedelta(minutes=17 * i)
        case.updated_at = case.created_at
        case.status = STATUSES[i % len(STATUSES)]
        case.species = SPECIES[(i // 3) % len(SPECIES)]
        case.modality = MODALITIES[(i // 5) % len(MODALITIES)]
        case.anatomical_region = REGIONS[(i // 7) % len(REGIONS)]
        case.priority = PRIORITIES[(i // 11) % len(PRIORITIES)]
        case.assigned_reviewer_id = REVIEWERS[(i // 13) % len(REVIEWERS)]
        # Due from 30 h ago to 59 h ahead. The due time always follows from when the case
        # started waiting and its SLA window (review_sla.apply_review_sla).
        due = now + timedelta(hours=(i * 7) % 90 - 30, minutes=i % 60)
        window = timedelta(hours=24 if case.priority in {"stat", "urgent"} else 48)
        case.awaiting_review_since = due - window
        case.review_due_at = due if _v(case.status) == "awaiting_review" else None
        case.patient_name = f"Wl{i:05d}"
        case.hidden_for = []
        batch.append(case)
    for i in range(0, len(batch), 1000):
        repo.save_cases(batch[i : i + 1000])
    for i in range(20):
        case = other_template.model_copy(deep=True)
        case._row_version = None
        case.case_id = f"case-otherwl{i:03d}"
        case.patient_name = f"OtherWl{i:03d}"
        case.status = CaseLifecycleStatus.AWAITING_REVIEW
        case.priority = "stat"
        case.assigned_reviewer_id = ME
        repo.save_case(case)
    client = TestClient(create_app(container))
    res = client.post("/api/v1/auth/login", json={"email": ME, "password": "demo1234"})
    assert res.status_code == 200, res.text
    hdr = _hdr(res.json()["access_token"])
    # The worklist runs the SLA sweep first (it fills missing due times): read the cases after it.
    assert client.get("/api/v1/cases/worklist", params={"limit": 1}, headers=hdr).status_code == 200
    queue = [c for c in repo.list_cases() if c.clinic_id == CLINIC and _v(c.status) == "awaiting_review"]
    return client, hdr, queue, now


# ---- the worklist screen's browser rules before #368 -------------------------------------


def _matches(c, needle: str) -> bool:
    """queueFilters.matchesSearch: name, case no, id, clinic, breed, species, modality, region."""
    no = c.case_id.replace("case-", "VM-", 1).upper()
    hay = [c.patient_name, no, c.case_id, c.referring_clinic, c.breed, SPECIES_TR[_v(c.species)], _v(c.modality)]
    hay.append(_v(c.anatomical_region))
    return needle in " ".join(h for h in hay if h).lower()


def _urgent(c) -> bool:
    return c.priority in {"stat", "urgent"}


def _sla(c, now) -> bool:
    return c.review_due_at is not None and c.review_due_at <= now + timedelta(hours=12)


def _mine(c) -> bool:
    return (c.assigned_reviewer_id or "") == ME


def _arrived(c) -> float:
    hours = 24 if c.priority in {"stat", "urgent"} else 48
    return (c.review_due_at - timedelta(hours=hours)).timestamp()


def _worklist_order(rows) -> list[str]:
    """sortWorklist('newest'): priority, then latest arrival. Cases without a due time last."""
    with_due = sorted(
        (c for c in rows if c.review_due_at is not None),
        key=lambda c: (RANK[c.priority], -_arrived(c)),
    )
    ranked = sorted(with_due, key=lambda c: RANK[c.priority])
    without = sorted(
        (c for c in rows if c.review_due_at is None), key=lambda c: (c.created_at, c.case_id), reverse=True
    )
    out: list[str] = []
    for rank in range(4):
        out += [c.case_id for c in ranked if RANK[c.priority] == rank]
        out += [c.case_id for c in without if RANK[c.priority] == rank]
    return out


def _due_order(rows) -> list[str]:
    """sortWorklist('urgent'): priority, then least time left; no due time last."""
    return [
        c.case_id
        for c in sorted(
            rows,
            key=lambda c: (
                RANK[c.priority],
                c.review_due_at is None,
                c.review_due_at or c.created_at,
                c.created_at,
                c.case_id,
            ),
        )
    ]


def _page_all(client, hdr, params: dict) -> tuple[list[str], int]:
    ids: list[str] = []
    total = -1
    offset = 0
    while True:
        res = client.get(
            "/api/v1/cases/worklist", params={**params, "limit": 500, "offset": offset}, headers=hdr
        )
        assert res.status_code == 200, res.text
        total = int(res.headers["X-Total-Count"])
        page = [r["case_id"] for r in res.json()]
        ids += page
        offset += len(page)
        if not page or offset >= total:
            return ids, total


TABS = {
    "all": ({}, lambda c, now: True),
    "urgent": ({"priority": ["stat", "urgent"]}, lambda c, now: _urgent(c)),
    "sla": ({"sla": "true"}, _sla),
    "mine": ({"assigned_to": ME}, lambda c, now: _mine(c)),
}


@pytest.mark.parametrize("tab", sorted(TABS))
def test_each_tab_pages_in_the_screen_order(world, tab) -> None:
    client, hdr, queue, now = world
    params, rule = TABS[tab]
    sort = "worklist_due" if tab == "sla" else "worklist"
    want_rows = [c for c in queue if rule(c, now)]
    assert want_rows, f"{tab}: no matching case, the check would prove nothing"
    ids, total = _page_all(client, hdr, {"status": "awaiting_review", "sort": sort, **params})
    want = _due_order(want_rows) if sort == "worklist_due" else _worklist_order(want_rows)
    assert total == len(want)
    assert ids == want


@pytest.mark.parametrize("needle", ["kedi", "vm-wl0001", "thorax", "ct", "wl0042"])
def test_search_matches_what_the_browser_search_matched(world, needle) -> None:
    client, hdr, queue, now = world
    want = {c.case_id for c in queue if _matches(c, needle)}
    assert want, f"{needle}: no matching case, the check would prove nothing"
    ids, total = _page_all(client, hdr, {"status": "awaiting_review", "q": needle})
    assert set(ids) == want
    assert total == len(want)


@pytest.mark.parametrize(("q", "modality"), [("", ""), ("kedi", ""), ("", "MR"), ("köpek", "CT")])
def test_tab_counts_equal_the_tab_rules(world, q, modality) -> None:
    client, hdr, queue, now = world
    res = client.get(
        "/api/v1/cases/worklist/counts",
        params={"status": "awaiting_review", "q": q, "modality": modality},
        headers=hdr,
    )
    assert res.status_code == 200, res.text
    got = res.json()
    narrowed = [c for c in queue if _matches(c, q) and (not modality or _v(c.modality) == modality)]
    assert got["all"] == len(narrowed)
    assert got["urgent"] == sum(1 for c in narrowed if _urgent(c))
    assert got["sla"] == sum(1 for c in narrowed if _sla(c, now))
    assert got["mine"] == sum(1 for c in narrowed if _mine(c))
    # Breakdowns describe the whole queue, whatever the search.
    by_mod: dict[str, int] = {}
    by_region: dict[str, int] = {}
    for c in queue:
        by_mod[_v(c.modality)] = by_mod.get(_v(c.modality), 0) + 1
        by_region[_v(c.anatomical_region)] = by_region.get(_v(c.anatomical_region), 0) + 1
    assert got["by_modality"] == by_mod
    assert got["by_region"] == by_region


def test_other_clinic_never_counted_or_listed(world) -> None:
    client, hdr, queue, now = world
    ids, _ = _page_all(client, hdr, {"status": "awaiting_review", "q": "otherwl"})
    assert ids == []
    res = client.get("/api/v1/cases/worklist/counts", params={"status": "awaiting_review"}, headers=hdr)
    assert res.json()["all"] == len(queue)


def test_migration_0014_search_text_matches_the_app_rule(world) -> None:
    path = Path(__file__).resolve().parents[1] / "migrations" / "versions" / "0014_case_region_search.py"
    spec = importlib.util.spec_from_file_location("m0014", path)
    assert spec is not None and spec.loader is not None
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    _, _, queue, _ = world
    for case in queue[:300]:
        doc = case.model_dump(mode="json")
        assert mod.search_text_0014(doc) == case_columns(case)["search_text"], case.case_id
