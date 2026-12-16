"""#343: the case list filters, counts and CSV run on the server, over every case.

One clinic holds ``CASE_LIST_TEST_CASES`` (default 10 000) synthetic cases on a SQLite store,
spread over every status, species, modality, priority, reviewer and sender, with review due
times in the past and the future. Each API answer is compared with the list screen's own
rules applied to the full set in Python. A second clinic's cases must never appear.
"""

from __future__ import annotations

import csv
import io
import os
from datetime import datetime, timedelta, timezone

import pytest
from fastapi.testclient import TestClient

from app.container import AppContainer
from app.demo_seed import seed_clinic_world
from app.main import create_app
from app.schemas.clinical import CasePriority
from app.schemas.enums import CaseLifecycleStatus, Modality, Species
from app.services.sqlite_repository import SqliteCaseRepository
from tests.test_phase6_e2e_journey import _hdr, _mem_settings

N = int(os.environ.get("CASE_LIST_TEST_CASES", "10000"))
CLINIC = "clinic-demo-a"
OTHER = "clinic-demo-b"
STATUSES = list(CaseLifecycleStatus)
SPECIES = list(Species)
MODALITIES = [Modality.MR, Modality.CT, Modality.XR]
PRIORITIES: list[CasePriority] = ["normal", "high", "urgent", "stat"]
REVIEWERS = [None, "expert@demo.local", "Rad-Two@Demo.local"]
SENDERS = ["vet@demo.local", "vet-two@demo.local"]
FINISHED = {"approved", "rejected", "cancelled"}
EVIL = "=HYPERLINK(\"http://x\")"


def _v(x: object) -> str:
    return str(getattr(x, "value", x))


@pytest.fixture(scope="module")
def big(tmp_path_factory):
    tmp = tmp_path_factory.mktemp("caselist")
    settings = _mem_settings(
        tmp, auth_enabled=True, jwt_secret="caselist-test-secret", auth_api_key="caselist-key", tenant_isolation=True
    )
    repo = SqliteCaseRepository(tmp / "cases.sqlite3")
    container = AppContainer(repo=repo, settings=settings)
    seed_clinic_world(container, staff_password="Case-List-World-2026!")
    template = next(c for c in repo.list_cases() if c.clinic_id == CLINIC)
    other_template = next(c for c in repo.list_cases() if c.clinic_id == OTHER)
    now = datetime.now(timezone.utc)
    base = now - timedelta(days=400)
    batch = []
    for i in range(N):
        case = template.model_copy(deep=True)
        case._row_version = None  # a new row
        case.case_id = f"case-big{i:05d}"
        case.created_at = base + timedelta(minutes=50 * i)
        case.updated_at = case.created_at
        case.status = STATUSES[i % len(STATUSES)]
        case.species = SPECIES[(i // 3) % len(SPECIES)]
        case.modality = MODALITIES[(i // 7) % len(MODALITIES)]
        case.priority = PRIORITIES[(i // 11) % len(PRIORITIES)]
        case.assigned_reviewer_id = REVIEWERS[(i // 13) % len(REVIEWERS)]
        case.owner_subject = SENDERS[(i // 17) % len(SENDERS)]
        case.review_due_at = None if i % 5 == 0 else now + timedelta(hours=(i % 9) - 4)
        case.patient_name = EVIL if i == 7 else f"Big{i:05d}"
        case.hidden_for = []
        batch.append(case)
    for i in range(0, len(batch), 1000):
        repo.save_cases(batch[i : i + 1000])
    for i in range(30):
        case = other_template.model_copy(deep=True)
        case._row_version = None
        case.case_id = f"case-other{i:03d}"
        case.patient_name = f"OtherClinic{i:03d}"
        case.status = STATUSES[i % len(STATUSES)]
        repo.save_case(case)
    rows = [c for c in repo.list_cases() if c.clinic_id == CLINIC]
    client = TestClient(create_app(container))
    res = client.post("/api/v1/auth/login", json={"email": "vet@demo.local", "password": "demo1234"})
    assert res.status_code == 200, res.text
    return client, _hdr(res.json()["access_token"]), rows, now


def _overdue(c, now) -> bool:
    return _v(c.status) not in FINISHED and c.review_due_at is not None and c.review_due_at <= now


def _ids(rows) -> list[str]:
    ordered = sorted(rows, key=lambda c: (c.created_at, c.case_id), reverse=True)
    return [c.case_id for c in ordered]


# (query params, the list screen's rule)
CASES = {
    "all": ({"exclude_status": "cancelled"}, lambda c, now: _v(c.status) != "cancelled"),
    "cancelled": ({"status": "cancelled"}, lambda c, now: _v(c.status) == "cancelled"),
    "awaiting": (
        {"exclude_status": ["approved", "rejected", "cancelled"]},
        lambda c, now: _v(c.status) not in FINISHED,
    ),
    "overdue": ({"overdue": "true"}, _overdue),
    "failed": ({"status": ["failed", "rejected"]}, lambda c, now: _v(c.status) in {"failed", "rejected"}),
    "draft": (
        {"status": ["created", "awaiting_classification_confirmation"]},
        lambda c, now: _v(c.status) in {"created", "awaiting_classification_confirmation"},
    ),
    "cat_ct": (
        {"species": "feline", "modality": "CT", "exclude_status": "cancelled"},
        lambda c, now: _v(c.species) == "feline" and _v(c.modality) == "CT" and _v(c.status) != "cancelled",
    ),
    "urgent_open": (
        {"priority": ["stat", "urgent"], "exclude_status": ["approved", "rejected", "cancelled"]},
        lambda c, now: c.priority in {"stat", "urgent"} and _v(c.status) not in FINISHED,
    ),
    "expert_case_insensitive": (
        {"assigned_to": "rad-two@demo.local", "exclude_status": "cancelled"},
        lambda c, now: (c.assigned_reviewer_id or "").lower() == "rad-two@demo.local" and _v(c.status) != "cancelled",
    ),
    "unassigned": ({"assigned_to": "unassigned"}, lambda c, now: c.assigned_reviewer_id is None),
    "sender": (
        {"submitted_by": "vet-two@demo.local", "status": "approved"},
        lambda c, now: c.owner_subject == "vet-two@demo.local" and _v(c.status) == "approved",
    ),
    "search": ({"q": "big0012"}, lambda c, now: "big0012" in c.patient_name.lower() or "big0012" in c.case_id),
}


@pytest.mark.parametrize("name", sorted(CASES))
def test_filtered_page_and_total_match_the_list_rules(big, name) -> None:
    client, hdr, rows, now = big
    params, rule = CASES[name]
    want = _ids([c for c in rows if rule(c, now)])
    assert want, f"{name}: no matching case, the check would prove nothing"
    res = client.get("/api/v1/cases", params={**params, "limit": 250}, headers=hdr)
    assert res.status_code == 200, res.text
    assert int(res.headers["X-Total-Count"]) == len(want)
    assert [r["case_id"] for r in res.json()] == want[:250]
    last = client.get("/api/v1/cases", params={**params, "limit": 250, "offset": 250 * ((len(want) - 1) // 250)}, headers=hdr)
    assert [r["case_id"] for r in last.json()] == want[250 * ((len(want) - 1) // 250) :]


def test_first_page_is_one_page_of_every_case(big) -> None:
    client, hdr, rows, _ = big
    res = client.get("/api/v1/cases", params={"limit": 250, "exclude_status": "cancelled"}, headers=hdr)
    assert len(res.json()) == 250
    total = int(res.headers["X-Total-Count"])
    assert total == sum(_v(c.status) != "cancelled" for c in rows)
    if N >= 10000:
        assert total > 5000  # past the old 5 000 cap
    assert not any(r["clinic_id"] == OTHER for r in res.json())


def test_counts_match_the_cards(big) -> None:
    client, hdr, rows, now = big
    res = client.get("/api/v1/cases/counts", headers=hdr)
    assert res.status_code == 200, res.text
    got = res.json()
    st = [_v(c.status) for c in rows]
    assert got["all"] == sum(s != "cancelled" for s in st)
    assert got["cancelled"] == st.count("cancelled")
    assert got["in_progress"] == sum(s not in FINISHED for s in st)
    assert got["overdue"] == sum(_overdue(c, now) for c in rows)
    assert got["approved"] == st.count("approved")
    assert got["failed"] == st.count("failed") + st.count("rejected")
    experts = {e["id"]: e["count"] for e in got["experts"]}
    for rid in ("expert@demo.local", "rad-two@demo.local"):
        assert experts[rid] == sum((c.assigned_reviewer_id or "").lower() == rid for c in rows)


def test_csv_holds_every_matching_case_and_is_formula_safe(big) -> None:
    client, hdr, rows, _ = big
    res = client.get("/api/v1/cases/export.csv", params={"exclude_status": "cancelled", "lang": "en"}, headers=hdr)
    assert res.status_code == 200, res.text
    assert res.headers["content-type"].startswith("text/csv")
    text = res.content.decode("utf-8")
    assert text.startswith("﻿")
    table = list(csv.reader(io.StringIO(text.lstrip("﻿")), delimiter=";"))
    assert table[0][:3] == ["Case no", "Patient", "Species"]
    want = [c for c in rows if _v(c.status) != "cancelled"]
    assert len(table) - 1 == len(want)
    patients = {r[1] for r in table[1:]}
    assert "'" + EVIL in patients and EVIL not in patients
    assert not any(p.startswith("OtherClinic") for p in patients)
    tr = client.get("/api/v1/cases/export.csv", params={"status": "approved"}, headers=hdr)
    head, first = tr.content.decode("utf-8").lstrip("﻿").split("\r\n")[:2]
    assert head.startswith("Vaka no;Hasta;Tür") and ";Onaylandı;" in first


def test_invalid_filter_value_is_rejected(big) -> None:
    client, hdr, _, _ = big
    assert client.get("/api/v1/cases", params={"status": "nope"}, headers=hdr).status_code == 422
