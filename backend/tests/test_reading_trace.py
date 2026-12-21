"""The reading trace: which slices went to the model, what each batch said and where it ended up."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import httpx
import pytest

from app.models.interfaces import ImagingAdapterError
from app.models.vlm_grounding import SentFrame, resolve_source_frame
from app.models.vlm_parsing import VlmUnreadableAnswerError, _extract_json_object
from app.orchestration.model_runs import reading_trace_of
from app.schemas.model_runs import ModelRun
from app.schemas.reading_trace import ReadingTrace
from tests.test_vlm_batch_retry import _adapter_and_case


def _finding(code: str, text: str, image: Any = None, location: str = "frontal lob") -> dict[str, Any]:
    item = {"finding_code": code, "description": text, "anatomical_location": location, "finding_status": "suspected"}
    return item if image is None else {**item, "source_image_index": image}


def _answers(monkeypatch: pytest.MonkeyPatch, answers: list[Any]) -> list[dict]:
    """The provider answers the requests in turn: a dict is JSON, a str raw text, an int a status, an
    exception a transport failure."""
    asked: list[dict] = []

    class Client:
        def __init__(self, **_kw: Any) -> None: ...

        def __enter__(self) -> "Client":
            return self

        def __exit__(self, *_a: object) -> None: ...

        def post(self, _url: str, *, json: dict, headers: dict) -> httpx.Response:  # noqa: A002
            asked.append(json)
            answer = answers[len(asked) - 1]
            if isinstance(answer, Exception):
                raise answer
            if isinstance(answer, int):
                return httpx.Response(answer, text="PerDay" if answer == 429 else "error")
            content = answer if isinstance(answer, str) else _json(answer)
            return httpx.Response(200, json={"choices": [{"message": {"content": content}}]})

    monkeypatch.setattr("app.models.vlm_vision.httpx.Client", Client)
    monkeypatch.setattr("app.models.vlm_vision.time.sleep", lambda _s: None)
    return asked


def _json(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False)


def _reply(*findings: dict[str, Any]) -> dict[str, Any]:
    return {"execution_status": "success", "findings": list(findings), "systematic_review": [{"region": "x", "status": "normal"}]}


def test_every_slice_and_every_answer_is_on_record(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    adapter, case = _adapter_and_case(tmp_path)  # 4 slices, 2 per batch
    asked = _answers(monkeypatch, [
        _reply(_finding("MASS-SUSPECT", "Kitle.", 2), _finding("EDEMA", "Ödem.")),
        _reply(_finding("MASS-SUSPECT", "Uzun yazılmış aynı kitle.", 1), _finding("HEMORRHAGE", "Kanama.", 9)),
    ])
    out = adapter.analyze(case)
    trace = adapter.reading_trace
    assert trace is not None and len(asked) == 2

    first, second = trace.batches
    assert [(b.number, b.outcome, b.asked, b.chat_model, b.error) for b in trace.batches] == [
        (1, "read", 1, "gemini-test", None), (2, "read", 1, "gemini-test", None),
    ]
    frames = [f for b in trace.batches for f in b.frames]
    assert [(f.outcome, f.image, f.series_label) for f in frames] == [("sent", n, "T2 FLAIR") for n in (1, 2, 1, 2)]
    stored = {f.instance_number: f.sop_instance_uid for f in case.model_input.series[0].frames}
    assert {f.instance_number: f.sop_instance_uid for f in frames} == stored
    # No file name or path of the stored study is in the record.
    assert ".dcm" not in trace.model_dump_json()

    # Where each answer came from: named, not named, and naming a slice that was not sent.
    assert [(f.finding_code, f.image, f.slice_link) for f in first.findings] == [
        ("MASS-SUSPECT", 2, "named"), (out.findings[1].finding_code, None, "unnamed"),
    ]
    assert [(f.image, f.slice_link) for f in second.findings] == [(1, "named"), (None, "unknown_image")]
    # … and where it went: both mass texts are one finding, and the shorter text is not lost.
    a, b = first.findings[0], second.findings[0]
    assert a.output_index == b.output_index == 0
    assert out.findings[0].description == "Uzun yazılmış aynı kitle."
    assert a.description == "Kitle." and b.description is None
    # The trace says the same as the evidence of the finding.
    named = [ref.sop_instance_uid for ref in out.findings[0].evidence_references]
    assert named == [first.frames[1].sop_instance_uid, second.frames[0].sop_instance_uid]


def test_a_failed_batch_says_why_and_a_retried_one_keeps_the_reason(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    adapter, case = _adapter_and_case(tmp_path)
    cut_off = '{"findings": [{"finding_code": "MASS"}, {"desc'
    asked = _answers(monkeypatch, [
        cut_off, _reply(_finding("MASS-SUSPECT", "Kitle.", 1)),  # batch 1: cut off, then read
        *[httpx.ReadTimeout("slow")] * 4,  # batch 2: call and retry, twice
    ])
    adapter.analyze(case)
    first, second = adapter.reading_trace.batches
    assert (first.outcome, first.error, first.asked) == ("read", "unreadable_answer", 2)
    assert (second.outcome, second.error, second.asked) == ("failed", "timeout", 4)
    assert {f.outcome for f in second.frames} == {"sent"} and second.findings == ()
    assert len(asked) == 6


def test_what_was_never_asked_is_not_called_sent(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    adapter, case = _adapter_and_case(tmp_path)
    _answers(monkeypatch, [_reply(_finding("MASS-SUSPECT", "Kitle.", 1)), 429])
    adapter.analyze(case)
    assert [(b.outcome, b.error) for b in adapter.reading_trace.batches] == [("read", None), ("failed", "quota")]

    # Today's budget is spent: nothing leaves the machine.
    adapter, case = _adapter_and_case(tmp_path / "b")
    asked = _answers(monkeypatch, [])
    monkeypatch.setattr("app.models.vlm_vision.budget_refusal", lambda: "Bütçe doldu.")
    with pytest.raises(ImagingAdapterError):
        adapter.analyze(case)
    trace = adapter.reading_trace  # there after a failed analysis too
    assert asked == [] and {b.outcome for b in trace.batches} == {"not_sent"}
    assert {f.outcome for b in trace.batches for f in b.frames} == {"not_sent"}
    assert all(f.image is None for b in trace.batches for f in b.frames)


def test_findings_of_different_batches_never_share_an_id(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    adapter, case = _adapter_and_case(tmp_path)
    _answers(monkeypatch, [
        _reply({**_finding("MASS-SUSPECT", "Kitle.", 1), "finding_id": "F1"}),
        _reply({**_finding("HEMORRHAGE", "Kanama.", 1), "finding_id": "F1"}),
    ])
    findings = adapter.analyze(case).findings
    assert len(findings) == 2 and len({f.finding_id for f in findings}) == 2
    assert len({ref.evidence_id for f in findings for ref in f.evidence_references}) == 2


def test_held_back_and_unreadable_slices_are_told_apart(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    from types import SimpleNamespace

    adapter, case = _adapter_and_case(tmp_path)
    from app.models import vlm_image_collection as collection

    real, decoded = collection.dicom_bytes_to_png, {"n": 0}

    def first_has_bad_pixels(*a: Any, **kw: Any) -> Any:
        decoded["n"] += 1
        return None if decoded["n"] == 1 else real(*a, **kw)

    monkeypatch.setattr(collection, "dicom_bytes_to_png", first_has_bad_pixels)
    seen = {"n": 0}

    def verdict(*_a: object, **_kw: object) -> SimpleNamespace:
        seen["n"] += 1
        return SimpleNamespace(risky=seen["n"] == 2, reason="text_like")

    monkeypatch.setattr("app.models.vlm_image_collection.assess_frame", verdict)
    _answers(monkeypatch, [_reply(_finding("MASS-SUSPECT", "Kitle.", 1))] * 2)
    adapter.analyze(case)
    frames = [f for b in adapter.reading_trace.batches for f in b.frames]
    assert sorted(f.outcome for f in frames) == ["held_text", "sent", "sent", "unreadable"]
    assert {f.image is not None for f in frames if f.outcome != "sent"} == {False}
    assert [f.instance_number for f in frames if f.outcome == "unreadable"] == [1]


def test_a_stored_answer_counts_as_read_without_a_request(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    adapter, case = _adapter_and_case(tmp_path)
    _answers(monkeypatch, [_reply(_finding("MASS-SUSPECT", "Kitle.", 1))] * 2)
    adapter.analyze(case)
    first = adapter.reading_trace
    adapter.analyze(case)
    again = adapter.reading_trace
    assert [(b.outcome, b.asked) for b in again.batches] == [("read", 0), ("read", 0)]
    assert [b.frames for b in again.batches] == [b.frames for b in first.batches]


def test_an_image_that_was_not_sent_is_never_swapped_for_another() -> None:
    def frame(i: int) -> SentFrame:
        return SentFrame(index=i, png=b"", sop_instance_uid=f"s{i}", series_instance_uid=None, instance_number=i,
                         frame_index=0, series_description=None, is_localizer=False)

    sent = [frame(1), frame(3), frame(4)]  # the file of IMG-2 could not be read
    assert resolve_source_frame({"source_image_index": 2}, sent) is None
    assert resolve_source_frame({"source_image_index": 3}, sent) is sent[1]
    assert resolve_source_frame({"source_image_index": 0}, sent) is None


@pytest.mark.parametrize("text", ['{"findings": [{"a": 1}, {"b', '```json\n{"a": }\n```', "", "no json"])
def test_an_answer_that_cannot_be_read_is_an_adapter_error(text: str) -> None:
    with pytest.raises(VlmUnreadableAnswerError):
        _extract_json_object(text)


def test_a_run_keeps_the_trace_and_old_runs_load_without_one() -> None:
    old = {"run_id": "r", "job_id": "j", "case_id": "c", "model_id": "m", "outcome": "findings", "schema_version": "1.0.0"}
    assert ModelRun.model_validate(old).reading_trace is None
    trace = {"batches": [{"number": 1, "outcome": "read", "asked": 1, "frames": [{"outcome": "sent", "image": 1}]}]}
    run = ModelRun.model_validate({**old, "reading_trace": trace})
    assert ModelRun.model_validate_json(run.model_dump_json()) == run


def test_a_trace_that_cannot_be_built_does_not_fail_the_analysis() -> None:
    class Broken:
        @property
        def reading_trace(self) -> ReadingTrace:
            raise RuntimeError("bug")

    assert reading_trace_of(Broken()) is None and reading_trace_of(object()) is None


@pytest.mark.parametrize("fails", [False, True])
def test_the_specialist_reads_it_with_the_run_and_nobody_gets_it_with_the_findings(client, container, fails: bool) -> None:
    from tests.test_model_runs import A, _analyze, _runs, _wrap

    trace = ReadingTrace.model_validate({"batches": [{"number": 1, "outcome": "failed" if fails else "read", "asked": 1}]})
    _wrap(container, A, exc=ImagingAdapterError("x") if fails else None)
    container.orchestrator._models[A].reading_trace = trace
    case_id, body = _analyze(client)
    runs = _runs(client, case_id)
    assert runs[A]["reading_trace"]["batches"][0]["outcome"] == ("failed" if fails else "read")
    assert "reading_trace" not in json.dumps(body)
    assert "reading_trace" not in client.get(f"/api/v1/cases/{case_id}").text
    assert client.get(f"/api/v1/cases/{case_id}/model-runs", headers={"X-VetMind-Demo-Role": "vet"}).status_code == 403
