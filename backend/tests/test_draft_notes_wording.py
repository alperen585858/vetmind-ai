"""Notes the program writes itself reach the reader in words, not in codes."""

import re
from types import SimpleNamespace

import pytest

from app.llm.gateway import LLMGateway, build_generation_input
from app.llm.mock_provider import MockLLMProvider
from app.llm.prompts import build_aliases
from app.llm.structured_output import auto_findings_text, is_placeholder_text
from app.models.empty_answer_notes import in_report_language
from app.models.mock_vision import MockBrainMriModel
from app.models.vlm_findings_mapper import VlmFindingsMapperMixin
from tests.test_llm_chat_providers import _case

CODES = re.compile(r"\b(BRAIN|VLM|allowlist|UNSPECIFIED)\b|findings\[\]")


class _Mapper(VlmFindingsMapperMixin):
    model_id = "m"
    version = "1"

    def _processing_meta(self, sent: list) -> dict[str, str]:
        return {}


def test_a_draft_after_an_empty_model_answer_has_no_codes(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(_Mapper, "_evidence_list_for_synth", lambda *_: [])
    case = _case()
    base = MockBrainMriModel().analyze(case).model_copy(update={"findings": [], "warnings": []})
    sent = [SimpleNamespace(is_localizer=False)] * 5
    findings = _Mapper()._synthesize_observations(case, base, sent=sent, parsed={})  # type: ignore[arg-type]
    gen = build_generation_input(case, findings, language="tr")
    listed = auto_findings_text(gen, build_aliases(gen), "tr")
    draft = LLMGateway(MockLLMProvider()).generate_draft(case, findings)
    for text in (listed, draft.findings.text, *findings.warnings, *(f.uncertainty_note or "" for f in findings.findings)):
        assert not CODES.search(text), text
    assert "Beyin: " in listed and "uzman radyolog" in listed


def test_the_old_wording_of_a_blank_section_is_still_recognised() -> None:
    assert is_placeholder_text(
        "Otomatik görüntü analizi raporlanabilir yapılandırılmış bulgu sunmadı. "
        "Bu, çalışmanın normal olduğu anlamına gelmez."
    )


def test_the_notes_are_english_in_an_english_report(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(_Mapper, "_evidence_list_for_synth", lambda *_: [])
    case = _case()
    base = MockBrainMriModel().analyze(case).model_copy(update={"findings": [], "warnings": []})
    sent = [SimpleNamespace(is_localizer=i == 0) for i in range(5)]
    findings = _Mapper()._synthesize_observations(case, base, sent=sent, parsed={})  # type: ignore[arg-type]
    gen = build_generation_input(case, findings, language="en")
    listed = auto_findings_text(gen, build_aliases(gen), "en")
    assert not re.search(r"[çğıöşüÇĞİÖŞÜ]", listed + "".join(f.uncertainty_note or "" for f in gen.findings)), listed
    assert "5 images (1 of them localizers)" in listed and "radiologist must review" in listed


def test_a_model_sentence_is_not_translated() -> None:
    assert in_report_language("Sol lateral ventrikül geniş.", "en") == "Sol lateral ventrikül geniş."
