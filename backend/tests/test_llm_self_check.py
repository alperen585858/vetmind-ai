"""Automatic self-check revision round (app/llm/self_check.py, LLMGateway._self_revise)."""

from __future__ import annotations

from app.llm.gateway import LLMGateway
from app.llm.interfaces import LLMProviderError, LLMRequest, LLMResponse
from app.llm.self_check import draft_issues, issue_score, revision_note
from app.models.mock_vision import MockBrainMriModel
from app.schemas.case import CaseRecord
from app.schemas.enums import AnatomicalRegion, MockScenario, Modality, Species
from app.schemas.report import DraftReport
from tests.test_llm_grounding import _report

CASE = CaseRecord(
    case_id="case-1",
    patient_name="Pax",
    species=Species.CANINE,
    modality=Modality.MR,
    anatomical_region=AnatomicalRegion.BRAIN,
    scenario=MockScenario.BRAIN_MRI_SUSPECTED,
)
FINDINGS = MockBrainMriModel().analyze(CASE)
ALIASES = {f"F{i}": f.finding_id for i, f in enumerate(FINDINGS.findings, 1)}
ALL = ", ".join(ALIASES)

CONTRADICTING = _report(
    f"- Sol lateral ventrikülde belirgin asimetri şüphesi izlenmektedir [{ALL}].",
    "Lateral ventriküller simetrik görünmektedir [F1].",
    citation_map=ALIASES,
)
FIXED = _report(
    f"- Sol lateral ventrikülde belirgin asimetri şüphesi izlenmektedir [{ALL}].",
    "Asimetrik ventrikülomegali ile uyumlu olabilir [F1].",
    citation_map=ALIASES,
)
WORSE = _report(
    f"- Sol lateral ventrikülde belirgin asimetri şüphesi izlenmektedir [{ALL}].",
    "Lateral ventriküller simetriktir; kesin tanı meningiomdur [F1].",
    citation_map=ALIASES,
)


class ScriptedProvider:
    """Returns the given drafts in order (or raises a given error) and records the requests."""

    provider_id = "fake"
    model_id = "fake-model"
    model_version = "1"

    def __init__(self, *drafts: DraftReport | Exception) -> None:
        self._drafts = list(drafts)
        self.requests: list[LLMRequest] = []

    def generate(self, request: LLMRequest) -> LLMResponse:
        self.requests.append(request)
        draft = self._drafts.pop(0)
        if isinstance(draft, Exception):
            raise draft
        return LLMResponse(provider_id="fake", model_id="fake-model", model_version="1",
                           report=draft.model_copy(deep=True))


def test_clean_draft_makes_no_extra_call() -> None:
    provider = ScriptedProvider(FIXED)
    report = LLMGateway(provider).generate_draft(CASE, FINDINGS)
    assert len(provider.requests) == 1
    assert report.generation.auto_revision is None


def test_contradiction_is_sent_back_once_and_the_fixed_draft_is_kept() -> None:
    provider = ScriptedProvider(CONTRADICTING, FIXED)
    report = LLMGateway(provider).generate_draft(CASE, FINDINGS)
    assert len(provider.requests) == 2
    revision = provider.requests[1].revision
    assert revision is not None and revision.source == "automatic"
    assert "asymmetric" in revision.expert_note and "simetrik görünmektedir" in revision.expert_note
    assert "Pax" not in str(revision.previous_sections)  # redacted like an expert revision
    assert report.impression.text == FIXED.impression.text
    assert report.generation.auto_revision.kept == "revised"
    assert report.generation.auto_revision.issues_before == ["contradiction"]
    assert report.generation.auto_revision.issues_after == []
    assert "auto_revision" in report.generation.pipeline_steps


def test_a_revision_that_is_no_better_keeps_the_first_draft() -> None:
    provider = ScriptedProvider(CONTRADICTING, WORSE)
    report = LLMGateway(provider).generate_draft(CASE, FINDINGS)
    assert report.impression.text == CONTRADICTING.impression.text
    assert report.generation.auto_revision.kept == "original"
    assert "overclaim" in report.generation.auto_revision.issues_after


def test_a_revision_that_drops_a_finding_is_refused_even_when_it_scores_better() -> None:
    first = _report(
        f"- Ventrikül asimetrisi şüphesi izlenmektedir [{ALL}].\nOmurilik olağandır.",
        "Klinikle birlikte değerlendirilmelidir.",
        citation_map=ALIASES,
    )
    dropped = _report("Tetkik değerlendirildi.", "Klinikle birlikte değerlendirilmelidir.", citation_map=ALIASES)
    assert issue_score(draft_issues(dropped, FINDINGS)) < issue_score(draft_issues(first, FINDINGS))
    report = LLMGateway(ScriptedProvider(first, dropped)).generate_draft(CASE, FINDINGS)
    assert report.findings.text == first.findings.text
    assert report.generation.auto_revision.kept == "original"
    note = revision_note(draft_issues(first, FINDINGS))
    assert "If the sentence reports an abnormality, keep it unchanged" in note


def test_a_failed_revision_call_keeps_the_first_draft() -> None:
    provider = ScriptedProvider(CONTRADICTING, LLMProviderError("timeout"))
    report = LLMGateway(provider).generate_draft(CASE, FINDINGS)
    assert report.impression.text == CONTRADICTING.impression.text
    assert report.generation.auto_revision.kept == "original"
    assert "timeout" in report.generation.auto_revision.error


class SlowSecondCall(ScriptedProvider):
    """The revision call hangs longer than the gateway is willing to wait."""

    def generate(self, request: LLMRequest) -> LLMResponse:
        if self.requests:
            import time

            time.sleep(0.5)
        return super().generate(request)


def test_a_slow_revision_is_abandoned_and_the_first_draft_kept() -> None:
    import time

    provider = SlowSecondCall(CONTRADICTING, FIXED)
    started = time.monotonic()
    report = LLMGateway(provider, auto_revise_timeout_s=0.1).generate_draft(CASE, FINDINGS)
    assert time.monotonic() - started < 0.45  # did not wait for the slow call
    assert report.impression.text == CONTRADICTING.impression.text
    assert report.generation.auto_revision.kept == "original"
    assert "longer than 0.1s" in report.generation.auto_revision.error


def test_switched_off_means_one_call_and_no_record() -> None:
    provider = ScriptedProvider(CONTRADICTING)
    report = LLMGateway(provider, auto_revise=False).generate_draft(CASE, FINDINGS)
    assert len(provider.requests) == 1
    assert report.generation.auto_revision is None


def test_expert_revision_also_gets_the_self_check() -> None:
    provider = ScriptedProvider(CONTRADICTING, FIXED)
    report = LLMGateway(provider).revise_draft(CASE, FINDINGS, FIXED, "Değerlendirmeyi kısalt.")
    assert [r.revision.source for r in provider.requests] == ["expert", "automatic"]
    assert report.generation.auto_revision.kept == "revised"


def test_issue_list_names_the_sentence_and_weighs_dangerous_errors_more() -> None:
    issues = draft_issues(CONTRADICTING, FINDINGS)
    assert [i.kind for i in issues] == ["contradiction"]
    note = revision_note(issues)
    assert note.startswith("An automatic check") and "1. The ventricles" in note
    assert issue_score(issues) > issue_score(draft_issues(FIXED, FINDINGS))


def test_template_drafts_are_never_self_checked() -> None:
    template = CONTRADICTING.model_copy(deep=True)
    template.generation.prompt_version = None
    assert draft_issues(template, FINDINGS) == []


def test_prompt_says_automatic_check_not_radiologist() -> None:
    from app.llm.interfaces import RevisionContext
    from app.llm.prompts import _revision_block

    auto = _revision_block(RevisionContext(previous_sections={"impression": "x"}, expert_note="1. fix", source="automatic"))
    expert = _revision_block(RevisionContext(previous_sections={"impression": "x"}, expert_note="kısalt"))
    assert "AUTOMATIC CHECK" in auto and "radiologist" not in auto and "<check_results>" in auto
    assert "EXPERT REVISION REQUEST" in expert


def test_side_and_level_mixups_are_sent_back_and_weigh_like_compression() -> None:
    from types import SimpleNamespace

    findings = SimpleNamespace(findings=[SimpleNamespace(
        finding_id="find-1", anatomical_location="T13-L1, left",
        description="Ventral extradural disc material compressing the spinal cord.", uncertainty_note=None,
    )])
    report = _report(
        "- T13–L1 seviyesinde sol taraflı disk materyali [F1].",
        "Sağ taraflı L4–L5 disk ekstrüzyonu ile uyumlu olabilir [F1].",
        citation_map={"F1": "find-1"},
    )
    issues = draft_issues(report, findings)
    assert [i.kind for i in issues] == ["side", "level"]
    assert "says right" in issues[0].instruction and "on the left side" in issues[0].instruction
    assert "names level L4–L5" in issues[1].instruction and "T13-L1" in issues[1].instruction
    assert issue_score(issues) == 6


def test_the_gateway_checks_the_patient_record_too() -> None:
    # CASE is a dog: a draft that calls it a cat is sent back with the record's species.
    cat = _report(f"- Sol lateral ventrikülde asimetri [{ALL}].", "Kedide ventrikülomegali ile uyumlu olabilir [F1].",
                  citation_map=ALIASES)
    provider = ScriptedProvider(cat, FIXED)
    report = LLMGateway(provider).generate_draft(CASE, FINDINGS)
    assert report.generation.auto_revision.issues_before == ["patient"]
    assert "the patient is a dog" in provider.requests[1].revision.expert_note
    assert report.generation.auto_revision.kept == "revised"
