"""Reference cases run through the app API: upload → confirm → analyse → draft as candidate."""

from __future__ import annotations

import json
from pathlib import Path

import httpx
import pytest

from app.evaluation import pipeline_cases
from app.evaluation.pipeline_cases import PipelineCaseError, run_case, study_files, with_candidates
from app.evaluation.reference_eval import ReferenceSet


def _set(study_dir: str | None = "vaka_01") -> ReferenceSet:
    return ReferenceSet.model_validate(
        {
            "name": "dev",
            "synthetic": True,
            "cases": [
                {
                    "id": "c1",
                    "species": "canine",
                    "breed": "Chihuahua",
                    "modality": "MR",
                    "region": "THORACOLUMBAR",
                    "clinical_history": "Arka bacaklarda güçsüzlük.",
                    "reference_report": {"findings": "uzman", "impression": "uzman sonuç"},
                    "study_dir": study_dir,
                },
                {
                    "id": "c2",
                    "species": "canine",
                    "modality": "MR",
                    "region": "BRAIN",
                    "reference_report": {"findings": "x"},
                },
            ],
        }
    )


def _api(seen: list[tuple[str, str]], *, job_status: str = "completed", model_runs: bool = True) -> httpx.MockTransport:
    polls = {"n": 0}

    def handler(req: httpx.Request) -> httpx.Response:
        seen.append((req.method, req.url.path))
        path = req.url.path
        assert req.headers.get("X-VetMind-Demo-Role") == ("expert" if path.endswith(("/model-runs", "/findings")) else "vet")
        if path == "/api/v1/cases/case-9/model-runs":
            if not model_runs:
                return httpx.Response(404)
            finding = {"finding_id": "x-1", "finding_code": "MASS", "description": "Kitle.", "source_model": "m"}
            return httpx.Response(200, json=[
                {"is_latest": False, "runs": [{"model_id": "old"}]},
                {"is_latest": True, "runs": [{"model_id": "m", "outcome": "findings", "output": {"findings": [finding]},
                                              "reading_trace": {"batches": [{"number": 1}]}}]},
            ])
        if path == "/api/v1/cases/case-9/findings":
            review = [{"region": "Diskler", "status": "abnormality_suspected", "note": "C3–C4 taşma"}]
            seen_finding = {"finding_id": "x-1", "description": "Kitle.", "anatomical_location": "frontal lob"}
            return httpx.Response(200, json={"findings": [seen_finding], "systematic_review": review}) if model_runs else httpx.Response(404)
        if path == "/api/v1/dicom/upload":
            assert b'name="clinical_history"' in req.content and b"Chihuahua" in req.content
            return httpx.Response(201, json={"ingest_id": "ing-1", "blocked": False})
        if path == "/api/v1/dicom/ingestions/ing-1/confirm":
            body = json.loads(req.content)
            assert body["anatomical_region"] == "THORACOLUMBAR" and body["modality"] == "MR"
            assert body["accept_suggestion"] is False
            return httpx.Response(200, json={"case_id": "case-9"})
        if path == "/api/v1/cases/case-9/analyze/async":
            return httpx.Response(202, json={"job_id": "job-1", "status": "queued"})
        if path == "/api/v1/jobs/job-1":
            polls["n"] += 1
            return httpx.Response(200, json={"job_id": "job-1", "status": "running" if polls["n"] < 2 else job_status})
        if path == "/api/v1/cases/case-9":
            draft = {
                "findings": {"text": "AI bulgular"},
                "impression": {"text": "AI sonuç"},
                "citation_map": {"F1": "x-1"},
                "validation_warnings": ["uzman incelemesi gerekli"],
            }
            return httpx.Response(200, json={"draft_report": draft if job_status == "completed" else None})
        return httpx.Response(404)

    return httpx.MockTransport(handler)


def _client(transport: httpx.MockTransport) -> httpx.Client:
    return httpx.Client(base_url="http://app", headers=pipeline_cases.DEMO_ROLE_HEADER, transport=transport)


def _study(tmp_path: Path) -> list[Path]:
    (tmp_path / "vaka_01" / "s1").mkdir(parents=True)
    (tmp_path / "vaka_01" / "s1" / "IM1.dcm").write_bytes(b"\0" * 132)
    (tmp_path / "vaka_01" / "notes.txt").write_text("not dicom")
    return study_files(_set().cases[0], tmp_path)


def test_run_case_drives_the_api_and_keeps_the_draft(tmp_path: Path) -> None:
    seen: list[tuple[str, str]] = []
    files = _study(tmp_path)
    assert [f.name for f in files] == ["IM1.dcm"]
    with _client(_api(seen)) as client:
        run = run_case(client, _set().cases[0], files, poll_s=0)
    assert run.status == "completed" and run.app_case_id == "case-9" and run.files == 1
    assert run.draft is not None and run.draft.findings == "AI bulgular"
    assert run.warnings == ["uzman incelemesi gerekli"]
    assert seen[0] == ("POST", "/api/v1/dicom/upload") and ("GET", "/api/v1/cases/case-9") in seen
    # Draft sentence → finding → slice can be followed in the run log.
    assert run.citation_map == {"F1": "x-1"}
    assert [(m["model_id"], m["findings"][0]["finding_id"], m["reading_trace"]) for m in run.readings] == [
        ("m", "x-1", {"batches": [{"number": 1}]})
    ]
    with _client(_api([], model_runs=False)) as client:  # an app without the record still gives the draft
        plain = run_case(client, _set().cases[0], files, poll_s=0)
    assert plain.readings == [] and plain.draft == run.draft

    out = with_candidates(_set(), [run], label="qwen3.5:9b")
    assert [c.id for c in out.cases] == ["c1"]  # c2 had no run
    assert out.cases[0].candidate_report.impression == "AI sonuç"
    assert out.name == "dev · qwen3.5:9b"


def test_failed_analysis_gives_no_candidate(tmp_path: Path) -> None:
    with _client(_api([], job_status="failed")) as client:
        run = run_case(client, _set().cases[0], _study(tmp_path), poll_s=0)
    assert run.status == "failed" and run.draft is None
    assert with_candidates(_set(), [run], label="x").cases == []


def test_study_dir_is_required_and_resolved(tmp_path: Path) -> None:
    with pytest.raises(PipelineCaseError, match="no study_dir"):
        study_files(_set(study_dir=None).cases[0], tmp_path)
    with pytest.raises(PipelineCaseError, match="--data-root"):
        study_files(_set().cases[0], None)
    with pytest.raises(PipelineCaseError, match="no DICOM"):
        study_files(_set().cases[0], tmp_path)


def test_runner_repeat_writes_one_numbered_set_per_run(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    import importlib.util
    import sys

    root = Path(__file__).resolve().parents[1]
    spec = importlib.util.spec_from_file_location("run_reference_cases_cli", root / "scripts" / "run_reference_cases.py")
    cli = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(cli)
    set_path = tmp_path / "dev.json"
    set_path.write_text(_set().model_dump_json(), encoding="utf-8")
    calls = {"n": 0}

    def fake_run(client, case, files, **_kw):  # 2nd run fails → that set has no candidate
        calls["n"] += 1
        ok = calls["n"] != 2
        draft = pipeline_cases.ReportText(findings="f", impression=f"run {calls['n']}") if ok else None
        return pipeline_cases.PipelineRun(case_id=case.id, status="completed" if ok else "failed", draft=draft)

    monkeypatch.setattr(cli, "study_files", lambda case, root: [])
    monkeypatch.setattr(cli, "run_case", fake_run)
    monkeypatch.setattr(sys, "argv", ["x", "--set", str(set_path), "--repeat", "3", "--label", "q"])
    assert cli.main() == 1  # one run failed
    assert not (tmp_path / "dev.app.json").exists()
    names = [json.loads((tmp_path / f"dev.app.{k}.json").read_text(encoding="utf-8"))["name"] for k in (1, 2, 3)]
    assert names == ["dev · q #1", "dev · q #2", "dev · q #3"]
    assert json.loads((tmp_path / "dev.app.2.json").read_text(encoding="utf-8"))["cases"] == []
    log = json.loads((tmp_path / "dev.app-runs.json").read_text(encoding="utf-8"))
    assert [(e["repeat"], e["status"]) for e in log] == [(1, "completed"), (2, "failed"), (3, "completed")]
