"""Several API processes on one database: live events and stream tickets cross processes."""

from __future__ import annotations

from pathlib import Path

import pytest

from app.services.live_event_bus import DbLiveEventBus
from app.services.live_events import LiveEventBroker, StreamIdentity, StreamTicketService
from app.storage.leases import LeaseStore
from app.storage.sql import Database


@pytest.fixture
def db(tmp_path: Path) -> Database:
    database = Database.sqlite(tmp_path / "bus.sqlite3")
    database.connect().close()  # runs the migrations
    return database


def _process(db: Database, name: str):
    got: list[tuple[set[str], dict]] = []
    broker = LiveEventBroker()
    bus = DbLiveEventBus(db.connect(), origin=name, deliver=lambda s, e: got.append((s, e)) or 1)
    broker.bus = bus
    bus.poll_once()  # start at the end of the table
    return broker, bus, got


def test_an_event_published_on_one_process_reaches_the_other_once(db: Database) -> None:
    a, bus_a, got_a = _process(db, "a")
    _b, bus_b, got_b = _process(db, "b")
    a.publish({"vet@demo.local"}, {"type": "notification", "kind": "x"})
    assert bus_b.poll_once() == 1 and got_b == [({"vet@demo.local"}, {"type": "notification", "kind": "x"})]
    assert bus_b.poll_once() == 0  # delivered once
    assert bus_a.poll_once() == 0 and got_a == []  # the publisher delivered to its own streams already


def test_a_process_that_starts_later_does_not_replay_old_events(db: Database) -> None:
    a, _bus_a, _ = _process(db, "a")
    a.publish({"vet@demo.local"}, {"type": "notification"})
    _c, bus_c, got_c = _process(db, "c")
    assert bus_c.poll_once() == 0 and got_c == []


def test_a_stream_ticket_from_one_process_opens_once_on_another(db: Database) -> None:
    a = StreamTicketService(secret="s", leases=LeaseStore(db.connect()))
    b = StreamTicketService(secret="s", leases=LeaseStore(db.connect()))
    who = StreamIdentity(subject="vet@demo.local", role="vet", clinic_id="clinic-demo-a")
    ticket = a.issue(who)
    assert b.consume(ticket) == who
    assert a.consume(ticket) is None and b.consume(ticket) is None
    forged = ticket[:-2] + ("AA" if not ticket.endswith("AA") else "BB")
    assert b.consume(a.issue(who)[:-2] + "xx") is None and b.consume(forged) is None
    assert StreamTicketService(secret="other", leases=LeaseStore(db.connect())).consume(a.issue(who)) is None


def test_without_a_shared_store_tickets_stay_in_the_process() -> None:
    svc = StreamTicketService()
    who = StreamIdentity(subject="vet@demo.local", role="vet", clinic_id=None)
    ticket = svc.issue(who)
    assert not svc.shared and "." not in ticket and svc.consume(ticket) == who and svc.consume(ticket) is None
