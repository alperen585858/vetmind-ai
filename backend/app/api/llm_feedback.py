"""Expert feedback on LLM drafts (admin only). See app/llm/feedback.py."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import PlainTextResponse, Response
from pydantic import BaseModel

from app.api.deps import get_container
from app.auth.deps import require_auth, require_capability
from app.auth.rbac import CAP_ADMIN
from app.container import AppContainer
from app.llm.factory import ANTHROPIC_KINDS, OLLAMA_KINDS, OPENAI_KINDS
from app.llm.feedback import collect_feedback, export_chat_jsonl, export_jsonl, summarize
from app.llm.warning_feedback import CHECK_KINDS, minor_checks, set_minor_check, summarize_verdicts
from app.services.repository import iter_cases

router = APIRouter(prefix="/api/v1/llm", tags=["llm"], dependencies=[Depends(require_auth)])

EVAL_RESULTS_DIR = Path(__file__).resolve().parents[2] / "eval" / "results"
# Real-case reference runs (scripts/reference_eval.py --out eval/vrm/runs) stay out of git.
REFERENCE_RUNS_DIR = Path(__file__).resolve().parents[2] / "eval" / "vrm" / "runs"
PROMPT_PROVIDERS = OPENAI_KINDS | OLLAMA_KINDS | ANTHROPIC_KINDS


@router.get("/status")
def llm_status(
    container: AppContainer = Depends(get_container),
    _auth=Depends(require_capability(CAP_ADMIN)),
) -> dict:
    """Active report model. ``prompt_version`` is null for template (mock/stub/http) providers."""
    provider = container.llm_provider
    kind = (container.settings.llm_provider or "mock").lower()
    return {
        "kind": kind,
        "provider_id": provider.provider_id,
        "model_id": provider.model_id,
        "model_version": provider.model_version,
        "prompt_version": container.settings.llm_prompt_version if kind in PROMPT_PROVIDERS else None,
        "report_language": container.settings.llm_report_language,
        "report_language_source": "user_settings_with_env_fallback",
    }


@router.get("/eval/latest")
def latest_eval(
    _auth=Depends(require_capability(CAP_ADMIN)),
) -> dict:
    """Newest offline evaluation (scripts/llm_eval.py), without report texts."""
    # llm_eval.py writes bare timestamps; other evals use a prefix (cls-, rag-, ref-) and must
    # not be picked up here — "rag-…" sorts after "2026…" and used to win.
    files = _result_files("[0-9]*.json")
    if not files:
        raise HTTPException(status_code=404, detail="No evaluation results yet. Run scripts/llm_eval.py.")
    data = json.loads(files[-1].read_text(encoding="utf-8"))
    for run in data.get("runs", []):
        for case in run.get("cases", []):
            case.pop("sections", None)
    return {"file": files[-1].name, **data}


@router.get("/eval/reference/latest", response_model=None)
def latest_reference_eval(
    _auth=Depends(require_capability(CAP_ADMIN)),
) -> dict | Response:
    """Newest reference-report evaluation (scripts/reference_eval.py, #130), summaries only."""
    # Newest across both folders; names carry the timestamp (ref-YYYYMMDD-HHMMSS.json).
    files = sorted(
        _result_files("ref-*.json") + _result_files("ref-*.json", REFERENCE_RUNS_DIR),
        key=lambda p: p.name,
    )
    if not files:
        # Not an error, just nothing measured yet: 204 keeps the admin page's console clean.
        return Response(status_code=204)
    data = json.loads(files[-1].read_text(encoding="utf-8"))
    for run in data.get("runs", []):
        for case in run.get("cases", []):
            # Judge explanations / finding names may quote report fragments.
            case.pop("errors", None)
            case.pop("matched_findings", None)
    return {"file": files[-1].name, **data}


def _result_files(pattern: str, folder: Path | None = None) -> list[Path]:
    folder = folder or EVAL_RESULTS_DIR
    return sorted(folder.glob(pattern)) if folder.is_dir() else []


@router.get("/feedback")
def feedback_summary(
    include_records: bool = Query(False, description="Include per-case records with section texts."),
    container: AppContainer = Depends(get_container),
    _auth=Depends(require_capability(CAP_ADMIN)),
) -> dict:
    records = collect_feedback(iter_cases(container.repo))
    out = summarize(records)
    if include_records:
        out["records"] = [r.to_json() for r in records]
    return out


@router.get("/warning-feedback")
def warning_feedback_summary(
    container: AppContainer = Depends(get_container),
    _auth=Depends(require_capability(CAP_ADMIN)),
) -> dict:
    """Per validation check: warnings shown and how often radiologists marked them wrong."""
    return summarize_verdicts(iter_cases(container.repo), minor_checks(container.app_settings))


@router.get("/warning-checks")
def warning_checks(container: AppContainer = Depends(get_container)) -> dict:
    """Checks shown as minor warnings (admin choice); every signed-in user's warning card reads it."""
    return {"checks": list(CHECK_KINDS), "minor": minor_checks(container.app_settings)}


class MinorCheckUpdate(BaseModel):
    minor: bool


@router.put("/warning-checks/{check}")
def set_warning_check(
    check: str,
    body: MinorCheckUpdate,
    container: AppContainer = Depends(get_container),
    principal=Depends(require_capability(CAP_ADMIN)),
) -> dict:
    """Demote a check that misfires too often to a minor warning, or restore it."""
    try:
        minor = set_minor_check(
            container.app_settings, check, body.minor, updated_by=getattr(principal, "subject", None)
        )
    except KeyError:
        raise HTTPException(status_code=404, detail="Unknown check.") from None
    return {"checks": list(CHECK_KINDS), "minor": minor}


@router.get("/feedback/export", response_class=PlainTextResponse)
def feedback_export(
    format: Literal["jsonl", "chat"] = Query("jsonl"),
    container: AppContainer = Depends(get_container),
    _auth=Depends(require_capability(CAP_ADMIN)),
) -> PlainTextResponse:
    if format == "chat":
        body = export_chat_jsonl(iter_cases(container.repo), language=container.settings.llm_report_language)
    else:
        body = export_jsonl(collect_feedback(iter_cases(container.repo)))
    return PlainTextResponse(
        body,
        media_type="application/x-ndjson",
        headers={"Content-Disposition": f'attachment; filename="vetmind-feedback-{format}.jsonl"'},
    )
