from fastapi.testclient import TestClient

from tests.conftest import HeldJobs, make_payload


def test_async_analyze_completes(client: TestClient, held_jobs: HeldJobs) -> None:
    case_id = client.post("/api/v1/cases", json=make_payload().model_dump(mode="json")).json()["case_id"]
    enqueued = client.post(f"/api/v1/cases/{case_id}/analyze/async")
    assert enqueued.status_code == 202, enqueued.text
    job = enqueued.json()
    assert job["status"] == "queued"
    job_id = job["job_id"]

    held_jobs.release()
    polled = client.get(f"/api/v1/jobs/{job_id}")
    assert polled.status_code == 200
    assert polled.json()["status"] == "completed"
    findings = client.get(f"/api/v1/cases/{case_id}/findings")
    assert findings.status_code == 200
    report = client.get(f"/api/v1/cases/{case_id}/report")
    assert report.status_code == 200


def test_async_conflict_while_running(client: TestClient, held_jobs: HeldJobs) -> None:
    case_id = client.post("/api/v1/cases", json=make_payload().model_dump(mode="json")).json()["case_id"]
    first = client.post(f"/api/v1/cases/{case_id}/analyze/async")
    assert first.status_code == 202
    second = client.post(f"/api/v1/cases/{case_id}/analyze/async")
    # While ANALYZING, second enqueue is idempotent (same in-flight job).
    assert second.status_code == 202
    assert second.json()["job_id"] == first.json()["job_id"]
