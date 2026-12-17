"""Training-marked approved reports become style examples for other patients' drafts."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone

from app.llm.interfaces import LLMGenerationInput
from app.llm.prompts import build_aliases, build_user_prompt
from app.llm.style_examples import select_style_examples
from app.schemas.case import CaseRecord
from app.schemas.enums import AnatomicalRegion, Modality, ModelExecutionStatus, Species
from app.schemas.report import DraftReport, GenerationMetadata, ReportSection, ReportStatus

NOW = datetime(2026, 12, 1, tzinfo=timezone.utc)


def _report(case_id: str, findings: str, status: ReportStatus = ReportStatus.APPROVED) -> DraftReport:
    return DraftReport(
        report_id=f"rpt-{case_id}",
        case_id=case_id,
        status=status,
        version=1,
        generation=GenerationMetadata(provider_id="t", model_id="t", model_version="0", prompt_version="v"),
        technique=ReportSection(text="Teknik."),
        findings=ReportSection(text=findings),
        impression=ReportSection(text="- Sonuç maddesi."),
        recommendations=ReportSection(text="Öneri."),
    )


def _case(cid: str, name: str, *, opt_in=True, region=AnatomicalRegion.THORACOLUMBAR, species=Species.CANINE,
          status=ReportStatus.APPROVED, marked=0) -> CaseRecord:
    return CaseRecord(
        case_id=cid,
        patient_name=name,
        species=species,
        modality=Modality.MR,
        anatomical_region=region,
        training_opt_in=opt_in,
        training_marked_at=NOW - timedelta(days=marked),
        draft_report=_report(cid, f"OMURİLİK:\nOmurilik: {name} hastasında bulgu."),
    )


def test_only_marked_approved_same_region_other_patients() -> None:
    target = _case("case-new", "Mia", opt_in=False)
    pool = [
        _case("case-a", "Karabaş", marked=3),
        _case("case-b", "Boncuk", marked=1),  # newest marked → chosen
        _case("case-c", "Pamuk", opt_in=False),  # not marked
        _case("case-d", "Duman", region=AnatomicalRegion.BRAIN),  # other region
        _case("case-e", "Mia"),  # same patient (name + breed)
        target,
    ]
    pool[1].draft_report = _report("case-b", "Omurilik: Boncuk hastasında T12 bulgusu.")
    out = select_style_examples(pool, target)
    assert [cid for cid, _ in out] == ["case-b"]
    text = out[0][1]
    assert "[HASTA]" in text and "Boncuk" not in text  # patient name redacted
    assert "findings:" in text and "impression:" in text and "Teknik." not in text


def test_unapproved_reports_never_used() -> None:
    target = _case("case-new", "Mia", opt_in=False)
    draft_only = _case("case-x", "Zeytin", status=ReportStatus.APPROVED)
    draft_only.draft_report = _report("case-x", "Taslak.", status=ReportStatus.DRAFT)
    assert select_style_examples([draft_only], target) == []


def test_prompt_block_says_style_only() -> None:
    gen = LLMGenerationInput(
        case_id="c1", species=Species.CANINE, modality=Modality.MR,
        anatomical_region=AnatomicalRegion.THORACOLUMBAR, execution_status=ModelExecutionStatus.SUCCESS,
        style_examples=["findings:\nOmurilik: örnek."],
    )
    text = build_user_prompt(gen, build_aliases(gen))
    assert "EXPERT REPORT EXAMPLES" in text and "NEVER copy their findings" in text
    assert "<example_report>" in text and text.index("<example_report>") < text.index("TASK")
    plain = build_user_prompt(gen.model_copy(update={"style_examples": []}), build_aliases(gen))
    assert "EXPERT REPORT EXAMPLES" not in plain


def test_candidates_are_read_with_a_query_not_every_case() -> None:
    from app.llm.style_examples import style_example_candidates
    from app.schemas.enums import CaseLifecycleStatus
    from app.services.repository import InMemoryCaseRepository

    repo = InMemoryCaseRepository()
    approved = _case("case-a", "Karabaş")
    approved.status = CaseLifecycleStatus.APPROVED
    pending = _case("case-b", "Boncuk")  # report approved but the case is still under review
    ct = _case("case-c", "Pamuk")
    ct.status = CaseLifecycleStatus.APPROVED
    ct.modality = Modality.CT
    for c in (approved, pending, ct):
        repo.save_case(c)

    def no_full_scan():  # noqa: ANN202
        raise AssertionError("style examples must not load every case")

    repo.list_cases = no_full_scan  # type: ignore[method-assign]
    target = _case("case-new", "Mia", opt_in=False)
    assert [c.case_id for c in style_example_candidates(repo, target)] == ["case-a"]


def test_another_clinics_report_is_never_a_style_example() -> None:
    """A clinic's reports go to its own drafts only, never into another clinic's prompt."""
    target = _case("case-new", "Mia", opt_in=False)
    target.clinic_id = "clinic-a"
    own = _case("case-own", "Karabaş", marked=5)
    own.clinic_id = "clinic-a"
    other = _case("case-other", "Boncuk", marked=0)  # newer, but another clinic
    other.clinic_id = "clinic-b"
    assert [cid for cid, _ in select_style_examples([own, other, target], target)] == ["case-own"]
    assert select_style_examples([other, target], target) == []


def test_candidate_query_is_scoped_to_the_clinic() -> None:
    from app.llm.style_examples import style_example_candidates

    seen = []

    class Repo:
        def query_cases(self, query):  # noqa: ANN001
            seen.append(query)
            return []

    target = _case("case-new", "Mia", opt_in=False)
    target.clinic_id = "clinic-a"
    style_example_candidates(Repo(), target)
    assert seen[0].clinic_ids == frozenset({"clinic-a"})
