"""The source of a wrong side, level or severity, and one mistake listed twice (#459). Made-up sentences."""

from __future__ import annotations

from typing import Any

import pytest

from app.evaluation.error_source import CandidateFinding, find_sources
from app.evaluation.quotes import find_quote
from app.evaluation.reference_eval import JudgeError, Judgement, judge_case, render_markdown, results_payload
from app.evaluation.repeated_errors import merge_repeated
from app.llm.interfaces import LLMTimeoutError
from tests.test_error_source import _scored
from tests.test_pipeline_cases import _set
from tests.test_reference_eval import FakeJudge

REFERENCE = "Sol frontal lobda kitle izleniyor. C5-C6 düzeyinde hafif kord basısı. Menenjiyom şüphesi vardır."
DRAFT = "Sağ frontal lobda kitle şüphesi [F1]. C3–C4 düzeyinde şiddetli kord basısı. Menenjiyom mevcuttur."


def _finding(description: str, laterality: str = "", status: str = "suspected") -> CandidateFinding:
    return CandidateFinding(finding_id="x-1", description=description, laterality=laterality, status=status)


def _source(category: str, finding: CandidateFinding, reference: str, candidate: str, listed: str) -> tuple[str, str | None]:
    judge = FakeJudge({"reference": reference, "candidate": candidate, "list": listed})
    (out,) = find_sources(judge, [finding], [JudgeError(category, True, "x")], reference=REFERENCE, candidate=DRAFT)
    return out


@pytest.mark.parametrize(
    ("category", "finding", "quotes", "source"),
    [
        # side: from the finding's own field, also when the judge copies the line number along
        ("wrong_location", _finding("Kitle.", "RIGHT"), ("Sol frontal lobda kitle", "Sağ frontal lobda kitle", "1. Kitle. (RIGHT"), "reading"),
        ("wrong_location", _finding("Kitle.", "LEFT"), ("Sol frontal lobda kitle", "Sağ frontal lobda kitle", "Kitle. (LEFT"), "writing"),
        ("wrong_location", _finding("Kitle."), ("Sol frontal lobda kitle", "Sağ frontal lobda kitle", "Kitle. (suspected"), "unclear"),
        # level, whatever the dash
        ("wrong_location", _finding("C3-C4 kord basısı"), ("C5-C6 düzeyinde hafif kord basısı", "C3-C4 düzeyinde şiddetli", "C3–C4 kord"), "reading"),
        ("wrong_location", _finding("C5–C6 kord basısı"), ("C5-C6 düzeyinde hafif kord basısı", "C3-C4 düzeyinde şiddetli", "C5-C6 kord"), "writing"),
        ("wrong_location", _finding("T13-L1 kord basısı"), ("C5-C6 düzeyinde hafif kord basısı", "C3-C4 düzeyinde şiddetli", "T13-L1 kord"), "unclear"),
        # grade
        ("wrong_severity", _finding("Şiddetli kord basısı"), ("hafif kord basısı", "şiddetli kord basısı", "Şiddetli kord"), "reading"),
        ("wrong_severity", _finding("Hafif kord basısı"), ("hafif kord basısı", "şiddetli kord basısı", "Hafif kord"), "writing"),
        # certainty: the draft states as fact what the reading only suspected
        ("wrong_severity", _finding("Menenjiyom."), ("Menenjiyom şüphesi vardır", "Menenjiyom mevcuttur", "Menenjiyom. (suspected"), "writing"),
        # the quoted words agree with the expert: there is nothing to compare
        ("wrong_location", _finding("Kitle.", "RIGHT"), ("frontal lobda kitle", "frontal lobda kitle", "Kitle. (RIGHT"), "unclear"),
    ],
)
def test_values_decide_the_source(category: str, finding: CandidateFinding, quotes: tuple[str, str, str], source: str) -> None:
    assert _source(category, finding, *quotes) == (source, "x-1")


@pytest.mark.parametrize(
    "answer",
    [
        {"reference": "sol böbrekte taş", "candidate": "Sağ frontal lobda kitle", "list": "Kitle. (RIGHT"},  # nowhere
        {"reference": "Sol frontal lobda kitle", "candidate": "Sağ frontal lobda kitle", "list": ""},  # not read
        {"reference": "Sol", "candidate": "Sağ", "list": "Kitle. (RIGHT"},
        {"reference": "Sol frontal lobda kitle"},
        LLMTimeoutError(),
    ],
)
def test_an_answer_that_cannot_be_used_blames_nobody(answer: Any) -> None:
    errors = [JudgeError("wrong_location", True, "x")]
    got = find_sources(FakeJudge(answer), [_finding("Kitle.", "RIGHT")], errors, reference=REFERENCE, candidate=DRAFT)
    assert got == [("unclear", None)]


def test_a_hedge_left_out_of_the_quote_is_not_read_as_a_fact() -> None:
    # "Menenjiyom" alone is quoted; its sentence says "şüphesi".
    got = _source("wrong_severity", _finding("Menenjiyom."), "Menenjiyom", "Menenjiyom mevcuttur", "Menenjiyom. (suspected")
    assert got == ("unclear", "x-1")
    assert find_quote("Menenjiyom", REFERENCE) == ("menenjiyom", "menenjiyom şüphesi vardır")


def _errors() -> list[JudgeError]:
    return [
        JudgeError("false_finding", True, "sağda kitle uydurma"),
        JudgeError("false_finding", False, "ödem uydurma"),
        JudgeError("wrong_location", False, "kitle solda değil sağda"),
    ]


def test_a_mistake_listed_twice_counts_once() -> None:
    out = merge_repeated(FakeJudge({"same": 1}, {"same": 0}), _errors())
    assert [(e.category, e.significant) for e in out] == [("false_finding", False), ("wrong_location", True)]
    assert out[1].also_listed_as == [{"category": "false_finding", "significant": True, "explanation": "sağda kitle uydurma"}]


@pytest.mark.parametrize("answer", [LLMTimeoutError(), {}, {"same": 7}, {"same": True}, {"same": "1"}, "junk"])
def test_without_a_usable_answer_every_error_stays(answer: Any) -> None:
    assert merge_repeated(FakeJudge(answer, answer), _errors()) == _errors()


def test_no_question_without_a_location_or_severity_error() -> None:
    errors = _errors()[:2]
    assert merge_repeated(None, errors) == errors


def test_the_score_and_the_report_count_the_mistake_once() -> None:
    listed = {
        "matched_findings": ["kitle"],
        "errors": [
            {"category": "false_finding", "significant": True, "explanation": "sağda kitle uydurma"},
            {"category": "wrong_location", "significant": True, "explanation": "kitle solda değil sağda"},
        ],
    }
    case = _set().cases[0]
    judgement, _, _ = judge_case(FakeJudge(listed, {"same": 1}), case, case.reference_report)
    assert judgement == Judgement(matched=1, significant={"wrong_location": 1}) and judgement.green == 0.5

    run, judge, ref = _scored([], listed, {"same": 1})
    assert run.cases[0].n_repeated == 1 and run.summary()["repeated_errors"] == 1 and not judge.answers
    assert "aynı yanlış için ikinci kez yazdığı 1 madde sayılmadı" in render_markdown([run], ref)
    assert results_payload([run], ref)["runs"][0]["cases"][0]["errors"][0]["also_listed_as"]
