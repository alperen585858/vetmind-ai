"""Grounding false alarms and misses seen on real brain MR drafts from a local model."""

from __future__ import annotations

import json
from pathlib import Path

import httpx
import pytest

from app.evaluation.reference_eval import load_reference_set, to_pipeline_inputs
from app.llm.chat_providers import OpenAICompatibleProvider, _larger_output_budget
from app.llm.gateway import LLMGateway
from app.llm.grounding import check_grounding, uncited_claims
from app.llm.interfaces import LLMMalformedResponseError
from app.llm.prompts import build_system_prompt
from tests.test_llm_chat_providers import _report_json, _request
from tests.test_llm_eval import GOOD, _provider
from tests.test_llm_grounding import _report

EXAMPLE = Path(__file__).resolve().parents[1] / "eval" / "reference_eval_set.example.json"


@pytest.mark.parametrize(
    "impression",
    [
        "Asimetri ödemle uyumlu olabilir; ancak yalnız incelenen kesitler değerlendirildiği için tanı kesinleşmemiştir [F1].",
        "Bu bulgularla tanı doğrulanamaz; biyopsi önerilir [F1].",
        "Tanı doğrulanmamıştır, kontrastlı seriler gereklidir [F1].",
    ],
)
def test_negated_confirmation_is_not_an_overclaim(impression: str) -> None:
    r = _report("- Lateral ventriküllerde hafif asimetri izleniyor [F1].\n- Ödem olası [F2].", impression)
    assert not [w for w in check_grounding(r) if "confirmed diagnosis" in w]


@pytest.mark.parametrize("verb", ["kesinleşmiştir", "doğrulanmıştır", "doğrulanmaktadır"])
def test_positive_confirmation_is_still_flagged(verb: str) -> None:
    r = _report("- Lateral ventriküllerde asimetri izleniyor [F1].\n- Ödem olası [F2].", f"Tanı {verb} [F1].")
    assert any("confirmed diagnosis" in w for w in check_grounding(r))


def test_abbreviations_and_ordinals_do_not_split_a_cited_sentence() -> None:
    text = (
        "DWI/ADC sekanslarında görülen sinyal heterojenitesi difüzyon kısıtlılığı (örn. iskemik lezyon) "
        "veya artefakt ile uyumlu olabilir [F1]. Asimetri vs. simetri bildirimleri çelişkilidir [F2]. "
        "Koronal kesitlerde (IMG-3) 3. ve 4. ventrikül alanları normal boyutlardadır [F1]."
    )
    assert uncited_claims(text) == []
    # a real sentence break before a capital letter still splits
    assert uncited_claims("Lateral ventriküller asimetriktir [F1]. Beyin sapında belirgin hiperintensite var.") == [
        "Beyin sapında belirgin hiperintensite var."
    ]


def _with_alerts(alerts: list[str] | None, findings: str):
    r = _report(findings, "Asimetri olası [F1, F2].")
    r.generation.safety_alerts = alerts
    return r


def test_safety_alert_the_model_wrote_on_its_own_is_flagged() -> None:
    invented = "Güvenlik uyarısı: Klinik öykü, ırk ve yaş bilgisi eksiktir.\n- Asimetri izleniyor [F1].\n- Ödem [F2]."
    assert any("no DICOM header check raised one" in w for w in check_grounding(_with_alerts([], invented)))
    # alerts that came from the header checks, and older drafts that did not record them, are fine
    given = ["DICOM kaydındaki hasta kilosu (60 kg) bildirilen kiloyla (2,5 kg) uyuşmuyor."]
    assert not any("no DICOM header check" in w for w in check_grounding(_with_alerts(given, invented)))
    assert not any("no DICOM header check" in w for w in check_grounding(_with_alerts(None, invented)))
    plain = "- Asimetri izleniyor [F1].\n- Ödem [F2]."
    assert not any("no DICOM header check" in w for w in check_grounding(_with_alerts([], plain)))


def test_gateway_records_the_alerts_the_writer_was_given() -> None:
    case, findings = to_pipeline_inputs(load_reference_set(EXAMPLE).cases[0])
    findings = findings.model_copy(update={"warnings": ["Güvenlik: DICOM kilosu uyuşmuyor.", "Sınırlama: x"]})
    report = LLMGateway(_provider(GOOD)).generate_draft(case, findings)
    assert report.generation.safety_alerts == ["DICOM kilosu uyuşmuyor."]
    clean = LLMGateway(_provider(GOOD)).generate_draft(*to_pipeline_inputs(load_reference_set(EXAMPLE).cases[0]))
    assert clean.generation.safety_alerts == []


def test_prompt_forbids_self_made_safety_alerts() -> None:
    assert "never raise a safety alert of your own" in build_system_prompt("tr", "vetmind-report-v5")


def _length_then(finish_second: str, sent: list[int]) -> httpx.MockTransport:
    def handler(req: httpx.Request) -> httpx.Response:
        body = json.loads(req.content)
        sent.append(body["max_tokens"])
        cut = len(sent) == 1 or finish_second == "length"
        content = '{"technique": "Kö' if cut else json.dumps(_report_json(_request()[0].generation))
        return httpx.Response(
            200, json={"choices": [{"message": {"content": content}, "finish_reason": "length" if cut else "stop"}]}
        )

    return httpx.MockTransport(handler)


def test_cut_off_report_is_retried_once_with_a_bigger_budget() -> None:
    sent: list[int] = []
    provider = OpenAICompatibleProvider(
        model_id="qwen", base_url="http://localhost:11434/v1", provider_id="ollama", json_mode="object",
        max_tokens=2048, context_tokens=16384, transport=_length_then("stop", sent),
    )
    provider.generate(_request()[0])
    assert sent[:2] == [2048, 4096]
    assert all(n == 2048 for n in sent[2:])  # later calls (e.g. differentials) start from the setting


def test_cut_off_twice_still_fails_with_the_budget_named() -> None:
    sent: list[int] = []
    provider = OpenAICompatibleProvider(
        model_id="qwen", base_url="http://localhost:11434/v1", provider_id="ollama", json_mode="object",
        max_tokens=2048, transport=_length_then("length", sent),
    )
    with pytest.raises(LLMMalformedResponseError, match="at 4096 tokens"):
        provider.generate(_request()[0])
    assert sent == [2048, 4096]


def test_retry_budget_respects_the_context_window() -> None:
    assert _larger_output_budget(2048, 10_000, 16384) == 4096
    assert _larger_output_budget(2048, 13_000, 16384) == 3384  # only what is left after the prompt
    assert _larger_output_budget(2048, 14_500, 16384) is None  # no room: fail, do not drop the prompt
    assert _larger_output_budget(6000, 100, None) == 8192  # capped
    assert _larger_output_budget(8192, 100, None) is None
