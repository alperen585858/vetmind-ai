"""Time left of a running analysis: from measured runs only, and from the own clinic only."""

from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest

from app.schemas.case import CaseRecord
from app.schemas.enums import AnatomicalRegion, JobStatus, Modality, Species
from app.schemas.jobs import AnalysisJob
from app.services.analysis_time import queued_ahead, time_left
from app.services.case_columns import CaseQuery
from app.services.repository import InMemoryCaseRepository
from app.services.sqlite_repository import SqliteCaseRepository
from tests.test_phase6_e2e_journey import _auth_client, _demo_upload_confirm_analyze, _hdr, _token

NOW = datetime(2026, 12, 20, 20, 0, tzinfo=timezone.utc)


def _running(elapsed: float, *, index: int = 0, frames: int = 0, **extra) -> AnalysisJob:
    values = {
        "job_id": "job-now",
        "case_id": "case-now",
        "status": JobStatus.RUNNING,
        "analysis_mode": "real",
        "routed_model_versions": ["m1"],
        "started_at": NOW - timedelta(seconds=elapsed),
        "pipeline_stage": "vision_adapters",
        "vision_adapter_total": 1,
        "vision_batch_index": index,
        "vision_batch_total": 3,
        "vision_frames_analyzed": frames,
    }
    return AnalysisJob(**{**values, **extra})


def _past(i: int, seconds: float, *, version: str = "m1", case_id: str = "case-old") -> AnalysisJob:
    start = NOW - timedelta(days=1, minutes=i)
    return AnalysisJob(
        job_id=f"job-{case_id}-{i}",
        case_id=case_id,
        status=JobStatus.COMPLETED,
        analysis_mode="real",
        routed_model_versions=[version],
        started_at=start,
        completed_at=start + timedelta(seconds=seconds),
        vision_batch_total=3,
    )


def test_the_measured_run_lies_inside_the_range() -> None:
    # A real run of 2026-12-20: 3 batches, 112 s in all; batches seen finished at about 50 s and 77 s.
    for elapsed, index, frames in ((50, 0, 12), (77, 1, 24)):
        left = time_left(_running(elapsed, index=index, frames=frames), [], now=NOW)
        assert left.state == "estimated"
        assert left.low_s <= 112 - elapsed <= left.high_s


def test_before_the_first_batch_only_enough_runs_of_the_same_model_count() -> None:
    runs = [_past(1, 90), _past(2, 110), _past(3, 120)]
    left = time_left(_running(10), runs, now=NOW)
    assert left.state == "estimated"
    assert 80 <= left.low_s < left.high_s <= 110
    assert time_left(_running(10), runs[:2], now=NOW).state == "unknown"
    assert time_left(_running(10, routed_model_versions=["m2"]), runs, now=NOW).state == "unknown"
    assert time_left(_running(10), [_past(1, 17), _past(2, 112), _past(3, 1786)], now=NOW).state == "unknown"
    assert time_left(_running(500), runs, now=NOW).state == "longer_than_usual"


def _reads_frames(job: AnalysisJob, frames: int = 33) -> AnalysisJob:
    return job.model_copy(update={"vision_frames_detected": frames})


def test_a_waiting_job_from_before_the_line_is_not_counted() -> None:
    old = AnalysisJob(job_id="job-old", case_id="c", status=JobStatus.QUEUED)
    first = AnalysisJob(job_id="job-1", case_id="c1", status=JobStatus.QUEUED, queued_at=NOW)
    mine = AnalysisJob(job_id="job-2", case_id="c2", status=JobStatus.QUEUED, queued_at=NOW + timedelta(seconds=1))
    assert queued_ahead(mine, [old, first, mine]) == 1


def test_two_models_are_not_timed_by_studies_of_another_size() -> None:
    runs = [_reads_frames(_past(i, 300), 100) for i in (1, 2, 3)]
    for frames, state in ((600, "unknown"), (120, "estimated"), (40, "unknown")):
        job = _reads_frames(_running(20, vision_adapter_total=2), frames)
        assert time_left(job, runs, now=NOW).state == state


def test_two_models_are_timed_by_whole_past_runs() -> None:
    # The batch counters start again with the second model, so the own pace is not used.
    runs = [_reads_frames(_past(i, s)) for i, s in ((1, 240), (2, 260), (3, 250))]
    for index, frames in ((0, 0), (0, 12), (2, 33)):
        # The model that reads now may cut the study into another number of batches than the last one.
        job = _reads_frames(_running(100, index=index, frames=frames, vision_adapter_total=2, vision_batch_total=6))
        left = time_left(job, runs, now=NOW)
        assert left.state == "estimated"
        assert left.low_s <= 150 <= left.high_s
    assert time_left(_reads_frames(_running(400, frames=12, vision_adapter_total=2)), runs, now=NOW).state == "longer_than_usual"


@pytest.mark.parametrize(
    ("job", "state"),
    [
        (_running(50, frames=12, pipeline_stage="llm_draft"), "finishing"),
        (_running(50, index=2, frames=33), "unknown"),
        (_running(50, frames=12, vision_adapter_total=2), "unknown"),
        (_running(50, vision_batch_total=None), "unknown"),
        (_running(50, frames=12, status=JobStatus.CANCEL_REQUESTED), "unknown"),
        (_running(50, status=JobStatus.QUEUED, started_at=None), "unknown"),
        (_running(50, index=1, frames=24, vision_adapter_total=2), "unknown"),
    ],
)
def test_no_number_where_it_would_be_a_guess(job: AnalysisJob, state: str) -> None:
    left = time_left(job, [], now=NOW)
    assert (left.state, left.low_s, left.high_s) == (state, None, None)


@pytest.mark.parametrize("kind", ["memory", "sqlite"])
def test_both_stores_return_the_same_runs(kind: str, tmp_path: Path) -> None:
    repo = InMemoryCaseRepository() if kind == "memory" else SqliteCaseRepository(tmp_path / "c.sqlite3")
    for cid, clinic in (("case-a", "clinic-a"), ("case-b", "clinic-b")):
        repo.save_case(
            CaseRecord(
                case_id=cid,
                clinic_id=clinic,
                patient_name="Pax",
                species=Species.CANINE,
                modality=Modality.MR,
                anatomical_region=AnatomicalRegion.BRAIN,
                clinical_history="x",
            )
        )
        for i in range(3):
            repo.save_job(_past(i, 100, case_id=cid))
    repo.save_job(_past(8, 100, case_id="case-a").model_copy(update={"status": JobStatus.FAILED, "job_id": "f"}))
    repo.save_job(_past(9, 100, case_id="case-a").model_copy(update={"analysis_mode": "mock", "job_id": "m"}))
    found = repo.recent_real_jobs(CaseQuery(clinic_ids=frozenset({"clinic-a"})), limit=2)
    assert [j.job_id for j in found] == ["job-case-a-0", "job-case-a-1"]


def test_another_clinic_gets_no_time_and_adds_none(tmp_path: Path) -> None:
    c = _auth_client(tmp_path)
    vet, vet_b = _token(c, "vet@demo.local"), _token(c, "vet-b@demo.local")
    repo = c.app.state.container.repo
    own = _demo_upload_confirm_analyze(c, headers=_hdr(vet))
    other = _demo_upload_confirm_analyze(c, headers=_hdr(vet_b))
    started = datetime.now(timezone.utc) - timedelta(seconds=10)
    repo.save_job(_running(0, case_id=own, started_at=started))
    url = "/api/v1/jobs/job-now/time-left"

    for i in range(3):
        repo.save_job(_past(i, 100 + i, case_id=other))
    assert c.get(url, headers=_hdr(vet)).json()["state"] == "unknown"
    assert c.get(url, headers=_hdr(vet_b)).status_code == 404

    for i in range(3):
        repo.save_job(_past(i, 100 + i, case_id=own))
    assert c.get(url, headers=_hdr(vet)).json()["state"] == "estimated"
