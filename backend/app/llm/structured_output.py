"""Parse chat-model output into a validated ``DraftReport``.

The model returns four plain-text sections with inline markers ([F1], [S2]).
Citations are derived from those markers rather than trusted from a separate list,
so what the reviewer reads is exactly what gets checked.
"""

from __future__ import annotations

import json
import re
from collections.abc import Iterable
from typing import Any, Literal, cast
from uuid import uuid4

from pydantic import AliasChoices, BaseModel, ConfigDict, Field, ValidationError, field_validator, model_validator

from app.llm.differential_gate import filter_differentials, is_actionable
from app.llm.http_provider import _report_provenance_from_findings
from app.llm.interfaces import LLMGenerationInput, LLMMalformedResponseError, LLMRequest
from app.llm.json_schema import strict_llm_schema
from app.llm.prompts import CitationAliases
from app.models.vlm_grounding import sanitize_report_prose
from app.schemas.enums import ModelExecutionStatus, ReportStatus
from app.schemas.report import DifferentialDiagnosis, DraftReport, GenerationMetadata, ReportSection

SECTION_KEYS = ("technique", "findings", "impression", "recommendations")

def parse_differentials_payload(payload: str | dict[str, Any]) -> list["DifferentialWire"]:
    """Second-step output: {"differentials": [...]}; bad items are dropped."""
    data = _load_json_object(payload)
    items = data.get("differentials")
    return ReportWire._drop_bad_differentials(items)  # type: ignore[call-arg]


def report_json_schema(with_differentials: bool = True) -> dict[str, Any]:
    """Schema given to the model; generated from ``ReportWire`` (see the end of this module)."""
    if with_differentials:
        return REPORT_JSON_SCHEMA
    props = {k: v for k, v in REPORT_JSON_SCHEMA["properties"].items() if k != "differentials"}
    return {**REPORT_JSON_SCHEMA, "required": list(SECTION_KEYS), "properties": props}


# Matches one bracket group of markers: [F1], [S2], [F1, S2].
MARKER_GROUP_RE = re.compile(r"\[\s*([FS]\d+(?:\s*[,;]\s*[FS]\d+)*)\s*\]")
_PAREN_MARKERS_RE = re.compile(r"\(\s*([FS]\d+(?:\s*[,;]\s*[FS]\d+)*)\s*\)")


def _paren_to_brackets(m: re.Match[str]) -> str:
    """A parenthesised group is a citation only with a finding in it: "(S1)" alone is a vertebra."""
    return f"[{m.group(1)}]" if "F" in m.group(1) else m.group(0)
_FENCE_RE = re.compile(r"^```(?:json)?\s*|\s*```$", re.IGNORECASE)


# Used when a model leaves a section blank (typical for no-findings / failed analysis).
# Blank sections must never read as "nothing abnormal".
EMPTY_SECTION_TEXT = {
    "tr": {
        "technique": "Teknik bilgi model tarafından üretilmedi.",
        "findings": "Otomatik görüntü analizi raporlanabilir bulgu sunmadı. "
        "Bu, çalışmanın normal olduğu anlamına gelmez.",
        "impression": "Otomatik yorum üretilmedi; tüm çalışmanın uzman radyolog tarafından manuel incelenmesi gerekir.",
        "recommendations": "Görüntülerin uzman veteriner radyolog tarafından tam olarak incelenmesi gereklidir.",
    },
    "en": {
        "technique": "Technique was not provided by the model.",
        "findings": "Automated image analysis returned no reportable structured findings. "
        "This does not mean the study is normal.",
        "impression": "No automated impression was produced; full manual review by a radiologist is required.",
        "recommendations": "Full review of the images by a veterinary radiologist is required.",
    },
}


_LIKELIHOOD = {
    "high": "high", "yüksek": "high", "yuksek": "high", "likely": "high",
    "moderate": "moderate", "medium": "moderate", "orta": "moderate", "possible": "moderate",
    "low": "low", "düşük": "low", "dusuk": "low", "unlikely": "low",
}


# When there are no findings to report and the model leaves "findings" blank, this is the
# correct section content — written by code, not a placeholder for missing model work.
NO_FINDINGS_TEXT = {
    "tr": "Görüntü modeli raporlanabilir bulgu yazmadı (analiz durumu: {status}). "
    "Bu, çalışmanın normal olduğu anlamına gelmez; görüntülerin tamamı uzman radyolog tarafından incelenmelidir.",
    "en": "The imaging model returned no reportable structured findings (analysis status: {status}). "
    "This does not mean the study is normal; the full study must be reviewed by a radiologist.",
}

_STATUS_TR = {"success": "tamamlandı", "partial": "kısmen tamamlandı", "failed": "başarısız", "unsupported": "desteklenmiyor"}


def no_findings_text(language: str, status: ModelExecutionStatus) -> str:
    """The findings section when the image model reported nothing, in the report's language."""
    if language == "tr":
        return NO_FINDINGS_TEXT["tr"].format(status=_STATUS_TR[status.value])
    return NO_FINDINGS_TEXT["en"].format(status=status.value)


# Softened filler when the model left a section blank but structured findings exist —
# used only as a last resort after auto_findings_text for the findings section.
HAS_FINDINGS_EMPTY_SECTION = {
    "tr": {
        "technique": "Teknik ayrıntılar model tarafından yazılmadı; görüntü modeli bulguları mevcut — uzman incelemesi gerekir.",
        "impression": "Model yorum bölümünü yazmadı. Bulgulara dayanarak uzman radyolog değerlendirmesi gerekir.",
        "recommendations": "Bulgular mevcut; ek kesit/test ihtiyacı ve kesin yorum uzman radyolog tarafından belirlenmelidir.",
    },
    "en": {
        "technique": "The model did not write technique details; structured imaging findings are available — radiologist review is required.",
        "impression": "The model left impression blank. Structured findings exist and require veterinary radiologist interpretation.",
        "recommendations": "Structured findings are available; further sequences/tests and final interpretation must be set by a radiologist.",
    },
}

# Every canned text code puts in place of a section the model left blank. Grounding /
# eval read this to tell "model wrote nothing" from model prose, so any NEW placeholder
# table must be added here (tests/test_llm_grounding.py checks the whole pipeline).
PLACEHOLDER_TABLES: tuple[dict[str, dict[str, str]], ...] = (EMPTY_SECTION_TEXT, HAS_FINDINGS_EMPTY_SECTION)

# Wording until 2026-12-23: stored drafts still carry it.
_OLD_PLACEHOLDERS = {
    "tr": {
        "findings": "Otomatik görüntü analizi raporlanabilir yapılandırılmış bulgu sunmadı. "
        "Bu, çalışmanın normal olduğu anlamına gelmez.",
        "impression": "Model yorum bölümünü yazmadı. "
        "Aşağıdaki yapılandırılmış bulgulara dayanarak uzman radyolog değerlendirmesi gerekir.",
        "recommendations": "Yapılandırılmış bulgular mevcut; "
        "ek kesit/test ihtiyacı ve kesin yorum uzman radyolog tarafından belirlenmelidir.",
    }
}


def is_placeholder_text(text: str) -> bool:
    """True if ``text`` is one of our blank-section placeholders (after prose sanitizing)."""
    stripped = (text or "").strip()
    return any(
        stripped in (raw, sanitize_report_prose(raw))
        for table in (*PLACEHOLDER_TABLES, _OLD_PLACEHOLDERS)
        for lang in table.values()
        for raw in lang.values()
    )


# When the model leaves "findings" blank but structured findings exist, the section is
# rebuilt from them (a restatement with [F#] citations, not new claims). The first line
# marks it so grounding can tell the reviewer the model did not write it.
AUTO_FINDINGS_HEADER = {
    "tr": "Otomatik bulgu listesi (model bu bölümü yazmadı; görüntü modelinin bulgularından oluşturuldu):",
    "en": "Automatic finding list (the model did not write this section; built from the imaging model's findings):",
}
_STATUS_LABEL = {
    "tr": {"suspected": "şüpheli", "possible": "olası", "uncertain": "belirsiz", "not_assessed": "değerlendirilmedi"},
    "en": {"suspected": "suspected", "possible": "possible", "uncertain": "uncertain", "not_assessed": "not assessed"},
}


def auto_findings_text(gen: LLMGenerationInput, aliases: CitationAliases, language: str) -> str:
    lang = language if language in AUTO_FINDINGS_HEADER else "en"
    by_id = {f.finding_id: f for f in gen.findings}
    lines = [AUTO_FINDINGS_HEADER[lang]]
    for alias, finding_id in aliases.findings.items():
        f = by_id[finding_id]
        status = _STATUS_LABEL[lang].get(f.finding_status.value, f.finding_status.value)
        if side := f.side_label(lang):
            status += f", {'taraf' if lang == 'tr' else 'side'}: {side}"
        lines.append(f"- {f.findings_phrase(lang)} ({status}) [{alias}]")
    return "\n".join(lines)


# Where the viewer finds an image: useful next to the draft, noise in a report (TRD guide).
_VIEWER_DETAIL_RE = re.compile(
    r"\b(?:seri|series|kesit|slice|instance|frame|kare|görüntü|image)\s*(?:(?:no|nr|number|numarası)\b\.?|#)?\s*:?\s*\d+\b"
    r"(?![.,\-–]?\d*\s*(?:mm|cm)\b)"
    r"|(?<![\w.])\d+\.\s?(?:seri(?:de|deki|nin)|kesit(?:te|teki|in)|kare(?:de|deki|nin))\b"
    r"|\b\d(?:[.,]\d+)?\s*(?:Tesla|T)\b(?!\s*-?\s*(?:ağırlıklı|weighted))|\bT[RE]\s*[:=]?\s*\d{2,}"
    r"|\bbbox\b|\bSOP\s*Instance|\bVLM\b",
    re.IGNORECASE,
)
_SAFETY_LINE_RE = re.compile(r"^\W*(?:Güvenlik uyarısı|Safety alert)\s*:", re.IGNORECASE)


# One part of an "A: / B: … / C:" line: a short label, a colon, and maybe its text.
_LABELLED_PART_RE = re.compile(r"^[^:.!?\[\]]{3,70}:(?P<text>\s.*)?$")
# The headings of the spine layout (app/llm/prompts.py); no other upper-case line is ever removed.
_LAYOUT_HEADINGS = frozenset({
    "OMURİLİK:", "OMURGA VE DİSKLER:", "VERTEBRAL KANAL VE SİNİR KÖKLERİ:", "OMURGA DIŞI YAPILAR:",
    "SPINAL CORD:", "VERTEBRAE AND DISCS:", "VERTEBRAL CANAL AND NERVE ROOTS:", "EXTRASPINAL STRUCTURES:",
})


def _is_heading(line: str) -> bool:
    return line.strip().lstrip("-•* ") in _LAYOUT_HEADINGS


def drop_empty_labels(text: str) -> str:
    """Remove labels the model left blank, never text.

    Only a line made up entirely of labelled parts ("Hizalanma: / Disk aralıkları: … / Eklemler:") is
    split, and its last label stays when the next line may hold its text. A layout heading goes only
    when nothing but another layout heading follows it."""
    raw_lines = text.splitlines()
    lines: list[str] = []
    for i, raw in enumerate(raw_lines):
        parts = [p.strip() for p in re.split(r"\s/(?=\s|$)", raw) if p.strip()]
        matches = [_LABELLED_PART_RE.match(p) for p in parts]
        if len(parts) < 2 or not all(matches) or any(p.count("(") != p.count(")") for p in parts):
            lines.append(raw)
            continue
        following = next((ln for ln in raw_lines[i + 1 :] if ln.strip()), "")
        for n, (part, m) in enumerate(zip(parts, matches)):
            has_text = bool(m and (m["text"] or "").strip())
            if has_text or (n == len(parts) - 1 and following and not _is_heading(following)):
                lines.append(part)
    kept = [
        line
        for i, line in enumerate(lines)
        if not _is_heading(line)
        or ((after := next((ln for ln in lines[i + 1 :] if ln.strip()), "")) and not _is_heading(after))
    ]
    return "\n".join(kept).strip()


def viewer_details(text: str) -> list[str]:
    """Lines that carry series / instance / bbox positions or scanner settings.

    A safety alert may name series. It ends at a blank line or at the first cited line: alerts
    carry no citation, findings always do.
    """
    found: list[str] = []
    in_alert = False
    for raw in (text or "").splitlines():
        line = raw.strip()
        if _SAFETY_LINE_RE.match(line):
            in_alert = True
        elif not line or MARKER_GROUP_RE.search(line):
            in_alert = False
        if not in_alert and _VIEWER_DETAIL_RE.search(line):
            found.append(line)
    return found


class DifferentialWire(BaseModel):
    # Lenient when parsing (defaults, extra keys ignored); the schema the model is given
    # is generated strict from these fields by strict_llm_schema().
    model_config = ConfigDict(extra="ignore")

    # json_object mode has no schema: models then also call the name "diagnosis".
    name: str = Field(validation_alias=AliasChoices("name", "diagnosis"))
    likelihood: Literal["high", "moderate", "low"] = "moderate"
    supporting: list[str] = Field(default_factory=list)
    against: list[str] = Field(default_factory=list)
    citations: list[str] = Field(
        default_factory=list, description="Markers such as F1 or S2 that support this differential."
    )

    @field_validator("name")
    @classmethod
    def _name(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("differential name must not be empty")
        return value.strip()

    @field_validator("likelihood", mode="before")
    @classmethod
    def _likelihood(cls, value: object) -> str:
        # Turkish / synonym answers ("yüksek", "possible") map onto the three schema values.
        return _LIKELIHOOD.get(str(value or "").strip().lower(), "moderate")

    @field_validator("supporting", "against", mode="before")
    @classmethod
    def _phrases(cls, value: object) -> list[str]:
        if isinstance(value, str):
            value = [value]
        return [str(v).strip() for v in cast("Iterable[object]", value or []) if str(v).strip()]

    @field_validator("citations", mode="before")
    @classmethod
    def _citations(cls, value: object) -> list[str]:
        """Accept ["F1", "S2"], ["[F1, S2]"] or "F1, S2"; keep F#/S# tokens in order."""
        raw = " ".join(value) if isinstance(value, list) else str(value or "")
        return list(dict.fromkeys(re.findall(r"\b[FS]\d+\b", raw)))


class ReportWire(BaseModel):
    model_config = ConfigDict(extra="ignore")

    technique: str = Field(default="", description="Species, modality, region, sequences; limitations only if any.")
    findings: str = Field(default="", description="One line per imaging finding, no diagnosis, each cited [F#].")
    impression: str = Field(default="", description="Ranked interpretation and differentials, cited.")
    recommendations: str = Field(default="", description="Next steps; ends with radiologist review.")
    differentials: list[DifferentialWire] = Field(
        default_factory=list,
        description="2-5 ranked differential diagnoses; empty when there are no findings.",
    )

    @field_validator("differentials", mode="before")
    @classmethod
    def _drop_bad_differentials(cls, value: object) -> list:
        """A malformed differential item is dropped, not allowed to fail the whole draft."""
        if not isinstance(value, list):
            return []
        good = []
        for item in value:
            try:
                good.append(DifferentialWire.model_validate(item))
            except ValidationError:
                continue
        return good

    @field_validator(*SECTION_KEYS, mode="before")
    @classmethod
    def _strip(cls, value: object) -> str:
        if value is None:
            return ""
        if not isinstance(value, str):
            raise ValueError("section must be a string")
        # "(F1)" / "(F1, S2)" → "[F1]" / "[F1, S2]": same citation, the form our checks read.
        # "(S1)" alone is the sacral vertebra ("sakrum (S1)"), never turned into a source citation.
        return _PAREN_MARKERS_RE.sub(_paren_to_brackets, value).strip()

    @model_validator(mode="after")
    def _not_all_empty(self) -> "ReportWire":
        if not any(getattr(self, k) for k in SECTION_KEYS):
            raise ValueError("all report sections are empty")
        return self

# Second-step answer: only the differentials (same item schema as the report). A comment,
# not a docstring: Pydantic would copy a docstring into the schema as "description".
class DifferentialsWire(BaseModel):
    model_config = ConfigDict(extra="ignore")

    differentials: list[DifferentialWire] = Field(
        default_factory=list,
        description="2-5 ranked differential diagnoses; empty when there are no findings.",
    )


# Generated from the parsing models above, so prompt schema and validation stay in sync.
REPORT_JSON_SCHEMA: dict[str, Any] = strict_llm_schema(ReportWire)
DIFFERENTIALS_JSON_SCHEMA: dict[str, Any] = strict_llm_schema(DifferentialsWire)


def extract_markers(text: str) -> list[str]:
    """Return citation aliases in first-seen order, e.g. ['F1', 'S2']."""
    seen: dict[str, None] = {}
    for group in MARKER_GROUP_RE.findall(text):
        for alias in re.split(r"\s*[,;]\s*", group):
            seen.setdefault(alias.strip(), None)
    return list(seen)


# Same sentence boundary as the grounding check (app/llm/grounding.py): a full stop ends a
# sentence only before a word that does not start in lower case.
_CLAIM_SPLIT_RE = re.compile(r"(?<=[.!?])\s+(?![a-zçğıöşü])|\n+")


def link_sources_to_findings(texts: list[str], aliases: CitationAliases) -> dict[str, list[str]]:
    """Source id -> finding ids cited in the same sentence (``… [F1, S2].``).

    A reference passage supports the findings it is cited next to; a passage cited only on
    its own (e.g. in recommendations) gets no link rather than a guessed one.
    """
    links: dict[str, dict[str, None]] = {}
    for text in texts:
        for sentence in _CLAIM_SPLIT_RE.split(text or ""):
            markers = extract_markers(sentence)
            findings = [aliases.findings[a] for a in markers if a in aliases.findings]
            if not findings:
                continue
            for alias in markers:
                if alias in aliases.sources:
                    bucket = links.setdefault(aliases.sources[alias], {})
                    for fid in findings:
                        bucket.setdefault(fid, None)
    return {sid: list(fids) for sid, fids in links.items()}


def _load_json_object(payload: str | dict[str, Any]) -> dict[str, Any]:
    if isinstance(payload, str):
        text = _FENCE_RE.sub("", payload.strip())
        start, end = text.find("{"), text.rfind("}")
        if start == -1 or end <= start:
            raise LLMMalformedResponseError("LLM response contains no JSON object.")
        try:
            payload = json.loads(text[start : end + 1])
        except json.JSONDecodeError as exc:
            raise LLMMalformedResponseError(f"LLM response is not valid JSON: {exc.msg}.") from exc
    if not isinstance(payload, dict):
        raise LLMMalformedResponseError("LLM response JSON must be an object.")
    return payload


def parse_report_payload(payload: str | dict[str, Any]) -> ReportWire:
    """Accept a dict (tool call input) or model text (optionally fenced) and validate it."""
    payload = _load_json_object(payload)
    try:
        return ReportWire.model_validate(payload)
    except ValidationError as exc:
        err = exc.errors()[0]
        loc = ".".join(str(x) for x in err["loc"]) or "response"
        raise LLMMalformedResponseError(
            f"LLM response failed schema validation at '{loc}': {err['msg']}"
        ) from exc


def build_draft_report(
    wire: ReportWire,
    request: LLMRequest,
    aliases: CitationAliases,
    *,
    provider_id: str,
    model_id: str,
    model_version: str,
    prompt_version: str,
    language: str = "tr",
    pipeline_steps: list[str] | None = None,
) -> DraftReport:
    gen = request.generation
    fallback = EMPTY_SECTION_TEXT.get(language, EMPTY_SECTION_TEXT["en"])
    # Hard rule, not left to the prompt: no imaging findings → no differential list.
    no_findings = (
        gen.no_findings_returned
        or not gen.findings
        or gen.execution_status in {ModelExecutionStatus.FAILED, ModelExecutionStatus.UNSUPPORTED}
    )

    def section(key: str) -> ReportSection:
        text = getattr(wire, key)
        if not text and key == "findings" and gen.findings and not no_findings:
            text = auto_findings_text(gen, aliases, language)
        if not text and key == "findings" and no_findings:
            text = no_findings_text(language, gen.execution_status)
        # Soften canned EMPTY_SECTION_TEXT when structured findings exist: avoid
        # "no automated findings" style copy leaking into technique/impression/recommendations.
        if not text and gen.findings and not no_findings and key != "findings":
            soft = HAS_FINDINGS_EMPTY_SECTION.get(language, HAS_FINDINGS_EMPTY_SECTION["en"])
            text = soft.get(key, "")
        text = text or fallback[key]
        text = drop_empty_labels(sanitize_report_prose(text))
        cited = [aliases.findings[a] for a in extract_markers(text) if a in aliases.findings]
        return ReportSection(text=text, cited_finding_ids=cited)

    # Passages the draft actually cites ([S#] in any section), in first-cited order.
    # rag_citations keeps every retrieved passage so S# numbering stays reconstructible
    # (feedback export); the UI shows only used_passage_ids.
    # Second hard rule: differentials must rest on an actionable (non-technique,
    # non-descriptive) finding; limitation-type "diagnoses" are dropped.
    actionable_aliases = {
        alias
        for alias, fid in aliases.findings.items()
        if any(f.finding_id == fid and is_actionable(f) for f in gen.findings)
    }
    kept_wire = (
        []
        if no_findings or not actionable_aliases
        else filter_differentials(list(wire.differentials), actionable_aliases=actionable_aliases)
    )
    differentials = [
        DifferentialDiagnosis(
            name=d.name,
            likelihood=d.likelihood,
            supporting=d.supporting,
            against=d.against,
            citations=d.citations,
            finding_ids=[aliases.findings[a] for a in d.citations if a in aliases.findings],
        )
        for d in kept_wire
    ]
    diff_markers = " ".join(f"[{a}]" for d in differentials for a in d.citations)
    all_text = "\n".join(getattr(wire, k) for k in SECTION_KEYS) + "\n" + diff_markers
    cited_sources = list(
        dict.fromkeys(aliases.sources[a] for a in extract_markers(all_text) if a in aliases.sources)
    )
    # Which findings each cited passage supports, read from the draft's own co-citations
    # ([F1, S2] in one sentence, or one differential citing both).
    links = link_sources_to_findings(
        [getattr(wire, k) for k in SECTION_KEYS] + [" ".join(f"[{a}]" for a in d.citations) for d in differentials],
        aliases,
    )
    rag_passages = [
        p.model_copy(
            update={"related_finding_ids": list(dict.fromkeys([*p.related_finding_ids, *links[p.source_id]]))}
        )
        if links.get(p.source_id)
        else p
        for p in gen.rag_passages
    ]
    rag_note = DraftReport.model_fields["rag_note"].default
    if gen.rag_passages and not cited_sources:
        rag_note += " Taslak hiçbir kaynak pasajına atıf yapmadı; listelenenler yalnızca erişim sonuçlarıdır."

    report_kind, synthetic = _report_provenance_from_findings(gen.findings_source_kind)
    return DraftReport(
        report_id=f"llm-rpt-{uuid4().hex[:12]}",
        case_id=gen.case_id,
        status=ReportStatus.DRAFT,
        generation=GenerationMetadata(
            provider_id=provider_id,
            model_id=model_id,
            model_version=model_version,
            source_kind=report_kind,
            synthetic=synthetic,
            clinically_validated=False,
            prompt_version=prompt_version,
            prompt_fingerprint=_prompt_fingerprint() if prompt_version else None,
            pipeline_steps=list(pipeline_steps or []),
        ),
        technique=section("technique"),
        findings=section("findings"),
        impression=section("impression"),
        recommendations=section("recommendations"),
        synthetic=synthetic,
        clinically_validated=False,
        rag_citations=rag_passages,
        used_passage_ids=cited_sources,
        rag_note=rag_note,
        citation_map=aliases.as_map(),
        differentials=differentials,
    )


def _prompt_fingerprint() -> str:
    from app.llm.prompts import PROMPT_FINGERPRINT  # local: prompts imports report schema helpers

    return PROMPT_FINGERPRINT
