#!/usr/bin/env python3
"""Benchmark the hot case endpoints against a realistically sized SQLite database.

Runs the real app (JWT auth + tenant isolation on) in-process, seeds N synthetic cases
spread over three clinics by cloning one analysed demo case, then times the requests the
UI makes on every page load / poll. Synthetic data only; nothing leaves the machine.

  python scripts/bench_case_store.py --cases 2000 --repeat 5
"""

from __future__ import annotations

import argparse
import statistics
import sys
import tempfile
import time
import uuid
from datetime import timedelta
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from fastapi.testclient import TestClient  # noqa: E402

from app.container import AppContainer  # noqa: E402
from app.main import create_app  # noqa: E402
from app.schemas.enums import CaseLifecycleStatus  # noqa: E402
from app.services.sqlite_repository import SqliteCaseRepository  # noqa: E402
from app.settings import Settings  # noqa: E402

CLINICS = [
    ("clinic-demo-a", "vet@demo.local"),
    ("clinic-demo-b", "vet-b@demo.local"),
    ("clinic-bench-c", "vet-c@bench.local"),
]


def _client(tmp: Path) -> tuple[TestClient, AppContainer]:
    settings = Settings(
        storage_backend="sqlite",
        sqlite_path=tmp / "bench.sqlite3",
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
    container = AppContainer(repo=SqliteCaseRepository(tmp / "bench.sqlite3"), settings=settings)
    return TestClient(create_app(container)), container


def _token(c: TestClient, email: str) -> dict[str, str]:
    res = c.post("/api/v1/auth/login", json={"email": email, "password": "demo1234"})
    res.raise_for_status()
    return {"Authorization": f"Bearer {res.json()['access_token']}"}


def _template(c: TestClient, vet: dict[str, str]) -> str:
    up = c.post(
        "/api/v1/dicom/demo/brain_mri",
        data={"patient_name": "BenchPax", "species": "canine", "clinical_history": "Synthetic benchmark."},
        headers=vet,
    )
    up.raise_for_status()
    conf = c.post(
        f"/api/v1/dicom/ingestions/{up.json()['ingest_id']}/confirm",
        json={
            "accept_suggestion": True,
            "owner_name": "Bench Owner",
            "owner_email": "owner@bench.local",
            "owner_email_consent": True,
            "imaging_source_permission_verified": True,
            "imaging_analysis_consent_verified": True,
        },
        headers=vet,
    )
    conf.raise_for_status()
    case_id = conf.json()["case_id"]
    c.post(f"/api/v1/cases/{case_id}/analyze", headers=vet).raise_for_status()
    return case_id


def _seed(container: AppContainer, template_id: str, n: int) -> None:
    base = container.repo.get_case(template_id)
    assert base is not None
    statuses = ["approved", "awaiting_review", "approved", "approved", "awaiting_review", "created"]
    for i in range(n):
        clinic, vet = CLINICS[i % len(CLINICS)]
        clone = base.model_copy(
            update={
                "case_id": f"case-{uuid.uuid4().hex[:12]}",
                "clinic_id": clinic,
                "owner_subject": vet,
                "patient_name": f"Bench {i % 400}",
                "status": CaseLifecycleStatus(statuses[i % len(statuses)]),
                "created_at": base.created_at - timedelta(hours=i),
                "assigned_reviewer_id": None,
            },
            deep=True,
        )
        container.repo.save_case(clone)


def _time(c: TestClient, path: str, headers: dict[str, str], repeat: int) -> tuple[float, int, int]:
    samples = []
    status = size = 0
    for _ in range(repeat):
        t0 = time.perf_counter()
        res = c.get(path, headers=headers)
        samples.append((time.perf_counter() - t0) * 1000)
        status, size = res.status_code, len(res.content)
    return statistics.median(samples), status, size


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--cases", type=int, default=2000)
    ap.add_argument("--repeat", type=int, default=5)
    args = ap.parse_args()
    with tempfile.TemporaryDirectory() as d:
        tmp = Path(d)
        c, container = _client(tmp)
        vet, exp, owner = (_token(c, e) for e in ("vet@demo.local", "expert@demo.local", "clinic-owner@demo.local"))
        template = _template(c, vet)
        t0 = time.perf_counter()
        _seed(container, template, args.cases)
        seed_s = time.perf_counter() - t0
        print(f"seeded {args.cases} cases in {seed_s:.1f}s ({args.cases / max(seed_s, 1e-9):.0f}/s)")
        probes = [
            ("vet   GET /cases", "/api/v1/cases", vet),
            ("exp   GET /cases/worklist", "/api/v1/cases/worklist", exp),
            ("vet   GET /notifications", "/api/v1/notifications", vet),
            ("vet   GET /cases/dashboard", "/api/v1/cases/dashboard", vet),
            ("vet   GET /cases/{id}", f"/api/v1/cases/{template}", vet),
            ("exp   GET /peer-review/queue", "/api/v1/peer-review/queue", exp),
            ("owner GET /clinic/insights", "/api/v1/clinic/insights", owner),
            ("owner GET /care/overview", "/api/v1/care/overview", owner),
        ]
        print(f"{'request':34} {'median ms':>10} {'status':>6} {'bytes':>10}")
        for label, path, hdr in probes:
            ms, status, size = _time(c, path, hdr, args.repeat)
            print(f"{label:34} {ms:10.1f} {status:6d} {size:10d}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
