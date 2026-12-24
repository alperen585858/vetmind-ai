"""How long a running analysis still takes: a range from measured times, or "unknown".

Two sources, never a fixed guess: the pace of this run once a batch is finished, and before that
the recent runs of the same model versions in the same clinic. It is advisory and not stored.
"""

from __future__ import annotations

from datetime import datetime
from statistics import quantiles
from typing import Literal, Optional, Sequence

from pydantic import BaseModel, ConfigDict

from app.schemas.enums import JobStatus
from app.schemas.jobs import AnalysisJob

MIN_PAST_RUNS = 3
# Past runs further apart than this say nothing useful about the next one.
MAX_SPREAD = 4.0
# Merging the findings and writing the draft, after the last batch.
CLOSING_STEPS_S = 15.0
_CLOSING_STAGES = frozenset({"normalize_findings", "llm_draft", "validate_report", "finalize"})


class AnalysisTimeLeft(BaseModel):
    model_config = ConfigDict(extra="forbid")

    state: Literal["queued", "estimated", "finishing", "longer_than_usual", "unknown"]
    low_s: Optional[int] = None
    high_s: Optional[int] = None
    ahead: Optional[int] = None  # queued only: analyses that start before this one


_UNKNOWN = AnalysisTimeLeft(state="unknown")


def _seconds_per(job: AnalysisJob, size: Optional[int]) -> Optional[float]:
    if job.started_at is None or job.completed_at is None or not size:
        return None
    seconds = (job.completed_at - job.started_at).total_seconds()
    return seconds / size if seconds > 0 else None


def queued_ahead(job: AnalysisJob, open_jobs: Sequence[AnalysisJob]) -> int:
    """Waiting jobs that were queued before this one."""

    def place(j: AnalysisJob) -> tuple[float, str]:
        return (j.queued_at.timestamp() if j.queued_at else 0.0, j.job_id)

    # A job without the time is from before the waiting line; nothing runs it any more.
    return sum(1 for j in open_jobs if j.status == JobStatus.QUEUED and j.queued_at and place(j) < place(job))


def time_left(job: AnalysisJob, past: Sequence[AnalysisJob], *, now: datetime) -> AnalysisTimeLeft:
    if job.status != JobStatus.RUNNING or job.started_at is None:
        return _UNKNOWN
    if job.pipeline_stage in _CLOSING_STAGES:
        return AnalysisTimeLeft(state="finishing")
    total = job.vision_batch_total or 0
    if total < 1:
        return _UNKNOWN
    elapsed = max(0.0, (now - job.started_at).total_seconds())
    # The first checkpoint also has index 0; only analysed images show that a batch is finished.
    done = (job.vision_batch_index or 0) + 1 if job.vision_frames_analyzed else 0
    several = (job.vision_adapter_total or 1) > 1
    if several:
        # The pace of one model says nothing about the next one, and the batch counters start again
        # with each model: only whole past runs of the same models count. They are compared by the
        # study's images, because each model may cut them into another number of batches.
        done = 0
        total = job.vision_frames_detected or 0
        if total < 1:
            return _UNKNOWN
        # Only studies of about this size: the models read a limited number of images, so the time
        # does not keep growing with the study.
        past = [p for p in past if total <= 2 * (p.vision_frames_detected or 0) <= 4 * total]
    if done >= total:
        return _UNKNOWN  # unanswered batches may still be sent again
    if done:
        # ``done`` batches took at most ``elapsed``, and the next one is not finished yet.
        low = total * elapsed / (done + 1) - elapsed
        high = total * elapsed / done - elapsed + CLOSING_STEPS_S
    else:
        paces = [
            pace
            for p in past
            if p.job_id != job.job_id and p.routed_model_versions == job.routed_model_versions
            if (pace := _seconds_per(p, p.vision_frames_detected if several else p.vision_batch_total)) is not None
        ]
        if len(paces) < MIN_PAST_RUNS:
            return _UNKNOWN
        cuts = quantiles(paces, n=5, method="inclusive")
        if cuts[-1] > MAX_SPREAD * cuts[0]:
            return _UNKNOWN
        low, high = cuts[0] * total - elapsed, cuts[-1] * total - elapsed
        if high <= 0:
            return AnalysisTimeLeft(state="longer_than_usual")
    return AnalysisTimeLeft(state="estimated", low_s=max(0, round(low)), high_s=max(1, round(high)))
