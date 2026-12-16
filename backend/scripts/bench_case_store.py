#!/usr/bin/env python3
"""Benchmark the case endpoints on a realistically sized database (Initiative 1).

Runs the real app in-process with JWT auth and tenant isolation ON, seeds N synthetic cases
spread over several clinics, then measures, per scale:

* single-user latency per request: p50 / p95 / p99, response bytes, SQL statements per
  request, peak Python allocation during one request (tracemalloc);
* a concurrent mixed workload: U simulated users (vets, radiologists, clinic owners of
  different clinics) for D seconds, ~85 % reads / ~15 % writes (case messages), with
  throughput, error count and p50 / p95 / p99 per operation;
* process peak RSS.

Synthetic data only; nothing leaves the machine. Two payload sizes:

* ``full``: clones of one analysed case of the shared multi-clinic world (``seed_clinic_world``);
* ``compact``: the same cases without the stored analysis (~3 KB), a real state (cases not
  yet analysed). Used above ``--compact-above`` so large scales fit on a small disk. Output
  and the JSON report always say which one was used.

  python scripts/bench_case_store.py --cases 1000,10000 --users 8 --duration 15
  python scripts/bench_case_store.py --cases 50000 --database-url postgresql://...
"""

from __future__ import annotations

import argparse
import json
import random
import re
import resource
import shutil
import sys
import tempfile
import threading
import time
import tracemalloc
import uuid
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Callable, Iterator

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from fastapi.testclient import TestClient  # noqa: E402

from app.container import AppContainer  # noqa: E402
from app.demo_seed import CLINIC_WORLD, seed_clinic_world  # noqa: E402
from app.main import create_app  # noqa: E402
from app.schemas.case import CaseRecord  # noqa: E402
from app.services.sqlite_repository import SqlCaseRepository, SqliteCaseRepository  # noqa: E402
from app.settings import Settings  # noqa: E402
from app.storage.sql import Database, SqlConnection, run_migrations  # noqa: E402

# (clinic_id, vets, radiologists): the shared multi-clinic world (issue #349), the same
# clinics and staff the clinic isolation tests use.
CLINICS = [(wc.clinic_id, [wc.vet], [wc.radiologist]) for wc in CLINIC_WORLD]
WORLD_STAFF_PASSWORD = "Bench-World-Staff-2026!"
STATUS_MIX = (
    ["approved"] * 58 + ["awaiting_review"] * 14 + ["manual_review"] * 4 + ["created"] * 8
    + ["awaiting_classification_confirmation"] * 4 + ["rejected"] * 4 + ["cancelled"] * 3
    + ["revision_requested"] * 3 + ["failed"] * 2
)
PRIORITIES = ["normal"] * 80 + ["urgent"] * 15 + ["stat"] * 5


# --------------------------------------------------------------------------- setup
def _settings(tmp: Path, database_url: str | None) -> Settings:
    common: dict[str, Any] = dict(
        quarantine_root=tmp / "q",
        async_analyze_delay_ms=0,
        rag_backend="embedding",
        auth_enabled=True,
        jwt_secret="bench-secret-not-for-production-123456",
        auth_api_key="bench-key",
        tenant_isolation=True,
        malware_scan_required=False,
        audit_log_path=tmp / "audit.jsonl",
        analyze_gate_path=tmp / "gate.count",
    )
    if database_url:
        return Settings(storage_backend="postgres", database_url=database_url, sqlite_path=tmp / "unused", **common)
    return Settings(storage_backend="sqlite", sqlite_path=tmp / "bench.sqlite3", **common)


def _reset_postgres(url: str) -> None:
    import psycopg

    with psycopg.connect(url, autocommit=True) as conn:
        conn.execute("DROP SCHEMA public CASCADE")
        conn.execute("CREATE SCHEMA public")
        conn.execute("CREATE EXTENSION IF NOT EXISTS vector")
    run_migrations(Database(url).url)


def _app(tmp: Path, database_url: str | None) -> tuple[Callable[[], TestClient], AppContainer, SqlCaseRepository]:
    settings = _settings(tmp, database_url)
    repo: SqlCaseRepository
    if database_url:
        _reset_postgres(database_url)
        repo = SqlCaseRepository(Database(database_url).connect(), pool_size=settings.db_pool_size)
    else:
        repo = SqliteCaseRepository(tmp / "bench.sqlite3")
    container = AppContainer(repo=repo, settings=settings)
    app = create_app(container)
    return (lambda: TestClient(app)), container, repo


def _token(c: TestClient, email: str) -> dict[str, str]:
    res = c.post("/api/v1/auth/login", json={"email": email, "password": "demo1234"})
    res.raise_for_status()
    return {"Authorization": f"Bearer {res.json()['access_token']}"}


def _template(container: AppContainer) -> str:
    """Seed the shared multi-clinic world; its newest analysed clinic A case is the clone base."""
    world = seed_clinic_world(container, staff_password=WORLD_STAFF_PASSWORD)
    return world[CLINIC_WORLD[0].clinic_id].case_ids[-1]


def _compact(doc: dict[str, Any]) -> dict[str, Any]:
    """Drop the stored analysis (large optional fields) — a not-yet-analysed case."""
    out = dict(doc)
    for name, field in CaseRecord.model_fields.items():
        if name in out and len(json.dumps(out[name], default=str)) > 1500 and not field.is_required():
            out[name] = field.get_default(call_default_factory=True)
    return json.loads(CaseRecord.model_validate(out).model_dump_json())


def _clone(base: dict[str, Any], i: int, rnd: random.Random, now: datetime) -> CaseRecord:
    clinic, vets, rads = CLINICS[i % len(CLINICS)]
    status = rnd.choice(STATUS_MIX)
    created = now - timedelta(minutes=rnd.randint(0, 365 * 24 * 60), microseconds=rnd.randint(0, 999_999))
    doc = dict(base)
    vet = rnd.choice(vets)
    patient = i % 9000
    doc.update(
        case_id=f"case-{uuid.uuid4().hex[:12]}",
        clinic_id=clinic,
        owner_subject=vet,
        patient_name=f"Bench {patient}",
        patient_id=None,
        status=status,
        priority=rnd.choice(PRIORITIES),
        created_at=created.isoformat(),
        updated_at=created.isoformat(),
        assigned_reviewer_id=rnd.choice(rads) if status in {"awaiting_review", "manual_review", "approved"} else None,
        review_due_at=(created + timedelta(hours=48)).isoformat() if status in {"awaiting_review", "manual_review"} else None,
        # Approved some hours after it was sent, not when the template was (insights windows).
        report_available_at=(created + timedelta(hours=rnd.randint(2, 60))).isoformat() if status == "approved" else None,
        hidden_for=[vet] if rnd.random() < 0.01 else [],
        messages=[
            {
                "message_id": f"m-{uuid.uuid4().hex[:8]}",
                "case_id": "",
                "author_id": rnd.choice([vet, *rads]),
                "author_role": "vet",
                "body": "Synthetic message.",
                "created_at": created.isoformat(),
                "read_by": [vet] if rnd.random() < 0.5 else [],
            }
            for _ in range(rnd.choice([0, 0, 0, 1, 2]))
        ],
    )
    return CaseRecord.model_validate(doc)


def _seed(repo: SqlCaseRepository, template_id: str, n: int, compact: bool, seed: int = 42) -> float:
    base_case = repo.get_case(template_id)
    assert base_case is not None
    base = json.loads(base_case.model_dump_json())
    if compact:
        base = _compact(base)
    rnd = random.Random(seed)
    now = datetime.now(timezone.utc)
    t0 = time.perf_counter()
    batch: list[CaseRecord] = []
    for i in range(n):
        batch.append(_clone(base, i, rnd, now))
        if len(batch) >= 2000:
            repo.save_cases(batch)
            batch = []
    if batch:
        repo.save_cases(batch)
    return time.perf_counter() - t0


# --------------------------------------------------------------------------- measuring
class QueryCounter:
    """Counts SQL statements issued through the case repository's connection."""

    def __init__(self, repo: SqlCaseRepository) -> None:
        self.n = 0
        self.on = False  # process-wide: endpoints run on worker threads (single-user phase only)
        pool = repo._lock  # noqa: SLF001 — benchmark instrumentation only (the connection pool)
        orig = SqlConnection.execute

        def counted(conn: SqlConnection, sql: str, params: Any = ()) -> Any:
            if self.on and any(conn is c for c in pool._all):  # noqa: SLF001
                self.n += 1
            return orig(conn, sql, params)

        SqlConnection.execute = counted  # type: ignore[method-assign]

    @contextmanager
    def counting(self) -> Iterator[None]:
        self.n = 0
        self.on = True
        try:
            yield
        finally:
            self.on = False


def _pct(samples: list[float], p: float) -> float:
    if not samples:
        return 0.0
    s = sorted(samples)
    k = min(len(s) - 1, max(0, round(p / 100 * (len(s) - 1))))
    return s[k]


def _rss_mb() -> float:
    peak = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    return peak / (1024 * 1024) if sys.platform == "darwin" else peak / 1024


def _single_user(
    client: TestClient, probes: list[tuple[str, str, dict[str, str]]], repeat: int, qc: QueryCounter, container: AppContainer
) -> list[dict]:
    out = []
    for label, path, hdr in probes:
        cold = "(cold)" in label
        client.get(path, headers=hdr)  # warm
        samples: list[float] = []
        status = size = 0
        for _ in range(repeat):
            if cold:
                container.insights_cache.clear()
            t0 = time.perf_counter()
            res = client.get(path, headers=hdr)
            samples.append((time.perf_counter() - t0) * 1000)
            status, size = res.status_code, len(res.content)
        if cold:
            container.insights_cache.clear()
        with qc.counting():
            client.get(path, headers=hdr)
        queries = qc.n
        if cold:
            container.insights_cache.clear()
        tracemalloc.start()
        client.get(path, headers=hdr)
        _cur, peak = tracemalloc.get_traced_memory()
        tracemalloc.stop()
        out.append(
            dict(
                request=label, status=status, bytes=size, queries=queries, peak_alloc_kb=round(peak / 1024),
                p50=_pct(samples, 50), p95=_pct(samples, 95), p99=_pct(samples, 99),
            )
        )
    return out


def _concurrent(
    make_client: Callable[[], TestClient],
    users: list[tuple[str, dict[str, str], list[str], list[str]]],
    duration: float,
    write_ratio: float,
) -> dict:
    """users: (name, headers, read paths, case ids it may message)."""
    lat: dict[str, list[float]] = {}
    errors: list[str] = []
    lock = threading.Lock()
    stop = time.perf_counter() + duration

    def run(name: str, hdr: dict[str, str], reads: list[str], writable: list[str], seed: int) -> None:
        rnd = random.Random(seed)
        c = make_client()
        while time.perf_counter() < stop:
            if writable and rnd.random() < write_ratio:
                op = "POST /cases/{id}/messages"
                t0 = time.perf_counter()
                res = c.post(f"/api/v1/cases/{rnd.choice(writable)}/messages", json={"body": "bench"}, headers=hdr)
            else:
                path = rnd.choice(reads)
                op = "GET " + re.sub(r"/case-[0-9a-f]+", "/{id}", path.replace("/api/v1", ""))[:44]
                t0 = time.perf_counter()
                res = c.get(path, headers=hdr)
            ms = (time.perf_counter() - t0) * 1000
            with lock:
                lat.setdefault(op, []).append(ms)
                if res.status_code >= 400:
                    errors.append(f"{name} {op} {res.status_code}")

    threads = [threading.Thread(target=run, args=(*u, i)) for i, u in enumerate(users)]
    t0 = time.perf_counter()
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    wall = time.perf_counter() - t0
    total = sum(len(v) for v in lat.values())
    return dict(
        users=len(users), seconds=round(wall, 1), requests=total, rps=round(total / wall, 1),
        errors=len(errors), error_samples=errors[:5],
        ops=[
            dict(op=op, n=len(v), p50=_pct(v, 50), p95=_pct(v, 95), p99=_pct(v, 99))
            for op, v in sorted(lat.items())
        ],
    )


# --------------------------------------------------------------------------- main
def _check_disk(tmp: Path, n: int, per_case: int, keep_free: int) -> None:
    need = n * per_case * 2  # data + indexes/WAL headroom
    free = shutil.disk_usage(tmp).free
    if free - need < keep_free:
        raise SystemExit(
            f"Not enough disk for {n} cases (~{need // 2**20} MB needed, {free // 2**20} MB free, "
            f"{keep_free // 2**20} MB kept free). Use --compact-above or free disk space."
        )


def run_scale(n: int, args: argparse.Namespace) -> dict:
    compact = n > args.compact_above
    with tempfile.TemporaryDirectory(dir=args.tmp_dir) as d:
        tmp = Path(d)
        make_client, container, repo = _app(tmp, args.database_url)
        c = make_client()
        tokens = {e: _token(c, e) for e in (
            "vet@demo.local", "vet-b@demo.local", "expert@demo.local", "expert-b@demo.local", "clinic-owner@demo.local",
            "admin@demo.local",
        )}
        template = _template(container)
        per_case = len(repo.get_case(template).model_dump_json())  # type: ignore[union-attr]
        if compact:
            per_case = len(json.dumps(_compact(json.loads(repo.get_case(template).model_dump_json()))))  # type: ignore[union-attr]
        if not args.database_url:
            _check_disk(tmp, n, per_case, args.keep_free_mb * 2**20)
        seed_s = _seed(repo, template, n, compact)
        print(f"\n== {n} cases ({'compact' if compact else 'full'} payload ~{per_case // 1024} KB, "
              f"{'postgres' if args.database_url else 'sqlite'}) seeded in {seed_s:.1f}s")
        qc = QueryCounter(repo)
        vet, vet_b = tokens["vet@demo.local"], tokens["vet-b@demo.local"]
        exp, exp_b, owner = tokens["expert@demo.local"], tokens["expert-b@demo.local"], tokens["clinic-owner@demo.local"]
        some_a = [s.case_id for s in repo.query_cases(_q(clinic="clinic-demo-a", limit=50))]
        some_b = [s.case_id for s in repo.query_cases(_q(clinic="clinic-demo-b", limit=50))]
        probes = [(label, path, hdr) for label, path, hdr in _probe_list(template, vet, exp, owner)]
        probes += _admin_probes(tokens["admin@demo.local"])
        single = _single_user(c, probes, args.repeat, qc, container)
        print(f"{'request':40} {'p50':>8} {'p95':>8} {'p99':>8} {'queries':>7} {'alloc KB':>9} {'bytes':>9}")
        for r in single:
            print(f"{r['request']:40} {r['p50']:8.1f} {r['p95']:8.1f} {r['p99']:8.1f} {r['queries']:7d} "
                  f"{r['peak_alloc_kb']:9d} {r['bytes']:9d}")
        conc = None
        if args.users > 0:
            # What the current UI requests: pages, not whole lists.
            ui = [(p, h) for _l, p, h in probes if p not in UNPAGED]
            reads_vet = [p for p, h in ui if h is vet]
            reads_exp = [p for p, h in ui if h is exp]
            reads_owner = [p for p, h in ui if h is owner]
            swap = lambda paths: [p.replace(template, some_b[0]) for p in paths]  # noqa: E731
            pool = [
                ("vet-a", vet, reads_vet, some_a), ("vet-b", vet_b, swap(reads_vet), some_b),
                ("exp-a", exp, reads_exp, some_a), ("exp-b", exp_b, swap(reads_exp), some_b),
                ("owner-a", owner, reads_owner, []),
            ]
            users = [pool[i % len(pool)] for i in range(args.users)]
            conc = _concurrent(make_client, users, args.duration, args.write_ratio)
            print(f"concurrent: {conc['users']} users, {conc['requests']} requests in {conc['seconds']}s "
                  f"= {conc['rps']} req/s, errors {conc['errors']} {conc['error_samples']}")
            for o in conc["ops"]:
                print(f"  {o['op']:38} n={o['n']:5d} p50={o['p50']:8.1f} p95={o['p95']:8.1f} p99={o['p99']:8.1f}")
        rss = _rss_mb()
        print(f"process peak RSS {rss:.0f} MB")
        del container
        return dict(cases=n, payload="compact" if compact else "full", payload_bytes=per_case, seed_s=round(seed_s, 1),
                    backend="postgres" if args.database_url else "sqlite", single=single, concurrent=conc,
                    peak_rss_mb=round(rss))


def _q(*, clinic: str, limit: int):  # small helper so the import stays local
    from app.services.case_columns import CaseQuery

    return CaseQuery(clinic_ids=frozenset({clinic}), limit=limit)


UNPAGED = {"/api/v1/cases", "/api/v1/cases/worklist", "/api/v1/clinic/insights?cold=1"}


def _probe_list(template: str, vet: dict, exp: dict, owner: dict) -> list[tuple[str, str, dict]]:
    return [
        ("vet   GET /cases", "/api/v1/cases", vet),
        ("vet   GET /cases?limit=50", "/api/v1/cases?limit=50", vet),
        ("vet   GET /cases?limit=50&offset=500", "/api/v1/cases?limit=50&offset=500", vet),
        ("vet   GET /cases/dashboard", "/api/v1/cases/dashboard", vet),
        ("vet   GET /notifications", "/api/v1/notifications", vet),
        ("vet   GET /cases/{id}", f"/api/v1/cases/{template}", vet),
        ("exp   GET /cases/worklist", "/api/v1/cases/worklist", exp),
        ("exp   GET /cases/worklist?limit=50", "/api/v1/cases/worklist?limit=50", exp),
        ("exp   GET /cases/worklist?status=awaiting_review&limit=50",
         "/api/v1/cases/worklist?status=awaiting_review&limit=50", exp),
        ("exp   GET /cases/worklist?q=bench 12&limit=50", "/api/v1/cases/worklist?q=bench%2012&limit=50", exp),
        ("exp   GET /peer-review/queue", "/api/v1/peer-review/queue", exp),
        ("owner GET /clinic/insights", "/api/v1/clinic/insights", owner),
        ("owner GET /clinic/insights (cold)", "/api/v1/clinic/insights?cold=1", owner),
        ("owner GET /care/overview", "/api/v1/care/overview", owner),
    ]


def _admin_probes(admin: dict) -> list[tuple[str, str, dict]]:
    """Admin and report paths that used to read every case (#342); single-user phase only."""
    return [
        ("admin GET /models/review-summary", "/api/v1/models/review-summary", admin),
        ("admin GET /llm/feedback", "/api/v1/llm/feedback", admin),
        ("admin GET /llm/warning-feedback", "/api/v1/llm/warning-feedback", admin),
        ("admin GET /admin/retention/plan", "/api/v1/admin/retention/plan", admin),
        ("admin GET /admin/architecture", "/api/v1/admin/architecture", admin),
        ("admin GET /admin/radiologist-payouts", "/api/v1/admin/radiologist-payouts", admin),
    ]


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--cases", default="1000,10000", help="comma-separated scales")
    ap.add_argument("--repeat", type=int, default=15)
    ap.add_argument("--users", type=int, default=8, help="concurrent users (0 = skip)")
    ap.add_argument("--duration", type=float, default=15.0)
    ap.add_argument("--write-ratio", type=float, default=0.15)
    ap.add_argument("--compact-above", type=int, default=20000)
    ap.add_argument("--database-url", default=None, help="Postgres URL (schema is DROPPED and recreated)")
    ap.add_argument("--tmp-dir", default=None)
    ap.add_argument("--keep-free-mb", type=int, default=300, help="refuse to seed if less disk would remain")
    ap.add_argument("--json", default=None, help="write the full report here")
    args = ap.parse_args()
    report = dict(
        started=datetime.now(timezone.utc).isoformat(), python=sys.version.split()[0], platform=sys.platform,
        conditions="in-process ASGI (TestClient), JWT auth + tenant isolation on, synthetic data, "
        f"{len(CLINICS)} clinics, warm cache, one API process",
        scales=[run_scale(int(n), args) for n in args.cases.split(",")],
    )
    if args.json:
        Path(args.json).write_text(json.dumps(report, indent=2))
        print(f"\nreport: {args.json}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
