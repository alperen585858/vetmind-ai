"""#349: three clinics, and no path of the API shows one clinic's case data to another.

The world: clinics A, B and C, each with a vet, a case that went through the real flow
(DICOM upload, confirm, analysis) and a patient record. Every name, case id, ingest id and
patient id of a clinic is a marker that must never appear in another clinic's responses.

Two checklists keep it complete:
- every GET path with an id in it (``{case_id}``, ``{ingest_id}`` ...) is called with the
  other clinics' ids automatically; a new kind of id fails until it is resolved here;
- every GET path without an id is either read and searched for the other clinics'
  markers, or listed as not case data with a reason; a new path fails until it is placed.
"""

from __future__ import annotations

import asyncio
import json
import re
from dataclasses import dataclass, field

import pytest
from fastapi.testclient import TestClient

from app.container import AppContainer
from app.demo_seed import CLINIC_WORLD, seed_clinic_world
from app.main import create_app
from app.services.live_events import LiveEventBroker, event_stream
from app.services.repository import InMemoryCaseRepository
from tests.test_phase6_e2e_journey import _hdr, _mem_settings

STRONG = "World-Clinic-C-2026!"


@dataclass
class Clinic:
    key: str
    clinic_id: str
    vet: str
    radiologist: str
    patient: str
    token: str = ""
    rad_token: str = ""
    owner_token: str = ""  # clinic owner; the built-in demo set has one only in clinic A
    case_id: str = ""
    ingest_id: str = ""
    patient_id: str = ""
    job_id: str = ""
    case_ids: list[str] = field(default_factory=list)
    markers: list[str] = field(default_factory=list)


@dataclass
class World:
    container: AppContainer
    published: list[tuple[set[str], dict]] = field(default_factory=list)


@pytest.fixture(scope="module")
def seeded(tmp_path_factory) -> tuple[TestClient, dict[str, Clinic], World]:
    tmp = tmp_path_factory.mktemp("isolation")
    settings = _mem_settings(
        tmp,
        auth_enabled=True,
        jwt_secret="isolation-test-secret",
        auth_api_key="isolation-key",
        tenant_isolation=True,
        audit_log_path=tmp / "audit.jsonl",
    )
    container = AppContainer(repo=InMemoryCaseRepository(), settings=settings)
    world = World(container)
    publish = container.live_events.publish

    def recording(subjects, event):  # every live (SSE) event the seed causes
        world.published.append((set(subjects), dict(event)))
        return publish(subjects, event)

    container.live_events.publish = recording  # type: ignore[method-assign]
    result = seed_clinic_world(container, staff_password=STRONG)
    client = TestClient(create_app(container))
    clinics: dict[str, Clinic] = {}
    for key, wc in zip("abc", CLINIC_WORLD):
        done = result[wc.clinic_id]
        clinic = Clinic(key, wc.clinic_id, wc.vet, wc.radiologist, wc.patients[0])
        clinic.case_ids = done.case_ids
        clinic.case_id = done.case_ids[-1]
        clinic.ingest_id = done.ingest_ids[-1]
        clinic.patient_id = done.patient_ids[0]
        clinic.markers = done.markers
        password = STRONG if wc.creates_staff else "demo1234"
        for email, attr in ((wc.vet, "token"), (wc.radiologist, "rad_token")):
            res = client.post("/api/v1/auth/login", json={"email": email, "password": password})
            assert res.status_code == 200, res.text
            setattr(clinic, attr, res.json()["access_token"])
        if wc.clinic_id == "clinic-demo-a":
            res = client.post("/api/v1/auth/login", json={"email": "clinic-owner@demo.local", "password": "demo1234"})
            assert res.status_code == 200, res.text
            clinic.owner_token = res.json()["access_token"]
        case = client.get(f"/api/v1/cases/{clinic.case_id}", headers=_hdr(clinic.token))
        clinic.job_id = case.json().get("latest_job_id") or ""
        assert clinic.job_id, case.text
        clinics[key] = clinic
    return client, clinics, world


@pytest.fixture(scope="module")
def world(seeded) -> tuple[TestClient, dict[str, Clinic]]:
    client, clinics, _ = seeded
    return client, clinics


def _openapi_gets(client: TestClient) -> list[str]:
    return [path for path, ops in client.app.openapi()["paths"].items() if "get" in ops]


# --- paths with an id -------------------------------------------------------------------


# How to fill each kind of path parameter with another clinic's object. A new kind fails
# test_every_path_parameter_is_known until it is added here.
def _fill(path: str, other: Clinic) -> str:
    values = {
        "case_id": other.case_id,
        "ingest_id": other.ingest_id,
        "patient_id": other.patient_id,
        # Ids under a case: any value, the case itself must already be refused.
        "version": "1",
        "index": "0",
        "evidence_id": "ev-1",
        "kind": "dicom",
        "thread_id": f"case:{other.case_id}",
        "job_id": other.job_id,
        "email": other.vet,
    }
    return re.sub(r"\{(\w+)(?::[^}]*)?\}", lambda m: values[m.group(1)], path)


# Paths whose id is not owned by a clinic: who may call them is tested elsewhere.
ID_PATHS_NOT_CLINIC_DATA = {
    "/api/v1/auth/users/{email}/sessions": "admin only; user sessions, no case data",
}


def test_every_path_parameter_is_known(world) -> None:
    client, clinics = world
    known = {
        "case_id",
        "ingest_id",
        "patient_id",
        "version",
        "index",
        "evidence_id",
        "kind",
        "thread_id",
        "job_id",
        "email",
    }
    found = {name for path in _openapi_gets(client) for name in re.findall(r"\{(\w+)", path)}
    assert found <= known, f"new path parameter(s) {found - known}: say how another clinic's id is filled in"


@pytest.mark.parametrize("viewer,owner", [(v, o) for v in "abc" for o in "abc" if v != o])
def test_no_id_path_opens_another_clinics_object(world, viewer: str, owner: str) -> None:
    client, clinics = world
    me, other = clinics[viewer], clinics[owner]
    leaks = []
    for path in _openapi_gets(client):
        if "{" not in path or path in ID_PATHS_NOT_CLINIC_DATA:
            continue
        url = _fill(path, other)
        res = client.get(url, headers=_hdr(me.token))
        # The refusal may repeat the id that was asked for; the patient's name never.
        if res.status_code < 400 or other.patient in res.text:
            leaks.append(f"{url} -> {res.status_code}")
    assert not leaks, "another clinic's object was served:\n" + "\n".join(leaks)


# --- paths without an id ----------------------------------------------------------------

# Read as every clinic's vet and searched for the other clinics' markers.
CASE_DATA = {
    "/api/v1/cases",
    "/api/v1/cases/dashboard",
    "/api/v1/cases/worklist",
    "/api/v1/cases/worklist/counts",
    "/api/v1/cases/trend",
    "/api/v1/cases/team",
    "/api/v1/cases/overview",
    "/api/v1/cases/counts",
    "/api/v1/cases/export.csv",
    "/api/v1/care/overview",
    "/api/v1/questions",
    "/api/v1/questions/count",
    "/api/v1/cases/usual-report-time",
    "/api/v1/clinic/insights",
    "/api/v1/clinic/monthly-report",
    "/api/v1/clinic/billing/statement",
    "/api/v1/clinic/stats",
    "/api/v1/notifications",
    "/api/v1/messages/threads",
    "/api/v1/messages/recipients",
    "/api/v1/patients",
    "/api/v1/pacs/inbox",
    "/api/v1/peer-review/queue",
    "/api/v1/peer-review/results",
    "/api/v1/feedback",
    "/api/v1/feedback/export",
    "/api/v1/llm/feedback",
    "/api/v1/llm/feedback/export",
    "/api/v1/llm/warning-feedback",
    "/api/v1/models/review-summary",
    "/api/v1/lessons",
    "/api/v1/rag/documents",
    "/api/v1/rag/search",
    "/api/v1/admin/audit",
    "/api/v1/admin/clinics/activity",
    "/api/v1/admin/clinics",
    "/api/v1/admin/billing/statement",
    "/api/v1/admin/audit/export.csv",
    "/api/v1/admin/audit/summary",
    "/api/v1/admin/radiologist-payouts",
    "/api/v1/admin/radiologist-assignment",
    "/api/v1/admin/users",
    "/api/v1/admin/retention/plan",
    "/api/v1/patients/backfill",
}

NOT_CASE_DATA = {
    "/api/v1/health": "liveness",
    "/api/v1/auth/me": "the caller's own account",
    "/api/v1/auth/status": "auth mode",
    "/api/v1/ai-modules": "which studies the AI supports, no case data",
    "/api/v1/auth/mfa/status": "the caller's own 2FA state",
    "/api/v1/settings/me": "the caller's own settings",
    "/api/v1/me/leave": "the caller's own leave date",
    "/api/v1/admin/architecture": "static architecture description",
    "/api/v1/admin/llm-usage": "token counts per model, no case ids",
    "/api/v1/admin/billing/prices": "the admin's price list, no case data",
    "/api/v1/admin/mfa-policy": "policy flags",
    "/api/v1/admin/radiologist-payouts/settings": "rates",
    "/api/v1/analysis/quota": "the caller's own quota",
    "/api/v1/dicom/eval/latest": "offline evaluation file, synthetic/reference data",
    "/api/v1/llm/eval/latest": "offline evaluation file",
    "/api/v1/llm/eval/reference/latest": "offline evaluation file",
    "/api/v1/llm/status": "model configuration",
    "/api/v1/llm/warning-checks": "list of check kinds",
    "/api/v1/labels/catalog": "label vocabulary",
    "/api/v1/models/readiness": "model availability",
    "/api/v1/models/regression/latest": "offline comparison file, admin only: counts and finding codes",
    "/api/v1/models/phantom-benchmark/latest": "drawn-phantom comparison file, admin only: no case data",
    "/api/v1/models/reading-rules/latest": "scorecard of the reading rules on synthetic sentences, admin only: no case data",
    "/api/v1/pacs/connection": "the clinic's own key status",
    "/api/v1/pacs/status": "the clinic's own connection status",
    "/api/v1/peer-review/policy": "sampling settings",
    "/api/v1/live/stream": "SSE needs a one-time ticket; per-subject events are tested in test_live_messaging",
}


def test_every_path_without_an_id_is_placed(world) -> None:
    client, _ = world
    unplaced = {p for p in _openapi_gets(client) if "{" not in p} - CASE_DATA - set(NOT_CASE_DATA)
    assert not unplaced, (
        f"new GET path(s) {sorted(unplaced)}: add to CASE_DATA (checked) or NOT_CASE_DATA (with a reason)"
    )
    gone = (CASE_DATA | set(NOT_CASE_DATA)) - set(_openapi_gets(client))
    assert not gone, f"listed but no longer served: {sorted(gone)}"


VIEWERS = [(k, role) for k in "abc" for role in ("vet", "radiologist")] + [("a", "clinic_owner")]


def _token_of(clinic: Clinic, role: str) -> str:
    return {"vet": clinic.token, "radiologist": clinic.rad_token, "clinic_owner": clinic.owner_token}[role]


@pytest.mark.parametrize("viewer,role", VIEWERS)
def test_no_list_shows_another_clinics_case(world, viewer: str, role: str) -> None:
    client, clinics = world
    me = clinics[viewer]
    token = _token_of(me, role)
    foreign = [m for k, c in clinics.items() if k != viewer for m in c.markers]
    params = {"/api/v1/rag/search": {"q": "Iso"}}
    leaks = []
    for path in sorted(CASE_DATA):
        res = client.get(path, params=params.get(path, {}), headers=_hdr(token))
        assert res.status_code < 500, f"{path} -> {res.status_code}"
        seen = [m for m in foreign if m in res.text]
        if seen:
            leaks.append(f"{path} ({res.status_code}): {seen}")
    assert not leaks, "another clinic's data in a list:\n" + "\n".join(leaks)


def test_each_clinic_still_sees_its_own_case(world) -> None:
    """The checks above would pass on an API that shows nothing: each vet sees their own."""
    client, clinics = world
    for clinic in clinics.values():
        own = client.get("/api/v1/cases", headers=_hdr(clinic.token))
        assert own.status_code == 200
        assert all(case_id in own.text for case_id in clinic.case_ids)
        assert client.get(f"/api/v1/cases/{clinic.case_id}", headers=_hdr(clinic.token)).status_code == 200
        assert clinic.patient in client.get("/api/v1/patients", headers=_hdr(clinic.token)).text


def test_world_is_the_shared_seed(world) -> None:
    """Three clinics, two patients each, a long-term (approved) and a recent study per patient."""
    client, clinics = world
    assert [c.clinic_id for c in clinics.values()] == [wc.clinic_id for wc in CLINIC_WORLD]
    for clinic in clinics.values():
        assert len(clinic.case_ids) == 4
        statuses = [
            client.get(f"/api/v1/cases/{cid}", headers=_hdr(clinic.token)).json()["status"] for cid in clinic.case_ids
        ]
        assert statuses.count("approved") == 2, statuses


def test_counts_are_own_clinic_only(world) -> None:
    """Counts hold no names or ids to search for: compare them with the clinic's own four cases
    (two approved long-term studies, two recent ones under review)."""
    client, clinics = world
    for clinic in clinics.values():
        for role in ("vet", "radiologist"):
            dash = client.get("/api/v1/cases/dashboard", headers=_hdr(_token_of(clinic, role))).json()
            assert (dash["active_cases"], dash["awaiting_review"], dash["completed_reports"]) == (2, 2, 2), (
                clinic.clinic_id,
                role,
                dash,
            )
        assert len(client.get("/api/v1/cases", headers=_hdr(clinic.token)).json()) == 4
        counts = client.get("/api/v1/cases/counts", headers=_hdr(clinic.token)).json()
        assert (counts["all"], counts["in_progress"], counts["approved"]) == (4, 2, 2), counts
        csv_lines = client.get("/api/v1/cases/export.csv", headers=_hdr(clinic.token)).text.strip().split("\r\n")
        assert len(csv_lines) == 5  # header + the clinic's own four cases
        assert len(client.get("/api/v1/cases/worklist", headers=_hdr(clinic.rad_token)).json()) == 4
        wl = client.get("/api/v1/cases/worklist/counts", headers=_hdr(clinic.rad_token)).json()
        assert wl["all"] == 4 and sum(wl["by_modality"].values()) == 4, wl
        # Last 7 days: only the two recent studies, both with the radiologist.
        trend = client.get("/api/v1/cases/trend", headers=_hdr(clinic.token)).json()
        assert sum(d["created"] for d in trend) == 2 and sum(d["in_review"] for d in trend) == 2, trend
        team = client.get("/api/v1/cases/team", headers=_hdr(clinic.token)).json()
        assert sum(r["total"] for r in team["senders"]) == 4, team
        assert sum(r["total"] for r in team["reviewers"]) + team["unassigned_open"] <= 4, team
        listed = (
            [c["case_id"] for r in team["reviewers"] for c in r["open_cases"]]
            + [c["case_id"] for c in team["unassigned_cases"]]
            + [c["case_id"] for r in team["senders"] for c in r["recent"]]
        )
        assert listed and set(listed) <= set(clinic.case_ids), team
        overview = client.get(
            "/api/v1/cases/overview", params={"todo_limit": 20, "recent_limit": 20}, headers=_hdr(clinic.token)
        ).json()
        assert sum(overview["pipeline"].values()) <= 4, overview
        assert sum(overview["species"].values()) == 4, overview
        shown = [c["case_id"] for c in overview["recent"]] + [t["case"]["case_id"] for t in overview["todos"]]
        assert shown and set(shown) <= set(clinic.case_ids), overview
    stats = client.get("/api/v1/clinic/stats", headers=_hdr(clinics["a"].owner_token)).json()
    assert (stats["case_count"], stats["approved"], stats["awaiting_review"]) == (4, 2, 2), stats


# --- notifications and live events ------------------------------------------------------


def test_notifications_hold_only_own_clinic_cases(world) -> None:
    """Approvals, assignments and messages notified each clinic's staff; never another clinic's."""
    client, clinics = world
    for clinic in clinics.values():
        foreign = [m for c in clinics.values() if c is not clinic for m in c.markers]
        for token in (clinic.token, clinic.rad_token):
            res = client.get("/api/v1/notifications", headers=_hdr(token))
            assert res.status_code == 200, res.text
            items = res.json()["items"]
            assert items, f"{clinic.clinic_id}: no notifications, the check would prove nothing"
            assert all(n.get("case_id") in clinic.case_ids for n in items if n.get("case_id"))
            assert not [m for m in foreign if m in res.text]


def test_live_events_reach_only_own_clinic_staff(seeded) -> None:
    """Every SSE event of the seed went only to staff of the clinic it is about."""
    _, clinics, world = seeded
    clinic_of = {email: c.clinic_id for c in clinics.values() for email in (c.vet, c.radiologist)}
    case_clinic = {cid: c.clinic_id for c in clinics.values() for cid in c.case_ids}
    threads = {t.thread_id: t for t in world.container.messaging_store.list_threads()}
    store = world.container.notification_store
    stored = [n for email in clinic_of for n in store.list_for(email)]
    notified = {(n.recipient_subject, n.kind) for n in stored}
    kinds = {"notification": 0, "thread": 0}
    for subjects, event in world.published:
        if event.get("type") == "notification":
            kinds["notification"] += 1
            assert {(s, event["kind"]) for s in subjects} <= notified, (subjects, event)
        elif "thread_id" in event:
            kinds["thread"] += 1
            thread = threads.get(event["thread_id"])
            assert thread is not None and thread.related_case_id in case_clinic, event
            want = case_clinic[thread.related_case_id]
            assert {clinic_of.get(s) for s in subjects} <= {want}, (subjects, want)
    assert kinds["notification"], "the seed sent no live notification, the check would prove nothing"
    for n in stored:
        if n.case_id:
            assert clinic_of.get(n.recipient_subject) == case_clinic[n.case_id], n


def test_each_stream_carries_only_own_clinic_events(seeded) -> None:
    """Open the live stream the way /live/stream does (ticket -> subject -> event_stream) for
    every staff member, replay every event the seed published, and read what each stream got."""
    client, clinics, world = seeded
    container = world.container
    clinic_of: dict[str, str] = {}
    for clinic in clinics.values():
        for email, token in ((clinic.vet, clinic.token), (clinic.radiologist, clinic.rad_token)):
            res = client.post("/api/v1/messages/stream-ticket", headers=_hdr(token))
            assert res.status_code == 200, res.text
            identity = container.stream_tickets.consume(res.json()["ticket"])
            assert identity is not None and identity.subject == email
            clinic_of[identity.subject] = clinic.clinic_id
    case_clinic = {cid: c.clinic_id for c in clinics.values() for cid in c.case_ids}
    threads = {t.thread_id: t for t in container.messaging_store.list_threads()}
    published = list(world.published)

    async def never() -> bool:
        return False

    async def run() -> dict[str, list[dict]]:
        broker = container.live_events
        streams = {}
        for email in clinic_of:
            gen = event_stream(broker, email, is_disconnected=never, heartbeat_s=0.05)
            await gen.__anext__()  # retry
            await gen.__anext__()  # ready
            streams[email] = gen
        for subjects, event in published:
            LiveEventBroker.publish(broker, subjects, event)  # the unwrapped publish
        got: dict[str, list[dict]] = {}
        for email, gen in streams.items():
            got[email] = []
            while not (frame := await gen.__anext__()).startswith(": ping"):
                got[email].append(json.loads(frame.split("data: ", 1)[1]))
            await gen.aclose()
        return got

    got = asyncio.run(run())
    for email, events in got.items():
        assert events, f"{email}: the stream got nothing, the check would prove nothing"
        assert len(events) == sum(email in subjects for subjects, _ in published)
        for event in events:
            if "thread_id" in event:
                thread = threads[event["thread_id"]]
                assert case_clinic.get(thread.related_case_id or "") == clinic_of[email], (email, event)
            else:
                assert event.get("type") == "notification", event
                mine = container.notification_store.list_for(email)
                assert any(n.kind == event["kind"] for n in mine), (email, event)
                assert all(case_clinic.get(n.case_id, clinic_of[email]) == clinic_of[email] for n in mine)


def test_a_radiologist_of_another_clinic_cannot_touch_kept_marks(seeded) -> None:
    """#411: the capability alone is not enough; every marks endpoint checks the clinic."""
    client, clinics, world = seeded
    owner, stranger = clinics["b"], clinics["c"]
    case = world.container.repo.get_case(owner.case_id)
    sop = case.dicom_study.series[0].instances[0].sop_instance_uid
    url = f"/api/v1/cases/{owner.case_id}/marks"
    key = {"kind": "key", "sop_instance_uid": sop}
    other = _hdr(stranger.rad_token)
    assert client.get(url, headers=other).status_code in (403, 404)
    assert client.post(url, json=key, headers=other).status_code in (403, 404)
    before = client.get(url, headers=_hdr(owner.rad_token))
    assert before.status_code == 200, before.text
    added = client.post(url, json=key, headers=_hdr(owner.rad_token))
    assert added.status_code == 200, added.text
    mine = [m for m in added.json() if m not in before.json()]
    assert len(mine) == 1
    assert client.delete(f"{url}/{mine[0]['mark_id']}", headers=other).status_code in (403, 404)
    assert client.delete(f"{url}/{mine[0]['mark_id']}", headers=_hdr(owner.rad_token)).json() == before.json()
