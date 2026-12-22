"""Automatic self-check of a fresh draft, and the instructions for one revision round.

The validator's grounding and consistency checks only warn the radiologist. Most of what they
find on a small local model (an invented disc compression, "asymmetric" and "symmetric" in one
report, a predicted exam result, an uncited diagnosis) the writer can fix itself when told
exactly which sentence is wrong. ``LLMGateway`` sends one revision request built from
``draft_issues`` and keeps the revised draft only if it has fewer issues; whatever remains still
reaches the radiologist as warnings.

Only issues a rewrite can fix are listed. Uncited sentences are left to the radiologist: asking
for markers tends to produce citations of the wrong finding.
"""

from __future__ import annotations

from dataclasses import dataclass

from app.llm.consistency import (
    certainty_upgrades,
    clinical_predictions,
    english_sentences,
    level_mismatches,
    patient_mismatches,
    side_mismatches,
    size_mismatches,
    symmetry_contradictions,
    unsupported_compression,
    unsupported_normals,
)
from app.llm.grounding import SECTIONS, _short, analyze_grounding
from app.llm.structured_output import viewer_details
from app.schemas.findings import StructuredFindings
from app.schemas.report import DraftReport

MAX_LISTED = 12


@dataclass(frozen=True)
class DraftIssue:
    kind: str  # english | patient | side | level | size | compression | contradiction | clinical_prediction | overclaim | invented_safety
    #            | unknown_reference | omitted_finding | unsupported_normal | certainty | technical_detail
    instruction: str  # English, for the writer; quoted sentences stay in the draft's language


def draft_issues(
    report: DraftReport, findings: StructuredFindings | None, case: object | None = None
) -> list[DraftIssue]:
    """Fixable problems of a prompt-generated draft (empty for template drafts)."""
    if not report.generation.prompt_version:
        return []
    issues: list[DraftIssue] = []
    if case is not None:
        for section, sentence, kind, record in patient_mismatches(report, case):
            issues.append(DraftIssue(
                "patient",
                f'{section}: "{_short(sentence, 160)}" gives another {kind} than the case record: the patient is '
                f"{'a ' if kind == 'species' else ''}{record}. Correct it.",
            ))
    if findings is not None:
        for section, sentence, said, theirs in side_mismatches(report, findings):
            issues.append(DraftIssue(
                "side",
                f'{section}: "{_short(sentence, 160)}" says {said}, but the finding it cites is on the {theirs} '
                "side. Use the side the finding gives.",
            ))
        for section, sentence, level, known in level_mismatches(report, findings):
            issues.append(DraftIssue(
                "level",
                f'{section}: "{_short(sentence, 160)}" names level {level}, but the findings report {known}. '
                "Use the level the finding gives.",
            ))
        for section, sentence, size, known in size_mismatches(report, findings):
            issues.append(DraftIssue(
                "size",
                f'{section}: "{_short(sentence, 160)}" gives {size}, but the findings measure {known}. '
                "Use the finding's measurement.",
            ))
        for section, sentence in unsupported_normals(report, findings):
            issues.append(DraftIssue(
                "unsupported_normal",
                f'{section}: "{_short(sentence, 160)}" calls a structure normal that the checklist did not review. '
                "Remove that statement, or write that the structure could not be assessed. If the sentence reports "
                "an abnormality, keep it unchanged.",
            ))
        for section, sentence in certainty_upgrades(report, findings):
            issues.append(DraftIssue(
                "certainty",
                f'{section}: "{_short(sentence, 160)}" states as fact a finding that is only suspected or possible. '
                'Hedge it as the finding does ("... şüphesi", "... olası").',
            ))
        for section, sentence in unsupported_compression(report, findings):
            issues.append(DraftIssue(
                "compression",
                f'{section}: "{_short(sentence, 160)}" reports a disc herniation or cord compression, but no '
                "imaging finding describes one. Remove it; state compression only where a finding reports it.",
            ))
    for structure, asym, sym in symmetry_contradictions(report):
        issues.append(DraftIssue(
            "contradiction",
            f'The {structure} are called asymmetric ("{_short(asym, 120)}") and symmetric '
            f'("{_short(sym, 120)}"). Keep the one the findings support and remove the other.',
        ))
    for section, sentence in english_sentences(report):
        issues.append(DraftIssue(
            "english",
            f'{section}: "{_short(sentence, 160)}" is in English. Write it in Turkish, keeping its markers.',
        ))
    for section, sentence in clinical_predictions(report):
        issues.append(DraftIssue(
            "clinical_prediction",
            f'{section}: "{_short(sentence, 160)}" predicts a neurological exam result or prognosis that '
            "imaging cannot show and the history does not give. Remove it, or turn it into a recommendation "
            '(e.g. "derin ağrı algısı nörolojik muayene ile değerlendirilmelidir").',
        ))

    for section in SECTIONS:
        for line in viewer_details(getattr(report, section).text):
            issues.append(DraftIssue(
                "technical_detail",
                f'{section}: "{_short(line, 160)}" has image positions or scanner settings (series / slice number, '
                "field strength, TR/TE). Remove only those and keep the rest.",
            ))

    stats = analyze_grounding(report)
    for section, label, text in stats.overclaims:
        issues.append(DraftIssue(
            "overclaim",
            f'{section}: "{text}" is a {label} statement. Rewrite it hedged ("ile uyumlu olabilir", '
            '"ekarte edilemez").',
        ))
    for section in stats.invented_safety:
        issues.append(DraftIssue(
            "invented_safety",
            f"{section}: has a safety-alert line, but no DICOM header check raised an alert. Remove that line.",
        ))
    for section in [*SECTIONS, "differentials"]:
        unknown = stats.unknown_refs.get(section)
        if unknown:
            issues.append(DraftIssue(
                "unknown_reference",
                f"{section}: cites {', '.join(unknown)}, which were not given. Use only the given [F#]/[S#] markers.",
            ))
    if findings is not None and stats.omitted_findings:
        by_id = {f.finding_id: f for f in findings.findings}
        for alias in stats.omitted_findings:
            f = by_id.get(report.citation_map.get(alias, ""))
            what = f'"{_short(f.description, 120)}" ({f.anatomical_location})' if f else ""
            issues.append(DraftIssue(
                "omitted_finding",
                f"Imaging finding [{alias}] {what} is not mentioned. Describe it in findings with its marker.",
            ))
    return issues[:MAX_LISTED]


def revision_note(issues: list[DraftIssue]) -> str:
    """The request sent to the writer for the automatic revision round."""
    lines = "\n".join(f"{i}. {issue.instruction}" for i, issue in enumerate(issues, 1))
    return (
        "An automatic check of your draft found these problems. Fix exactly these; keep every other "
        "sentence, marker and section as it is.\n" + lines
    )


def drops_a_finding(first: DraftReport, revised: DraftReport) -> bool:
    """The revision no longer mentions an imaging finding the first draft described."""

    def omitted(report: DraftReport) -> set[str]:
        return {report.citation_map.get(a, a) for a in analyze_grounding(report).omitted_findings}

    return bool(omitted(revised) - omitted(first))


def issue_score(issues: list[DraftIssue]) -> int:
    """Lower is better; statements a radiologist could act on wrongly weigh more than omissions."""
    weights = {
        "patient": 3, "side": 3, "level": 3, "compression": 3, "contradiction": 3,
        "unsupported_normal": 3, "certainty": 2, "size": 2, "clinical_prediction": 2, "overclaim": 2,
    }
    return sum(weights.get(i.kind, 1) for i in issues)
