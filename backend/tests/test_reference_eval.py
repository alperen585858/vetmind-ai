"""Reference-report (GREEN-style) evaluation and the pre-ingest de-identification check (#130)."""

from __future__ import annotations

import json
from io import BytesIO
from pathlib import Path
from typing import Any

import pytest
from pydantic import ValidationError

from app.evaluation.deid_check import check_text, check_tree, is_tc_kimlik
from app.evaluation.reference_eval import (
    Judgement,
    ReferenceSet,
    cohen_kappa,
    load_reference_set,
    parse_judgement,
    render_markdown,
    results_payload,
    run_reference_eval,
)
from app.llm.interfaces import LLMTimeoutError
from tests.test_llm_eval import GOOD, _provider

EXAMPLE = Path(__file__).resolve().parents[1] / "eval" / "reference_eval_set.example.json"


class FakeJudge:
    model_id = "fake-judge"

    def __init__(self, *answers: dict[str, Any] | Exception) -> None:
        self.answers = list(answers)
        self.users: list[str] = []

    def complete_json(self, system: str, user: str, schema: dict[str, Any], *, tool_name: str) -> dict[str, Any]:
        self.users.append(user)
        answer = self.answers.pop(0)
        if isinstance(answer, Exception):
            raise answer
        return answer


def _err(category: str, significant: bool = True) -> dict[str, Any]:
    return {"category": category, "significant": significant, "explanation": "x"}


def test_example_set_is_valid_and_marked_synthetic() -> None:
    s = load_reference_set(EXAMPLE)
    assert s.synthetic is True
    assert any(c.expert_judgement for c in s.cases)
    assert any(c.candidate_report is None for c in s.cases)


def test_green_score() -> None:
    assert Judgement(matched=3, significant={"missed_finding": 1}).green == 0.75
    assert Judgement(matched=0).green == 1.0  # nothing to find, nothing invented
    assert Judgement(matched=0, significant={"false_finding": 2}).green == 0.0
    # minor errors do not lower GREEN
    assert Judgement(matched=2, minor={"wrong_severity": 3}).green == 1.0


def test_judgement_rejects_unknown_category_and_set_rejects_bad_cases() -> None:
    with pytest.raises(ValidationError):
        Judgement(matched=1, significant={"typo": 1})
    raw = json.loads(EXAMPLE.read_text(encoding="utf-8"))
    dup = {**raw, "cases": [raw["cases"][0], raw["cases"][0]]}
    with pytest.raises(ValidationError, match="duplicate"):
        ReferenceSet.model_validate(dup)
    orphan = dict(raw["cases"][0], expert_judgement={"matched": 1})
    with pytest.raises(ValidationError, match="candidate_report"):
        ReferenceSet.model_validate({**raw, "cases": [orphan]})
    with pytest.raises(ValidationError):  # synthetic flag is mandatory
        ReferenceSet.model_validate({k: v for k, v in raw.items() if k != "synthetic"})


def test_parse_judgement_counts_by_category_and_skips_junk() -> None:
    j, matched, errors = parse_judgement(
        {
            "matched_findings": ["disk ekstrüzyonu", " ", "kord ödemi"],
            "errors": [_err("missed_finding"), _err("wrong_location", False), _err("bogus"), "junk",
                       {"category": "FALSE_FINDING", "significant": "true", "explanation": "y"}],
        }
    )
    assert j.matched == 2 and matched == ["disk ekstrüzyonu", "kord ödemi"]
    assert j.significant == {"missed_finding": 1, "false_finding": 1}
    assert j.minor == {"wrong_location": 1}
    assert len(errors) == 3
    with pytest.raises(ValueError):
        parse_judgement({"errors": []})


def test_generate_mode_drafts_then_judges() -> None:
    s = load_reference_set(EXAMPLE)
    s.cases = s.cases[:1]
    judge = FakeJudge({"matched_findings": ["a", "b"], "errors": [_err("wrong_severity")]})
    run = run_reference_eval(s, judge, writer=_provider(GOOD))
    (c,) = run.cases
    assert c.ok and c.green == round(2 / 3, 3) and c.expert is None
    # the judge saw the expert reference and the writer's draft, as data
    assert "<reference>" in judge.users[0] and "T13-L1" in judge.users[0]
    assert "ekstra-aksiyel" in judge.users[0]  # from GOOD (the fake writer's draft)
    summary = run.summary()
    assert summary["significant_per_case"]["wrong_severity"] == 1.0
    assert summary["judge_agreement"] is None
    assert run.writer_model == "fake" and run.judge_model == "fake-judge"


def test_generate_mode_needs_writer() -> None:
    with pytest.raises(ValueError):
        run_reference_eval(load_reference_set(EXAMPLE), FakeJudge())


def test_given_mode_measures_judge_against_expert() -> None:
    s = load_reference_set(EXAMPLE)  # 2 of 3 cases carry a candidate + expert judgement
    judge = FakeJudge(
        # cervical: expert = 1 matched; wrong_location, wrong_severity, false_finding (all significant)
        {"matched_findings": ["protrüzyon"], "errors": [_err("wrong_location"), _err("false_finding")]},
        {"abnormality": "x", "same": 0},  # not the same mistake
        # normal brain: expert = nothing; judge agrees
        {"matched_findings": [], "errors": []},
    )
    run = run_reference_eval(s, judge, mode="given")
    assert [c.case_id for c in run.cases] == ["example-cervical-01", "example-brain-normal-01"]
    agr = run.summary()["judge_agreement"]
    assert agr["n"] == 2
    assert agr["categories"]["wrong_location"]["agreement"] == 1.0
    assert agr["categories"]["wrong_severity"]["agreement"] == 0.5  # judge missed it
    assert agr["green_mae"] == round(abs(1 / 3 - 1 / 4) / 2, 3)
    assert agr["green_pearson"] is None  # too few cases


def test_provider_errors_are_recorded_and_output_marks_synthetic() -> None:
    s = load_reference_set(EXAMPLE)
    run = run_reference_eval(s, FakeJudge(LLMTimeoutError(), {"bad": 1}), mode="given")
    assert [c.ok for c in run.cases] == [False, False]
    assert run.cases[0].error.startswith("timeout")
    md = render_markdown([run], s)
    assert "Sentetik set" in md and "⚠️ hata" in md
    payload = results_payload([run], s)
    assert payload["kind"] == "reference" and payload["synthetic"] is True


def test_cohen_kappa() -> None:
    assert cohen_kappa([True, False, True, False], [True, False, True, False]) == 1.0
    assert cohen_kappa([True, True], [True, True]) is None
    assert cohen_kappa([True, False, True, False], [False, True, False, True]) == -1.0


# ── API ──


def test_reference_endpoint_and_llm_eval_ignores_prefixed_files(tmp_path: Path, monkeypatch) -> None:
    import app.api.llm_feedback as api
    from tests.test_llm_feedback import _client

    client = _client(tmp_path, allow_insecure_demo=True)
    results = tmp_path / "results"
    results.mkdir()
    monkeypatch.setattr(api, "EVAL_RESULTS_DIR", results)
    runs = tmp_path / "vrm_runs"
    monkeypatch.setattr(api, "REFERENCE_RUNS_DIR", runs)
    assert client.get("/api/v1/llm/eval/reference/latest").status_code == 204  # nothing measured yet

    (results / "20260102-000000.json").write_text(json.dumps({"set": "llm", "runs": []}))
    # "rag-…" / "ref-…" / "cls-…" sort after the timestamps; /eval/latest must not pick them
    for prefix in ("cls", "rag", "ref"):
        case = {"case_id": "c", "errors": [{"explanation": "quote"}], "matched_findings": ["x"]}
        (results / f"{prefix}-20261201-000000.json").write_text(
            json.dumps({"set": prefix, "runs": [{"label": "m", "cases": [case]}]})
        )
    assert client.get("/api/v1/llm/eval/latest").json()["set"] == "llm"

    ref = client.get("/api/v1/llm/eval/reference/latest").json()
    assert ref["set"] == "ref" and ref["file"] == "ref-20261201-000000.json"
    assert ref["runs"][0]["cases"][0] == {"case_id": "c"}

    # Real-case runs live in the git-ignored folder; the newest file wins across both.
    runs.mkdir()
    (runs / "ref-20261203-120000.json").write_text(json.dumps({"set": "vrm", "runs": []}))
    assert client.get("/api/v1/llm/eval/reference/latest").json()["set"] == "vrm"


# ── de-identification check ──


def test_tc_kimlik_checksum() -> None:
    assert is_tc_kimlik("10000000146")
    assert not is_tc_kimlik("10000000147")
    assert not is_tc_kimlik("01234567890")


def test_text_check_flags_contacts_ids_and_chips_without_echoing_them() -> None:
    text = "Sahip: ali@example.com, 0532 123 45 67, TC 10000000146, çip 900123456789012. Sipariş 12345678901."
    found = check_text(text, "r.txt")
    kinds = [(f.level, f.kind) for f in found]
    assert ("error", "email") in kinds and ("error", "phone") in kinds and ("error", "tc_kimlik") in kinds
    assert ("warning", "microchip_like_number") in kinds
    assert sum(k == "tc_kimlik" for _, k in kinds) == 1  # non-checksum 11 digits not flagged
    assert not any("example.com" in f.detail or "10000000146" in f.detail for f in found)


def _dicom(**tags: Any) -> bytes:
    from pydicom.dataset import Dataset, FileDataset
    from pydicom.uid import ExplicitVRLittleEndian, generate_uid

    meta = Dataset()
    meta.MediaStorageSOPClassUID = "1.2.840.10008.5.1.4.1.1.4"
    meta.MediaStorageSOPInstanceUID = generate_uid()
    meta.TransferSyntaxUID = ExplicitVRLittleEndian
    ds = FileDataset("x", {}, file_meta=meta, preamble=b"\x00" * 128)
    ds.SOPClassUID = meta.MediaStorageSOPClassUID
    ds.SOPInstanceUID = meta.MediaStorageSOPInstanceUID
    ds.Modality = "MR"
    ds.SpecificCharacterSet = "ISO_IR 192"  # UTF-8: Turkish names
    for k, v in tags.items():
        setattr(ds, k, v)
    buf = BytesIO()
    ds.save_as(buf, enforce_file_format=True)
    return buf.getvalue()


def test_tree_check_flags_identity_tags_but_accepts_scrub_placeholders(tmp_path: Path) -> None:
    (tmp_path / "case1").mkdir()
    (tmp_path / "case1" / "IM0001").write_bytes(
        _dicom(PatientName="Karabaş", ResponsiblePerson="Ayşe Yılmaz", BurnedInAnnotation="YES")
    )
    (tmp_path / "case2.dcm").write_bytes(_dicom(PatientName="ANONYMIZED", PatientID="ANON"))
    (tmp_path / "case2_report.txt").write_text("Bulgu yok.", encoding="utf-8")

    found = check_tree(tmp_path)
    by_file = {f.path.replace("\\", "/") for f in found}
    assert by_file == {"case1/IM0001"}
    kinds = {f.detail.split(" =")[0] for f in found if f.kind == "identity_tag"}
    assert kinds == {"PatientName", "ResponsiblePerson"}
    assert any(f.kind == "burned_in_annotation" for f in found)
    assert not any("Karabaş" in f.detail for f in found)
