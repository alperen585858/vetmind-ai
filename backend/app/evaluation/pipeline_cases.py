"""Run reference cases through the running app and keep each draft as ``candidate_report``.

``reference_eval`` generate mode feeds fixed findings to the writer model; that measures the
report-writing layer only. This drives the whole pipeline instead — DICOM upload, series
selection, VLM image reading, RAG, report draft — over the app's HTTP API, so the judge can then
grade what a vet would actually see (``reference_eval --mode given``).

Talks to a demo-mode deployment (auth off) as the ``vet`` role. Study folders come from
``ReferenceCase.study_dir`` and must already be de-identified (``scripts/deid_scrub.py``).
"""

from __future__ import annotations

import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable, Optional

import httpx

from app.evaluation.error_source import CandidateFinding
from app.evaluation.reference_eval import ReferenceCase, ReferenceSet, ReportText
from app.llm.gateway import checklist_lines
from app.schemas.findings import SystematicReviewItem

DEMO_ROLE_HEADER = {"X-VetMind-Demo-Role": "vet"}
# Model records are for specialists; the vet role gets 403.
_SPECIALIST_HEADER = {"X-VetMind-Demo-Role": "expert"}
_DONE = {"completed", "failed", "cancelled", "timed_out"}


class PipelineCaseError(RuntimeError):
    """Upload refused, analysis failed, or no draft came back."""


@dataclass
class PipelineRun:
    case_id: str  # reference case id
    app_case_id: str = ""
    status: str = ""
    seconds: float = 0.0
    files: int = 0
    error: Optional[str] = None
    draft: Optional[ReportText] = None
    warnings: list[str] = field(default_factory=list)
    # To tell a reading error from a writing error: per model what it saw and found (``reading_trace``),
    # and which finding each [F#] of the draft stands for.
    readings: list[dict] = field(default_factory=list)
    citation_map: dict[str, str] = field(default_factory=dict)
    # The findings the draft was written from; None when the app did not give them.
    findings: Optional[list[CandidateFinding]] = None

    def to_log(self) -> dict:
        """Everything but the draft, which is in the candidate set."""
        row = {k: v for k, v in vars(self).items() if k != "draft"}
        row["findings"] = None if self.findings is None else [f.model_dump() for f in self.findings]
        return row


def study_files(case: ReferenceCase, data_root: Path | None) -> list[Path]:
    if not case.study_dir:
        raise PipelineCaseError(f"{case.id}: no study_dir")
    folder = Path(case.study_dir)
    if not folder.is_absolute():
        if data_root is None:
            raise PipelineCaseError(f"{case.id}: study_dir is relative; pass --data-root")
        folder = data_root / folder
    files = sorted(p for p in folder.rglob("*") if p.is_file() and p.suffix.lower() in {".dcm", ""})
    if not files:
        raise PipelineCaseError(f"{case.id}: no DICOM files under {folder}")
    return files


def run_case(
    client: httpx.Client,
    case: ReferenceCase,
    files: list[Path],
    *,
    poll_s: float = 10.0,
    timeout_s: float = 3 * 3600,
    on_status: Callable[[str], None] | None = None,
) -> PipelineRun:
    """Upload → confirm (region from the set) → analyse → read the draft. ``client`` has base_url."""
    started = time.monotonic()
    run = PipelineRun(case_id=case.id, files=len(files))
    handles = [("files", (f.name, f.open("rb"), "application/dicom")) for f in files]
    data = {"patient_name": case.id, "species": case.species.value, "clinical_history": case.clinical_history}
    if case.breed:
        data["breed"] = case.breed
    try:
        r = client.post("/api/v1/dicom/upload", files=handles, data=data)
    finally:
        for _, (_, fh, _) in handles:
            fh.close()
    _raise_for(r, case.id, "upload")
    up = r.json()
    if up.get("blocked"):
        raise PipelineCaseError(f"{case.id}: upload blocked: {up.get('block_reason')}")
    confirm = {
        "accept_suggestion": False,
        "modality": case.modality.value,
        "anatomical_region": case.region.value,
        "imaging_source_permission_verified": True,
        "imaging_analysis_consent_verified": True,
    }
    r = client.post(f"/api/v1/dicom/ingestions/{up['ingest_id']}/confirm", json=confirm)
    _raise_for(r, case.id, "confirm")
    run.app_case_id = r.json()["case_id"]
    r = client.post(f"/api/v1/cases/{run.app_case_id}/analyze/async")
    _raise_for(r, case.id, "analyze")
    job = r.json()
    while job["status"] not in _DONE:
        if time.monotonic() - started > timeout_s:
            raise PipelineCaseError(f"{case.id}: analysis still {job['status']} after {timeout_s:.0f}s")
        time.sleep(poll_s)
        r = client.get(f"/api/v1/jobs/{job['job_id']}")
        _raise_for(r, case.id, "job status")
        job = r.json()
        if on_status:
            on_status(f"{int(time.monotonic() - started)}s {job['status']}")
    run.status = job["status"]
    run.error = job.get("error_message")
    r = client.get(f"/api/v1/cases/{run.app_case_id}")
    _raise_for(r, case.id, "case")
    draft = r.json().get("draft_report") or {}
    run.seconds = round(time.monotonic() - started, 1)
    if run.status == "completed" and draft:
        run.draft = ReportText(
            findings=(draft.get("findings") or {}).get("text", ""),
            impression=(draft.get("impression") or {}).get("text", ""),
        )
        run.warnings = list(draft.get("validation_warnings") or [])
        run.citation_map = dict(draft.get("citation_map") or {})
    run.readings = _readings(client, run.app_case_id)
    run.findings = _findings(client, run.app_case_id)
    return run


def _findings(client: httpx.Client, app_case_id: str) -> Optional[list[CandidateFinding]]:
    """What the draft was written from: the findings of all models after fusion and the checklist.
    The checklist counts: a sentence taken from it was not invented by the writer."""
    try:
        r = client.get(f"/api/v1/cases/{app_case_id}/findings", headers=_SPECIALIST_HEADER)
    except httpx.HTTPError:
        return None
    body = r.json() if r.status_code < 400 else {}
    rows = body.get("findings")
    if not isinstance(rows, list):
        return None
    try:
        checklist = checklist_lines(
            [SystematicReviewItem.model_validate(i) for i in body.get("systematic_review") or []]
        )
    except ValueError:
        return None  # without the checklist its content would be blamed on the writer
    return [
        CandidateFinding(
            finding_id=str(f.get("finding_id") or ""),
            description=str(f.get("description") or ""),
            location=str(f.get("anatomical_location") or ""),
            laterality=str(f.get("laterality") or ""),
            status=str(f.get("finding_status") or ""),
        )
        for f in rows
    ] + [
        CandidateFinding(finding_id=f"checklist-{n}", description=line, status="checklist")
        for n, line in enumerate(checklist, 1)
    ]


def _readings(client: httpx.Client, app_case_id: str) -> list[dict]:
    """What each model saw and said in the latest analysis; empty when the app does not give it."""
    try:
        r = client.get(f"/api/v1/cases/{app_case_id}/model-runs", headers=_SPECIALIST_HEADER)
    except httpx.HTTPError:
        return []
    if r.status_code >= 400:
        return []  # a missing record must not cost the draft
    latest = next((e for e in r.json() if e.get("is_latest")), None) or {}
    return [
        {
            "model_id": m.get("model_id"),
            "model_version": m.get("model_version"),
            "outcome": m.get("outcome"),
            "findings": [
                {k: f.get(k) for k in ("finding_id", "finding_code", "description", "anatomical_location", "laterality")}
                for f in (m.get("output") or {}).get("findings") or []
            ],
            "reading_trace": m.get("reading_trace"),
        }
        for m in latest.get("runs") or []
    ]


def with_candidates(ref_set: ReferenceSet, runs: list[PipelineRun], *, label: str) -> ReferenceSet:
    """Copy of the set holding each successful draft as ``candidate_report`` (others dropped)."""
    done = {r.case_id: r for r in runs if r.draft is not None}
    out = ref_set.model_copy(deep=True)
    out.cases = [
        c.model_copy(update={"candidate_report": done[c.id].draft, "candidate_findings": done[c.id].findings})
        for c in out.cases
        if c.id in done
    ]
    out.name = f"{ref_set.name} · {label}"
    return out


def _raise_for(r: httpx.Response, case_id: str, step: str) -> None:
    if r.status_code >= 400:
        raise PipelineCaseError(f"{case_id}: {step} HTTP {r.status_code}: {r.text[:300]}")
