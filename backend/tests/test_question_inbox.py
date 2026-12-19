"""The questions page: every question that concerns one person, over all their cases."""

import sqlite3
from pathlib import Path

import pytest
from alembic import command
from alembic.config import Config

from app.schemas.enums import CaseLifecycleStatus
from app.schemas.workflow import InfoRequest
from app.services.case_columns import CaseQuery
from app.services.sqlite_repository import SqliteCaseRepository
from app.storage.sql import MIGRATIONS_DIR, run_migrations, sqlite_url
from tests.test_phase6_e2e_journey import _auth_client, _demo_upload_confirm_analyze, _hdr, _token

VET, EXPERT = "vet@demo.local", "expert@demo.local"


@pytest.fixture
def c(tmp_path: Path):
    return _auth_client(tmp_path)


def _ask(c, cid: str, token: str, body: str, to: str) -> str:
    res = c.post(f"/api/v1/cases/{cid}/info-requests", json={"body": body, "to_role": to}, headers=_hdr(token))
    assert res.status_code == 201, res.text
    return res.json()["info_requests"][-1]["request_id"]


def _items(c, token: str) -> list[dict]:
    res = c.get("/api/v1/questions", headers=_hdr(token))
    assert res.status_code == 200, res.text
    return res.json()["items"]


def _count(c, token: str) -> dict:
    return c.get("/api/v1/questions/count", headers=_hdr(token)).json()


def _assign(c, cid: str, reviewer: str | None) -> None:
    repo = c.app.state.container.repo
    case = repo.get_case(cid)
    case.assigned_reviewer_id = reviewer
    repo.save_case(case)


def test_question_goes_to_the_radiologist_and_the_answer_comes_back(c) -> None:
    vet, exp = _token(c, VET), _token(c, EXPERT)
    cid = _demo_upload_confirm_analyze(c, headers=_hdr(vet))
    assert _items(c, vet) == [] and _count(c, vet) == {"for_me": 0, "new_answers": 0}
    rid = _ask(c, cid, vet, "Kesit kalınlığı yeterli mi?", "expert")

    mine, theirs = _items(c, vet)[0], _items(c, exp)[0]
    assert (mine["state"], mine["mine"]) == ("waiting", True)
    assert (theirs["state"], theirs["mine"]) == ("for_me", False)
    assert theirs["from_name"] == "Dr. Elif Kaya" and theirs["patient_name"] == "SynthPax"
    assert _count(c, exp) == {"for_me": 1, "new_answers": 0}
    assert _count(c, vet) == {"for_me": 0, "new_answers": 0}

    res = c.post(f"/api/v1/cases/{cid}/info-requests/{rid}/reply", json={"reply": "Yeterli."}, headers=_hdr(exp))
    assert res.status_code == 200, res.text
    answered = _items(c, vet)[0]
    assert (answered["state"], answered["reply"]) == ("answered", "Yeterli.")
    assert _count(c, exp) == {"for_me": 0, "new_answers": 0}
    assert _count(c, vet) == {"for_me": 0, "new_answers": 1}

    # Seen on the page: the notice is read, so the answer is not new any more.
    notice = answered["new_answer_notice"]
    assert c.post(f"/api/v1/notifications/{notice}/read", headers=_hdr(vet)).status_code == 200
    assert _count(c, vet)["new_answers"] == 0
    assert _items(c, vet)[0]["new_answer_notice"] is None


def test_the_radiologist_asks_the_vet_who_sent_the_case(c) -> None:
    vet, exp = _token(c, VET), _token(c, EXPERT)
    cid = _demo_upload_confirm_analyze(c, headers=_hdr(vet))
    _ask(c, cid, exp, "Travma öyküsü var mı?", "vet")
    assert _items(c, vet)[0]["state"] == "for_me" and _count(c, vet)["for_me"] == 1
    assert _items(c, exp)[0]["state"] == "waiting"


def test_another_clinic_sees_nothing(c) -> None:
    vet = _token(c, VET)
    cid = _demo_upload_confirm_analyze(c, headers=_hdr(vet))
    _assign(c, cid, None)  # nobody yet: goes to the radiologists of this clinic, and only them
    _ask(c, cid, vet, "Yalnızca bizim klinik", "expert")
    assert _count(c, _token(c, EXPERT))["for_me"] == 1
    for other in ("vet-b@demo.local", "expert-b@demo.local"):
        token = _token(c, other)
        assert _items(c, token) == [] and _count(c, token) == {"for_me": 0, "new_answers": 0}


def test_a_question_to_one_radiologist_is_not_shown_to_a_colleague(c) -> None:
    vet, exp = _token(c, VET), _token(c, EXPERT)
    cid = _demo_upload_confirm_analyze(c, headers=_hdr(vet))
    _assign(c, cid, "Other.Expert@demo.local")
    _ask(c, cid, vet, "Size soruyorum", "expert")
    assert _items(c, exp) == [] and _count(c, exp)["for_me"] == 0
    _assign(c, cid, "Expert@Demo.Local")  # the address is compared without upper and lower case
    assert _count(c, exp)["for_me"] == 1


def test_a_cancelled_case_asks_nothing(c) -> None:
    vet, exp = _token(c, VET), _token(c, EXPERT)
    cid = _demo_upload_confirm_analyze(c, headers=_hdr(vet))
    _ask(c, cid, vet, "Soru", "expert")
    repo = c.app.state.container.repo
    case = repo.get_case(cid)
    case.status = CaseLifecycleStatus.CANCELLED
    repo.save_case(case)
    assert _count(c, exp)["for_me"] == 0 and _items(c, vet) == []


def test_only_vets_and_radiologists(c) -> None:
    for email in ("clinic-owner@demo.local", "admin@demo.local"):
        for path in ("", "/count"):
            assert c.get(f"/api/v1/questions{path}", headers=_hdr(_token(c, email))).status_code == 403
    assert c.get("/api/v1/questions").status_code == 401


def test_migration_0017_goes_back_and_finds_questions_asked_before_it(c, tmp_path: Path) -> None:
    cid = _demo_upload_confirm_analyze(c, headers=_hdr(_token(c, VET)))
    base = c.app.state.container.repo.get_case(cid)
    path = tmp_path / "old.sqlite3"
    repo = SqliteCaseRepository(path)
    for case_id, states in (("case-open", ["ANSWERED", "OPEN"]), ("case-done", ["CLOSED"]), ("case-none", [])):
        case = base.model_copy(deep=True)
        case._row_version = None
        case.case_id = case_id
        case.info_requests = [
            InfoRequest(from_role="vet", from_subject=VET, to_role="expert", body="Soru", status=s) for s in states
        ]
        repo.save_case(case)
    repo.close()
    cfg = Config()
    cfg.set_main_option("script_location", str(MIGRATIONS_DIR))
    cfg.set_main_option("sqlalchemy.url", sqlite_url(path))
    command.downgrade(cfg, "0016_case_report_delivered")
    with sqlite3.connect(path) as conn:  # gone, and no case with it
        assert "questions" not in {row[1] for row in conn.execute("PRAGMA table_info(cases)")}
        assert conn.execute("SELECT count(*) FROM cases").fetchone()[0] == 3
    run_migrations(sqlite_url(path))
    repo = SqliteCaseRepository(path)
    found = {s: [x.case_id for x in repo.query_cases(CaseQuery(questions=s))] for s in ("open", "done")}
    assert found == {"open": ["case-open"], "done": ["case-done"]}
    repo.close()


def _answered(c, vet: str, exp: str, cid: str, body: str) -> str:
    rid = _ask(c, cid, vet, body, "expert")
    res = c.post(f"/api/v1/cases/{cid}/info-requests/{rid}/reply", json={"reply": "Tamam."}, headers=_hdr(exp))
    assert res.status_code == 200, res.text
    return rid


def test_own_answered_questions_are_not_crowded_out_by_newer_cases_of_others(c, monkeypatch) -> None:
    import app.services.question_inbox as inbox

    monkeypatch.setattr(inbox, "ANSWERED_CASES", 2)
    vet, exp = _token(c, VET), _token(c, EXPERT)
    mine = _demo_upload_confirm_analyze(c, headers=_hdr(vet))
    _assign(c, mine, EXPERT)
    rid = _answered(c, vet, exp, mine, "Benim sorum")
    for i in range(3):  # newer answered cases read by another radiologist
        other = _demo_upload_confirm_analyze(c, headers=_hdr(vet))
        _answered(c, vet, exp, other, f"Başkası {i}")
        _assign(c, other, "other-radiologist@demo.local")
    assert rid in {i["request_id"] for i in _items(c, exp)}


def test_a_case_the_user_hid_does_not_list_its_questions(c) -> None:
    vet, exp = _token(c, VET), _token(c, EXPERT)
    cid = _demo_upload_confirm_analyze(c, headers=_hdr(vet))
    _ask(c, cid, vet, "Gizlenecek vaka", "expert")
    repo = c.app.state.container.repo
    case = repo.get_case(cid)
    case.hidden_for = [VET]
    repo.save_case(case)
    assert _items(c, vet) == []
    assert len(_items(c, exp)) == 1  # hidden only for the one who hid it
