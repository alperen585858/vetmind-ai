"""Consistency checks for prompt-generated drafts, beside the grounding checks.

Two errors seen on the first real MR cases (spine and brain, local 9B model):

- the draft reported a disc herniation / cord compression that no imaging finding
  described (the expert report's main message was "no compressive disc herniation");
- the draft called the same structure asymmetric in one sentence and symmetric in another;
- the draft predicted a neurological exam result or a prognosis ("derin ağrı algısı kaybı
  beklenmektedir") that imaging cannot show and the history did not give.

And the two classic report errors a radiologist checks first: a sentence that puts a lesion on
the other side than the finding it cites, and a vertebral level no finding reports.

Warnings only, never errors: a radiologist decides. Wording is matched by
``src/shared/lib/grounding.ts`` (``Consistency: …``).
"""

from __future__ import annotations

import re

from app.llm.grounding import _sentences, _short, needs_no_citation
from app.llm.structured_output import (
    AUTO_FINDINGS_HEADER,
    MARKER_GROUP_RE,
    extract_markers,
    is_placeholder_text,
)
from app.rag.negation import NEGATED_RE
from app.schemas.findings import StructuredFindings
from app.schemas.report import DraftReport

CHECKED_SECTIONS = ("findings", "impression")

# Disc disease in its own words, or a compression of the cord / canal.
_DISC_RE = re.compile(
    r"\bherni\w*|\bfıtı[kğ]\w*|\bekstrüzyon\w*|\bprotrüzyon\w*|\bIVDD\b|\bdisk\s+materyal\w*"
    r"|\bextru(?:sion|ded)\w*|\bprotru(?:sion|ding)\w*|\bdis[ck]\s+material\b",
    re.I,
)
# "bası", "basısı", "basıya" but not "basınç" (pressure) or "basit".
_COMPRESSION_RE = re.compile(
    r"\bbas[ıi](?:s[ıi](?:n[ae]|yla)?|y[ae]|yla)?(?![a-zçğıöşü])|\bkompres\w*|\bcompress\w*", re.I
)
_CORD_RE = re.compile(
    r"\bomuril\w*|\bspinal\b|\bkord\w*|\bcord\b|\bmedulla spinalis\b|\bvertebral\s+kanal\w*"
    r"|\bvertebral canal\b|\bkauda|\bcauda\b|\bsinir kök\w*|\bnerve root",
    re.I,
)
# A sentence that states the absence, normality or lower likelihood of what it names.
_NEGATED_RE = NEGATED_RE

_ASYM_RE = re.compile(r"asimetri\w*|\basymmetr\w*", re.I)
_SYM_RE = re.compile(r"(?<![a-zçğıöşü])simetri\w*|\bsymmetr\w*", re.I)

# Structures whose symmetry a brain/spine MR report states.
STRUCTURES: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("ventricles", re.compile(r"ventrikül\w*|\bventric\w*", re.I)),
    ("hemispheres", re.compile(r"hemisfer\w*|\bhemispher\w*", re.I)),
    ("cerebellum", re.compile(r"serebell\w*|beyincik\w*|\bcerebell\w*", re.I)),
    ("thalamus", re.compile(r"talamus\w*|talamik\w*|\bthalam\w*", re.I)),
    ("caudate nuclei", re.compile(r"kaudat\w*|\bcaudate\b", re.I)),
    ("hippocampus", re.compile(r"hipokamp\w*|\bhippocamp\w*", re.I)),
    ("olfactory bulbs", re.compile(r"olfakt[oö]r\w*|\bolfactory\b", re.I)),
    ("brainstem", re.compile(r"beyin sap\w*|\bbrain ?stem\b", re.I)),
    ("tympanic bullae", re.compile(r"\bbulla\w*", re.I)),
    ("frontal sinuses", re.compile(r"\bsinüs\w*|\bsinus\w*", re.I)),
    ("temporal muscles", re.compile(r"temporal kas\w*|temporal(?:is)? muscle\w*|\bçiğneme kas\w*", re.I)),
    ("spinal cord", re.compile(r"\bomuril\w*|\bspinal cord\b|\bmedulla spinalis\b", re.I)),
)


# Neurological exam results imaging cannot show.
_CLINICAL_SIGN_RE = re.compile(
    r"derin ağrı\w*|ağrı (?:algı|duyu)\w*|propriosep\w*|\brefleks\w*|\bpara(?:parez|plej)\w*"
    r"|\btetra(?:parez|plej)\w*|\bataksi\w*|\byürü(?:yeme|me yeteneğ)\w*|\bambula\w*|\binkontinan\w*"
    r"|\bdeep pain\b|\bnociception\b|\bproprioce\w*|\breflex\w*|\bpara(?:pares|pleg)\w*"
    r"|\btetra(?:pares|pleg)\w*|\bataxi\w*|\bambulat\w*|\bincontinen\w*",
    re.I,
)
_PREDICTION_RE = re.compile(
    r"\bbeklen\w*|\w+(?:acak|ecek)(?:tır|tir)?\b|\bmuhtemel\w*|\bolası(?:dır)?\b"
    r"|\bexpect\w*|\blikely\b|\bwill\b|\bprobabl\w*",
    re.I,
)
_PROGNOSIS_RE = re.compile(
    r"\bprognoz\w*\s+(?:\w+\s+){0,2}(?:iyi|kötü|zayıf|ihtiyatlı|olumlu|olumsuz|ciddi)\w*"
    r"|\b(?:iyi|kötü|zayıf|ihtiyatlı|olumlu|olumsuz)\s+prognoz\w*"
    r"|\bprognosis\s+(?:\w+\s+){0,2}(?:good|poor|guarded|grave|favou?rable|unfavou?rable)\b"
    r"|\b(?:good|poor|guarded|grave|favou?rable|unfavou?rable)\s+prognosis\b",
    re.I,
)
# Advice to examine, or a sign the history reported: not a prediction.
_CLINICAL_OK_RE = re.compile(
    r"değerlendiril\w*|\bkontrol\w*|\böneril\w*|\bmuayene\w*|\bbildiril\w*|\böykü\w*|\banamnez\w*"
    r"|\bklinik (?:bilgi|bulgu|tablo)\w*|\bclinical (?:signs?|picture)\b|\bgerek\w*|\bassess\w*|\brecommend\w*|\bshould\b|\breported\b|\bhistory\b",
    re.I,
)


def _section_texts(report: DraftReport) -> list[tuple[str, str]]:
    out = []
    for name in CHECKED_SECTIONS:
        text = getattr(report, name).text
        if is_placeholder_text(text) or text.startswith(tuple(AUTO_FINDINGS_HEADER.values())):
            continue
        out.append((name, text))
    return out


_CLAUSE_SPLIT_RE = re.compile(r"[;:]")


def _clauses(sentence: str) -> list[str]:
    """A negation in one clause ("…; diğer seviyeler olağan") must not cancel another."""
    return [c for c in _CLAUSE_SPLIT_RE.split(sentence) if c.strip()]


def _states_disc_compression(sentence: str) -> bool:
    return any(
        not _NEGATED_RE.search(c)
        and bool(_DISC_RE.search(c) or (_COMPRESSION_RE.search(c) and _CORD_RE.search(c)))
        for c in _clauses(sentence)
    )


def _finding_reports_compression(findings: StructuredFindings) -> bool:
    for f in findings.findings:
        text = " ".join(filter(None, (f.description, f.anatomical_location, f.uncertainty_note)))
        if _DISC_RE.search(text) or _COMPRESSION_RE.search(text):
            return True
    return False


def unsupported_compression(report: DraftReport, findings: StructuredFindings) -> list[tuple[str, str]]:
    """(section, sentence) pairs stating a disc herniation / cord compression no imaging finding reports."""
    if _finding_reports_compression(findings):
        return []
    return [
        (name, s)
        for name, text in _section_texts(report)
        for s in _sentences(text)
        if _states_disc_compression(s)
    ]


def _symmetry(sentence: str) -> str | None:
    """"asym" / "sym" for a sentence that states one of them, None when it states neither or both."""
    asym, sym = bool(_ASYM_RE.search(sentence)), bool(_SYM_RE.search(sentence))
    if asym == sym:
        return None
    negated = bool(_NEGATED_RE.search(sentence))
    if asym:
        return "sym" if negated else "asym"
    return "asym" if negated else "sym"


def symmetry_contradictions(report: DraftReport) -> list[tuple[str, str, str]]:
    """(structure, asymmetric sentence, symmetric sentence) for structures the draft calls both."""
    seen: dict[str, dict[str, str]] = {}
    for _, text in _section_texts(report):
        for s in _sentences(text):
            for clause in _clauses(s):
                polarity = _symmetry(clause)
                if polarity is None:
                    continue
                for key, pattern in STRUCTURES:
                    if pattern.search(clause):
                        seen.setdefault(key, {}).setdefault(polarity, s)
    return [(key, p["asym"], p["sym"]) for key, p in seen.items() if "asym" in p and "sym" in p]


def clinical_predictions(report: DraftReport) -> list[tuple[str, str]]:
    """(section, sentence) pairs predicting an exam result or a prognosis from imaging alone."""
    out = []
    for name, text in _section_texts(report):
        for s in _sentences(text):
            if _CLINICAL_OK_RE.search(s):
                continue
            if (_CLINICAL_SIGN_RE.search(s) and _PREDICTION_RE.search(s)) or _PROGNOSIS_RE.search(s):
                out.append((name, s))
    return out


# --- side (sağ / sol) and vertebral level -------------------------------------------------

# "sol", "solda", "soldaki" … but not "solunum" (breathing); "sağ", "sağda" … but not "sağlam".
_LEFT_RE = re.compile(r"\bsol(?:da|dan|daki|a|un|unda|undaki|dadır)?(?!\w)|\bleft\b|\bsinist\w*", re.I)
_RIGHT_RE = re.compile(r"\bsağ(?:da|dan|daki|a|ın|ında|ındaki|dadır)?(?!\w)|\bright\b|\bdext(?:er|ra|ral)\b", re.I)
_BILATERAL_RE = re.compile(
    r"\bbilateral\w*|\biki ?taraf\w*|\bçift taraf\w*|\bher iki\b|\bboth\b|\bsimetri\w*|\bsymmetr\w*", re.I
)


_PLACE_PUNCT_RE = re.compile(r"[,;:()]")


def place_without_sides(location: str) -> str:
    """A location text with "sol" / "sağ" / "left" / "right" taken out: "Sol frontal lob" -> "frontal lob".

    "Bilateral" stays: it says something else than one side.
    """
    text = _RIGHT_RE.sub(" ", _LEFT_RE.sub(" ", location))
    return " ".join(_PLACE_PUNCT_RE.sub(" ", text).lower().split())


def names_one_side(location: str) -> bool:
    """The text says "sol" / "sağ" / "left" / "right" itself."""
    return bool(_LEFT_RE.search(location) or _RIGHT_RE.search(location))


def _sides(text: str) -> set[str]:
    if _BILATERAL_RE.search(text):
        return {"left", "right"}
    out = set()
    if _LEFT_RE.search(text):
        out.add("left")
    if _RIGHT_RE.search(text):
        out.add("right")
    return out


# Dog / cat vertebral column in order: C1–C7, T1–T13, L1–L7, S1–S3.
_SEGMENTS = {"C": (0, 7), "T": (7, 13), "L": (20, 7), "S": (27, 3)}
_LEVEL = r"([CTLS])\s?(\d{1,2})"
# "T13-L1", "L4–L5", "T12-13"; not "T2/STIR" (a slash is a sequence, not a span).
_SPAN_RE = re.compile(rf"\b{_LEVEL}\s*[-–—]\s*([CTLS])?\s?(\d{{1,2}})\b")
# A single level counts only next to a spine word: "T2" alone is usually an MR sequence.
_SINGLE_RE = re.compile(
    rf"\b{_LEVEL}\b(?=\s*(?:vertebra|omur|disk|disc|seviye|düzey|level|intervertebral|spinöz|spinous))"
    rf"|\b(?:vertebra|seviye|düzey|level)\s+{_LEVEL}\b",
    re.I,
)


def _ordinal(letter: str, number: str) -> int | None:
    start, count = _SEGMENTS[letter.upper()]
    n = int(number)
    return start + n if 1 <= n <= count else None


def _levels(text: str) -> list[tuple[str, int, int]]:
    """(as written, first, last) vertebral spans in ``text``, markers removed."""
    text = MARKER_GROUP_RE.sub(" ", text)
    out: list[tuple[str, int, int]] = []
    for m in _SPAN_RE.finditer(text):
        a = _ordinal(m.group(1), m.group(2))
        b = _ordinal(m.group(3) or m.group(1), m.group(4))
        if a is not None and b is not None:
            out.append((m.group(0), min(a, b), max(a, b)))
    rest = _SPAN_RE.sub(" ", text)
    for m in _SINGLE_RE.finditer(rest):
        letter, number = (m.group(1), m.group(2)) if m.group(1) else (m.group(3), m.group(4))
        o = _ordinal(letter, number)
        if o is not None:
            out.append((f"{letter.upper()}{number}", o, o))
    return out


def _finding_text(f: object) -> str:
    return " ".join(filter(None, (getattr(f, "anatomical_location", ""), getattr(f, "description", ""))))


def finding_sides(f: object) -> set[str]:
    """Sides ("left" / "right") a finding's location and description name; both for bilateral."""
    return _sides(_finding_text(f))


def finding_levels(f: object) -> list[tuple[int, int]]:
    """Vertebral spans (first, last) a finding's location and description name, in column order."""
    return sorted({(first, last) for _, first, last in _levels(_finding_text(f))})


def _positive_clauses(sentence: str) -> list[str]:
    """Clauses that state something is there (pertinent negatives say nothing about a side/level)."""
    return [c for c in _clauses(MARKER_GROUP_RE.sub(" ", sentence)) if not _NEGATED_RE.search(c) and not needs_no_citation(c)]


def _cited_findings(report: DraftReport, findings: StructuredFindings, sentence: str) -> list[tuple[str, object]]:
    by_id = {f.finding_id: f for f in findings.findings}
    out: list[tuple[str, object]] = []
    for alias in extract_markers(sentence):
        f = by_id.get(report.citation_map.get(alias, ""))
        if f is not None:
            out.append((alias, f))
    return out


def side_mismatches(report: DraftReport, findings: StructuredFindings) -> list[tuple[str, str, str, str]]:
    """(section, sentence, side said, side of the cited findings) where they disagree.

    Only sentences that cite findings, and only when every cited finding names a side."""
    out = []
    for name, text in _section_texts(report):
        for s in _sentences(text):
            cited = _cited_findings(report, findings, s)
            finding_sides = [_sides(_finding_text(f)) for _, f in cited]
            if not cited or not all(finding_sides):
                continue
            allowed = set().union(*finding_sides)
            for clause in _positive_clauses(s):
                said = _sides(clause)
                if len(said) == 1 and not said & allowed:
                    # ``allowed`` has one side here: two sides would contain ``said``.
                    out.append((name, s, next(iter(said)), next(iter(allowed))))
                    break
    return out


def level_mismatches(report: DraftReport, findings: StructuredFindings) -> list[tuple[str, str, str, str]]:
    """(section, sentence, level said, levels of the findings) for a level no finding reaches.

    A sentence is checked against the findings it cites, or all findings when it cites none;
    findings without any level make the check skip (nothing to compare)."""
    all_levels = {id(f): _levels(_finding_text(f)) for f in findings.findings}
    out = []
    for name, text in _section_texts(report):
        for s in _sentences(text):
            cited = [f for _, f in _cited_findings(report, findings, s)] or list(findings.findings)
            spans = [span for f in cited for span in all_levels.get(id(f), [])]
            if not spans:
                continue
            for clause in _positive_clauses(s):
                bad = [
                    written for written, a, b in _levels(clause)
                    if not any(a <= hi and lo <= b for _, lo, hi in spans)
                ]
                if bad:
                    known = ", ".join(dict.fromkeys(w for w, _, _ in spans))
                    out.append((name, s, bad[0], known))
                    break
    return out


# --- sizes (mm / cm) ----------------------------------------------------------------------

_NUM = r"\d+(?:[.,]\d+)?"
# "12 mm", "1,2 cm", "12 x 8 mm", "2.5×1.8 cm" (every number of a chain takes the unit at its end).
_SIZE_RE = re.compile(
    rf"(?<![\w.,])({_NUM}(?:\s*[x×*]\s*{_NUM})*)\s*(mm|cm|milimetre|santimetre|millimet(?:er|re)s?|centimet(?:er|re)s?)\b",
    re.I,
)
# Technique numbers are not lesion sizes.
_NOT_A_SIZE_RE = re.compile(r"kesit|kalınlı|slice|thickness|aralı[kğ]|gap|FOV|matris|matrix", re.I)
_SIZE_TOLERANCE = 0.15  # 12 mm ~ 1,2 cm; 12 mm vs 14 mm is a different number


def _sizes_mm(text: str) -> list[tuple[str, float]]:
    out = []
    for m in _SIZE_RE.finditer(text):
        factor = 10.0 if m.group(2).lower().startswith(("cm", "santi", "centi")) else 1.0
        for num in re.findall(_NUM, m.group(1)):
            out.append((m.group(0).strip(), float(num.replace(",", ".")) * factor))
    return out


def _size_known(value: float, known: list[float]) -> bool:
    return any(abs(value - k) <= max(1.0, _SIZE_TOLERANCE * k) for k in known)


def size_mismatches(report: DraftReport, findings: StructuredFindings) -> list[tuple[str, str, str, str]]:
    """(section, sentence, size said, sizes of the findings) for a size no finding measures.

    Checked against the cited findings (all findings when the sentence cites none); skipped
    when those findings give no size at all."""
    all_sizes = {id(f): _sizes_mm(_finding_text(f)) for f in findings.findings}
    out = []
    for name, text in _section_texts(report):
        for s in _sentences(text):
            cited = [f for _, f in _cited_findings(report, findings, s)] or list(findings.findings)
            sizes = [size for f in cited for size in all_sizes.get(id(f), [])]
            if not sizes:
                continue
            for clause in _positive_clauses(s):
                if _NOT_A_SIZE_RE.search(clause):
                    continue
                bad = [w for w, mm in _sizes_mm(clause) if not _size_known(mm, [k for _, k in sizes])]
                if bad:
                    known = ", ".join(dict.fromkeys(w for w, _ in sizes))
                    out.append((name, s, bad[0], known))
                    break
    return out


# --- species and sex of the patient ------------------------------------------------------

_SPECIES_WORDS = {
    "canine": re.compile(r"\bköpe[kğ]\w*|\bcanine\b|\bdogs?\b|\bpupp(?:y|ies)\b|\byavru köpe\w*", re.I),
    "feline": re.compile(r"\bkedi\w*|\bfeline\b|\bcats?\b|\bkitten\w*", re.I),
}
_SPECIES_EN = {"canine": "dog", "feline": "cat"}
# "Kedilerde nadirdir", "unlike in cats": a comparison names the other species on purpose.
_COMPARISON_RE = re.compile(r"\bnadir\w*|\baksine\b|\bkıyasla\b|\bunlike\b|\bcompared\b|\brare\w*", re.I)
_SEX_WORDS = {
    "female": re.compile(r"\bdişi\b|\bfemale\b", re.I),
    "male": re.compile(r"\berkek\b|\bmale\b", re.I),
}
# "dişi" is also "its tooth": count it only in a phrase about the patient.
_SEX_PHRASE_RE = re.compile(
    r"\b(?:dişi|erkek|female|male)\s+(?:köpe\w*|kedi\w*|hasta\w*|hayvan\w*|dog|cat|patient)"
    r"|\b(?:yaşında|aylık|kısırlaştırılmış|kastre|intakt|spayed|neutered|castrated|intact|old|year-old)"
    r"\s+(?:dişi|erkek|female|male)\b",
    re.I,
)


def _record_sex(case: object) -> str | None:
    history = getattr(case, "clinical_history_structured", None)
    raw = (getattr(history, "sex", None) or "").strip().lower()
    if not raw:
        return None
    female = bool(re.search(r"dişi|female|\bf\b|\bfs\b|\bfi\b|kız", raw))
    male = bool(re.search(r"erkek|(?<!fe)male|\bm\b|\bmn\b|\bmi\b", raw))
    return "female" if female and not male else "male" if male and not female else None


_KB_REF_RE = re.compile(r"\[kb-\d+\]", re.IGNORECASE)


def quotes_a_source(sentence: str) -> bool:
    """The sentence cites a source passage ([S1], [kb-5]) and no finding: it speaks about the
    literature ("yaşlı kedilerde en sık…"), not about this patient."""
    ids = [i.strip().upper() for group in MARKER_GROUP_RE.findall(sentence) for i in re.split(r"[,;]", group)]
    cites_finding = any(i.startswith("F") for i in ids)
    return not cites_finding and (any(i.startswith("S") for i in ids) or bool(_KB_REF_RE.search(sentence)))


def patient_mismatches(report: DraftReport, case: object) -> list[tuple[str, str, str, str]]:
    """(section, sentence, kind, what the record says) — kind "species" or "sex"."""
    species = getattr(getattr(case, "species", None), "value", getattr(case, "species", None))
    sex = _record_sex(case)
    out = []
    for name in ("technique", *CHECKED_SECTIONS):
        text = getattr(report, name).text
        if is_placeholder_text(text):
            continue
        for s in _sentences(text):
            if quotes_a_source(s):
                continue
            if species in _SPECIES_WORDS:
                other = "feline" if species == "canine" else "canine"
                if (
                    _SPECIES_WORDS[other].search(s)
                    and not _SPECIES_WORDS[species].search(s)
                    and not _COMPARISON_RE.search(s)
                ):
                    out.append((name, s, "species", _SPECIES_EN[species]))
                    continue
            if sex is not None:
                phrase = _SEX_PHRASE_RE.search(s)
                other = "male" if sex == "female" else "female"
                if phrase and _SEX_WORDS[other].search(phrase.group(0)):
                    out.append((name, s, "sex", sex))
    return out


# --- English sentences left in a Turkish draft ----------------------------------------------

# A sentence is Turkish when it has a Turkish letter, a common Turkish word or a Turkish
# copula / verb ending ("izlenmektedir", "olasıdır", "mevcuttur").
_TR_CHARS_RE = re.compile(
    # No IGNORECASE on the letters: it would let "İ" match "i" and "ı" match "I".
    r"[çğıöşüÇĞİÖŞÜ]"
    r"|(?i:\b(?:ile|ve|bir|veya|olabilir|uyumlu|mevcut\w*|bulgu\w*|kitle\w*|olası\w*)\b)"
    r"|(?i:\w(?:mektedir|maktadır|dir|dır|dur|dür|tir|tır|tur|tür)\b)"
)
_WORD_RE = re.compile(r"[A-Za-zÇĞİÖŞÜçğıöşü]+")
_EN_WORDS = frozenset(
    "the and of with is are was were in to for an this that be may or on by as at from not no "
    "should due further consider recommended suggest suggests likely possible there which has have "
    "seen noted identified within without into left right mild moderate severe".split()
)
_MIN_ENGLISH_WORDS = 5


def english_sentences(report: DraftReport) -> list[tuple[str, str]]:
    """(section, sentence) for English sentences in a draft that is otherwise Turkish."""
    texts = _section_texts(report)
    sentences = [(name, s) for name, text in texts for s in _sentences(MARKER_GROUP_RE.sub("", text))]
    if not sentences:
        return []
    turkish = sum(bool(_TR_CHARS_RE.search(s)) for _, s in sentences)
    if turkish * 2 < len(sentences):  # an English (or mostly English) report: language is a setting
        return []
    out = []
    for name, s in sentences:
        words = [w.lower() for w in _WORD_RE.findall(s)]
        if len(words) < _MIN_ENGLISH_WORDS or _TR_CHARS_RE.search(s):
            continue
        if sum(w in _EN_WORDS for w in words) / len(words) >= 0.3:
            out.append((name, s))
    return out


def check_consistency(
    report: DraftReport, findings: StructuredFindings | None, case: object | None = None
) -> list[str]:
    if not report.generation.prompt_version:
        return []
    warnings: list[str] = []
    if case is not None:
        for section, sentence, kind, record in patient_mismatches(report, case):
            if kind == "species":
                warnings.append(
                    f"Consistency: {section} names another species (\"{_short(sentence)}\") but the patient is "
                    f"a {record}."
                )
            else:
                warnings.append(
                    f"Consistency: {section} gives another sex (\"{_short(sentence)}\") but the case record says "
                    f"{record}."
                )
    if findings is not None:
        for section, sentence in unsupported_compression(report, findings):
            warnings.append(
                f"Consistency: {section} reports a disc herniation or cord compression "
                f"(\"{_short(sentence)}\") but no imaging finding describes one — verify on the images."
            )
        for section, sentence, said, theirs in side_mismatches(report, findings):
            warnings.append(
                f"Consistency: {section} says {said} (\"{_short(sentence)}\") but the cited finding is on the "
                f"{theirs} side — verify on the images."
            )
        for section, sentence, level, known in level_mismatches(report, findings):
            warnings.append(
                f"Consistency: {section} names level {level} (\"{_short(sentence)}\") that no finding reports "
                f"(findings: {known}) — verify on the images."
            )
        for section, sentence, size, known in size_mismatches(report, findings):
            warnings.append(
                f"Consistency: {section} gives a size of {size} (\"{_short(sentence)}\") that no finding measures "
                f"(findings: {known}) — verify on the images."
            )
    for section, sentence in english_sentences(report):
        warnings.append(f"Consistency: {section} has an English sentence (\"{_short(sentence)}\") in a Turkish draft.")
    for section, sentence in clinical_predictions(report):
        warnings.append(
            f"Consistency: {section} predicts a clinical exam result or prognosis "
            f"(\"{_short(sentence)}\") that imaging cannot show — keep it only if the history gives it."
        )
    for structure, asym, sym in symmetry_contradictions(report):
        warnings.append(
            f"Consistency: the draft calls the {structure} both asymmetric (\"{_short(asym)}\") "
            f"and symmetric (\"{_short(sym)}\")."
        )
    return warnings
