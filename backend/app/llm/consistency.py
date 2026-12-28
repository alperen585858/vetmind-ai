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

# Every phrase these patterns must read, and must leave alone, is written in tests/test_rule_vocabulary.py.
# "sol", "solda", "solundan", "soldakinin" … but not "solunum" (breathing); "sağ", "sağında" … but not "sağlam".
_CASE = r"(?:d[ae](?:n|ki\w*|d[ıi]r)?)"
_LEFT_RE = re.compile(rf"\bsol(?:['’]?(?:{_CASE}|a|u(?:n(?:a|{_CASE})?)?))?(?!\w)|\bleft\b|\bsinist\w*", re.I)
_RIGHT_RE = re.compile(
    rf"\bsağ(?:['’]?(?:{_CASE}|a|ı(?:n(?:a|{_CASE})?)?))?(?!\w)|\bright\b|\bdext(?:er|r[aiu]|ral|rum)\b|\bdekst(?:er|ra)\b",
    re.I,
)
_BILATERAL_RE = re.compile(
    r"\bbilat(?:eral\w*|\b)|\biki ?taraf\w*|\bçift taraf\w*|\b(?:iki|çift) ?yan(?:lı|da|dan|daki)\b|\bsağlı\s+sollu\b",
    re.I,
)
# Words that are "both sides" only when no single side is named: "Sol C6-C7 ... her iki son plak" and
# "Left ...; both adjacent endplates" stay left. "simetrik olmayan" / "non-symmetric" are not both sides.
_WEAK_BILATERAL_RE = re.compile(
    r"\bher iki\b|\bboth\b|\bsimetri\w*\b(?!\s+(?:değil|olmayan))|(?<!not )(?<!non-)(?<!non )\bsymmetr\w*",
    re.I,
)
# How the patient lay or the beam went ("sağ lateral grafide", "left lateral recumbency"), not where the
# lesion is. "sağ lateral ventrikül" stays a side.
_PROJECTION_RE = re.compile(
    r"\b(?:(?:sağ|sol|left|right)\s*(?:ve|and|/|&|,)\s*)?(?:sağ|sol|left|right)\s+"
    r"(?:yan\s+yat\w*|lateral\s+(?:(?:ve|and|/|&)\s+(?:VD|DV|ventrodorsal|dorsoventral)\s+)?"
    r"(?:grafi|radyogra|projeksiyon|dek[üu]bit|yatış|rek[uü]mb|çekim|radiogra|recumben|decubit|projection|view)\w*)",
    re.I,
)
# Where something is pushed ("orta hat sola kaymış", "shift to the left"), not where the lesion is.
_SHIFT_RE = re.compile(
    r"\b(?:sol|sağ)(?:dan\s+(?:sol|sağ))?(?:a|una|ına|\s+tarafa)\s+"
    r"(?:(?:doğru|hafif|belirgin|minimal|yaklaşık|\d[\d.,]*|mm\S*|cm\S*)\s+){0,4}"
    r"(?:kay(?:ma|mış|an|dığ)\w*|it(?:il|mekte|miş|en)\w*|devi\w*|yer\s+değiş\w*|şift\w*|shift\w*|deplas\w*|sapma\w*|sapmış\w*)"
    r"|\b(?:shift|deviat|displac|push)\w*\s+(?:[\w.]+\s+){0,3}?(?:to|towards?)\s+the\s+(?:left|right)\b"
    r"|\b(?:left|right)ward\w*",
    re.I,
)


_PLACE_PUNCT_RE = re.compile(r"[,;:()]")


def place_without_sides(location: str) -> str:
    """A location text with "sol" / "sağ" / "left" / "right" taken out: "Sol frontal lob" -> "frontal lob".

    "Bilateral" stays: it says something else than one side.
    """
    text = _RIGHT_RE.sub(" ", _LEFT_RE.sub(" ", location))
    return " ".join(_PLACE_PUNCT_RE.sub(" ", text).replace("İ", "i").lower().split())  # "İ": see location_key


def names_one_side(location: str) -> bool:
    """The text says "sol" / "sağ" / "left" / "right" itself."""
    return bool(_LEFT_RE.search(location) or _RIGHT_RE.search(location))


def _shift_sides(text: str) -> set[str]:
    """Sides something is pushed towards: the last side of each phrase ("soldan sağa" is right)."""
    found = (re.findall(r"sol|sağ|left|right", m.group(0).lower())[-1] for m in _SHIFT_RE.finditer(text))
    return {"left" if side in ("sol", "left") else "right" for side in found}


def _place_sides(text: str) -> set[str]:
    """Sides that say where something is; projections and the direction of a shift do not."""
    text = _SHIFT_RE.sub(" ", _PROJECTION_RE.sub(" ", text))
    if _BILATERAL_RE.search(text):
        return {"left", "right"}
    out = set()
    if _LEFT_RE.search(text):
        out.add("left")
    if _RIGHT_RE.search(text):
        out.add("right")
    if len(out) != 1 and _WEAK_BILATERAL_RE.search(text):
        return {"left", "right"}
    return out


def _sides(text: str) -> set[str]:
    """Where the text puts something; the direction of a shift only when it names no place."""
    return _place_sides(text) or _shift_sides(text)


def sides_in(text: str) -> set[str]:
    """Sides ("left" / "right") a text puts something on; both for bilateral."""
    return _sides(text)


def side_slip(said: list[str], known: list[str]) -> tuple[str, str] | None:
    """(side said, side known) when ``said`` names one side and ``known`` only the other.

    A place is compared with a place and a shift with a shift: a mass on the right pushes the
    midline to the left, and saying so is no contradiction."""
    for read in (_place_sides, _shift_sides):
        ours = set().union(*map(read, said))
        theirs = set().union(*map(read, known))
        if len(ours) == 1 and len(theirs) == 1 and ours != theirs:
            return next(iter(ours)), next(iter(theirs))
    return None


# Dog / cat vertebral column in order: C1–C7, T1–T13, L1–L7, S1–S3.
_SEGMENTS = {"C": (0, 7), "T": (7, 13), "L": (20, 7), "S": (27, 3)}
_LETTER = r"(?:T[Hh]|[CTLS])"
_LEVEL = rf"{_LETTER}\s?\d{{1,2}}"
# "T1-T2 ağırlıklı", "T1 ve T2 sekansları": MR weightings, not vertebrae. "T13 - 12 mm" is a size.
_NOT_VERTEBRAE = r"(?!\s*(?:ağırlıklı|weighted|sekans|sequence|sinyal|signal|seri|görüntü|image|mm\b|cm\b))"
# "T13-L1", "L4–L5", "T12-13", "Th13-L1", "C2-C3-C4"; not "T2/STIR" (a slash is a sequence, not a span).
# In words: "T13 ile L1 arası", "T13'ten L1'e", "T13 to L1".
_SPAN_RE = re.compile(
    rf"\b{_LEVEL}(?:\s*[-–—]\s*{_LETTER}?\s?\d{{1,2}}\b)+{_NOT_VERTEBRAE}"
    rf"|\b{_LEVEL}\s+(?:ile|ila)\s+{_LEVEL}\b(?=\s+ara)"
    rf"|\b{_LEVEL}(?:['’]?[td][ea]n|\s+(?:to|through))\s+{_LEVEL}\b{_NOT_VERTEBRAE}"
)
_PART_RE = re.compile(rf"({_LETTER})?\s?(\d{{1,2}})")
# A single level counts only next to a spine word: "T2" alone is usually an MR sequence.
_SPINE_WORD = r"(?:vertebra|omur|disk|disc|seviye|düzey|level|intervertebral|spinöz|spinous)"
_LIST_RE = re.compile(
    rf"\b(?:{_LEVEL}\s*(?:,|/|&|\b(?:ve|ile|veya|and|or)\b)\s*){{0,12}}{_LEVEL}\b(?=\s*{_SPINE_WORD})"
    rf"|\b(?:vertebra|seviye|düzey|level)\s+{_LEVEL}\b",
    re.I,
)
# T1 and T2 are the usual sequence names; every other level also counts with a case ending ("L4'te") or
# next to a part of a vertebra ("L4 korpusunda").
_PLAIN_RE = re.compile(
    rf"\b(?!T[Hh]?\s?[12]\b){_LEVEL}\b"
    r"(?=\s+(?:korpus|cismi|spinal|segment|lamina|pedik|faset|facet|foramen|transvers|nerve root|sinir kök|body|end ?plate|son plak)"
    r"|(?<!S\d)['’][td][ea](?:n|ki\w*)?\b)",
    re.I,
)
_ORDINAL_RE = re.compile(
    r"(?<![\w.,])(\d{1,2})(?:\.|st|nd|rd|th)\s*"
    r"(?:(servikal|cervical)|(tora[ks]\w*|thoracic)|(lomber|lumbar)|(sakral|sacral))\s+(?:vertebra|omur(?!ga|il))\w*",
    re.I,
)


def _ordinal(letter: str, number: str) -> int | None:
    start, count = _SEGMENTS[letter[0].upper()]
    n = int(number)
    return start + n if 1 <= n <= count else None


def _listed(text: str) -> list[tuple[str, int]]:
    """The levels of a list like "T12, T13 ve L1 vertebra". T1 / T2 count only beside a neighbour or
    right before the spine word: in "T2, L3 düzeyinde" the T2 is a sequence."""
    found = [(f"{a.upper()}{n}", o) for a, n in re.findall(rf"({_LETTER})\s?(\d{{1,2}})", text, re.I) if (o := _ordinal(a, n))]
    kept: list[tuple[str, int]] = []
    for name, o in reversed(found):
        if not kept or o not in (8, 9) or abs(kept[-1][1] - o) == 1:
            kept.append((name, o))
    return kept[::-1]


def _levels(text: str) -> list[tuple[str, int, int]]:
    """(as written, first, last) vertebral spans in ``text``, markers removed."""
    text = MARKER_GROUP_RE.sub(" ", text)
    out: list[tuple[str, int, int]] = []
    for m in _SPAN_RE.finditer(text):
        letter, reached = "", []
        for part, number in _PART_RE.findall(m.group(0)):
            letter = part or letter
            reached.append(_ordinal(letter, number))
        known = [o for o in reached if o is not None]
        if len(known) == len(reached):
            out.append((m.group(0), min(known), max(known)))
    rest = _SPAN_RE.sub(" ", text)
    for m in _LIST_RE.finditer(rest):
        out.extend((name, o, o) for name, o in _listed(m.group(0)))
    rest = _LIST_RE.sub(" ", rest)
    for m in _PLAIN_RE.finditer(rest):
        out.extend((name, o, o) for name, o in _listed(m.group(0)))
    for m in _ORDINAL_RE.finditer(rest):
        letter = next(seg for seg, word in zip("CTLS", m.groups()[1:]) if word)
        ordinal = _ordinal(letter, m.group(1))
        if ordinal is not None:
            out.append((m.group(0), ordinal, ordinal))
    return out


def levels_in(text: str) -> set[tuple[int, int]]:
    """Vertebral spans (first, last) a text names, in column order."""
    return {(first, last) for _, first, last in _levels(text)}


def _finding_text(f: object) -> str:
    return " ".join(filter(None, (getattr(f, "anatomical_location", ""), getattr(f, "description", ""))))


def finding_sides(f: object) -> set[str]:
    """Sides ("left" / "right") a finding's location and description name; both for bilateral."""
    return _sides(_finding_text(f))


def finding_levels(f: object) -> list[tuple[int, int]]:
    """Vertebral spans (first, last) a finding's location and description name, in column order."""
    return sorted(levels_in(_finding_text(f)))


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
            known = [_finding_text(f) for _, f in cited]
            if not known or not all(_sides(text) for text in known):
                continue
            slip = next(filter(None, (side_slip([clause], known) for clause in _positive_clauses(s))), None)
            if slip:
                out.append((name, s, *slip))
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
# "12 mm", "1,2 cm", "12 x 8 mm", "12-14 mm", "12 milimetrelik" (every number of a chain takes the unit at
# its end; bounded, or a repeated "1-1-1-…" is scanned again from every number). Not "12 mm²" or "3 santimetreküp".
_SIZE_RE = re.compile(
    rf"(?:(?<=Ø)|(?<![\w.,]))({_NUM}(?:(?:\s*[x×*]\s*|[-–—]|\s+(?:by|to|ila)\s+){_NUM}){{0,4}})\s*"
    r"(mm|cm|mili(?:metre|m)|santi(?:metre|m)|millimet(?:er|re)s?|centimet(?:er|re)s?)(?:l[iı]k\w*)?\b",
    re.I,
)
# Technique numbers are not lesion sizes.
_NOT_A_SIZE_RE = re.compile(
    r"kesit|kalınlı|slice|thickness|aralı[kğ]|gap|spacing|FOV|field of view|matris|matrix|vo(?:ks|x)el|\bslab\b"
    r"|kolimasyon|collimat|rekonstr|reconstr",
    re.I,
)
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


# Structures of the reading checklists (app/imaging/systematic_checklist.py): how a sentence names
# one, and what in the checklist or a finding shows that it was assessed (None: the same words).
# tests/test_draft_basis_checks.py checks that every checklist line is covered.
_REVIEWABLE: tuple[tuple[re.Pattern[str], re.Pattern[str]], ...] = tuple(
    (re.compile(said, re.I), re.compile(basis or said, re.I))
    for said, basis in (
        # spine
        (r"\bomurili[kğ]\w*(?!\s+bas[ıi])|\bspinal (?:cord|kord)\w*|\bmedulla spinalis\b", None),
        (r"\bomurga\w*(?!\s+dış)|\bvertebralar\w*|\bvertebrae\b|\bkemik yapı\w*|\bosseous\b",
         r"(?:omur|vertebra\w*) (?:gövde|cisi?m)|\bvertebral bod|\bvertebrae\b|\bhizalan|\balignment\b"
         r"|\bkemik|\bbone\b|\bkalvaryum|\bcalvari|\biskelet"),
        (r"\bbas[ıi](?:s[ıi])?\b|\btaşma\w*|\bkompres\w*|\bcompress\w*",
         r"\bbas[ıi]|\btaşma|\bkompres|\bcompress|\bomurili[kğ]|vertebral kanal|spinal cord|vertebral canal"),
        (r"\bdisk\w*|\bdis[ck]s?\b|\b[CTL]\d{1,2}\s*[-–]\s*[CTLS]?\d{1,2}\b", r"\bdisk|\bdis[ck]s?\b"),
        (r"(?:vertebral|spinal) (?:kanal|canal)\w*", None),
        (r"\bepidural\w*", None),
        (r"BOS halka\w*|\bsubaraknoid\w*|\bsubarachnoid\b|\bCSF\b", None),
        (r"\bsiringo\w*|\bsyring\w*|sıvı boşlu[ğk]\w*", None),
        (r"\bhizalan\w*|malalign\w*|\beğrili[kğ]\w*|\balignment\b", None),
        (r"eklem çıkıntı\w*|eklem patoloj\w*|\bfaset\w*|\barticular process\w*|\bfacet\w*", None),
        (r"(?:omur|vertebra\w*) (?:gövde|cisi?m)\w*|\buç plak\w*|\bvertebral bod\w*|\bendplate\w*", None),
        (r"sinir kök\w*|\bforamen(?:ler|a)\w*|\bnerve root\w*|\bforamina\b", None),
        (r"\bmeninks\w*|\bmeninge\w*|\bmeninges\b", None),
        (r"lumbosakral\w*|kauda ekina\w*|\blumbosacral\b|\bcauda equina\b", None),
        (r"kraniyoservikal\w*|\batlas\b|\baksis\b|\bcraniocervical\b", None),
        (r"\bparaspinal\w*|deri alt[ıi]\w*|\bsubcut\w*", None),
        (r"\baort\w*|büyük damar\w*|\bgreat vessel\w*", None),
        (r"kemik ili[kğ]\w*|\bbone marrow\b", None),
        (r"kontrast(?:lı)?(?: sonrası)?(?: \w+)? tutul\w*|\benhancement\b", None),
        (r"\borgan\w*|idrar kese\w*|\bmesane\w*|\bböbrek\w*|\buterus\w*|\bba[ğg]ırsak\w*|\bbladder\b|\bkidney\w*",
         None),
        (r"görüntü alanı ve seviye|görüntü alanındaki diğer yapı\w*", None),
        # brain
        (r"\bventrikül\w*|\bventricle\w*", None),
        (r"\borta hat\w*|\bfalks\w*|\bmidline\b", None),
        (r"kitle etkisi|\bsulkus\w*|\bmass effect\b|\bsulc\w*", None),
        (r"\bkorteks\w*|beyaz cevher\w*|beyin parankim\w*|\bcortex\b|\bwhite matter\b|\bbrain parenchyma\b",
         r"korteks|beyaz cevher|beyin parankim|cortex|white matter|brain parenchyma|serebral|cerebral"),
        (r"\bserebell\w*|\bcerebell\w*", None),
        (r"beyin sap\w*|\bbrain ?stem\b", None),
        (r"kaudal fossa\w*|foramen magnum\w*|\bcaudal fossa\b", None),
        (r"ekstra-?aksiyel\w*|\bextra-?axial\b", None),
        (r"\bkalvaryum\w*|\bkafatası\w*|\bcalvari\w*|\bskull\b", None),
        # thorax
        (r"\bakciğer\w*|\blungs?\b|\bpulmonary\b", None),
        (r"\bplevra\w*|\bpleura\w*", None),
        (r"\bkardiyak\w*|\bkalp\w*|\bcardiac\b|\bheart\b", None),
        (r"\bmediasten\w*|\bmediastin\w*", None),
        (r"\btrakea\w*|\bbronş\w*|\btrachea\w*|\bbronch\w*", None),
        (r"toraks duvar\w*|\biskelet\w*|\bthoracic wall\b", None),
    )
)
_SEEN = r"(?:izlen|saptan|görül|gözlen|tespit edil|bildiril|rastlan)"
_NOT_SEEN = _SEEN + r"m[ae](?:d[ıi]|m[ıi]ş|mekte|makta)\w*"
# "normal" counts only as the verdict on the structure ("normaldir", "normal sınırlarda"), not where it
# describes something else ("normal konumundan yer değiştirmiştir").
_NORMAL_RE = re.compile(
    r"\b(?:normal|olağan|doğal)(?:dir|d[ıi]r)\b"
    r"|\b(?:normal|olağan|doğal)\b(?=\s*(?:\[[^\]]*\]\s*)*(?:$|[.,)]|(?:ve|olup|fakat|ancak)\b))"
    r"|\b(?:normal|olağan|doğal)\s+(?:(?!dış)\w+\s+){0,2}?"
    r"(?:sinyal|sınır|görünüm|boyut|genişli|konum|kalınlı|yüksekli|şekil|şekl|intensite|özelli|çap|yapı|yoğunlu"
    r"|kalibre|kontur|hacim|hacm|dizilim|büyüklü|ölçü)(?:(?!\w*dış)\w*)(?:de|da|te|ta)(?:d[ıi]r|t[ıi]r)?\b"
    r"|\b(?:normal|olağan|doğal)\s+görünüm(?:lü(?:dür)?\b|(?=\s*(?:\[[^\]]*\]\s*)*(?:$|[.,)])))"
    r"|\b(?:normal|olağan|doğal)\s+(?:(?!dış)\w+\s+)?(?:izlen|görün|görül|gözlen)(?:ir|ür|mekte|üyor|iyor|miş|müş|di|dü)\w*"
    r"|(?:^|:|\bof)\s*(?:-\s*)?normal\s+(?:[a-z]+\s+){0,3}?(?:signal|appearance|height|size|width|calib(?:er|re)|contour"
    r"|shape|position|alignment|thickness)\b(?=\s*(?:\[[^\]]*\]\s*)*(?:$|[.,)]|(?:and|in|on|at)\b))"
    r"|\b(?:normal|olağan|doğal)\s+olarak\s+değerlendiril(?:miş|di|mekte)\w*"
    r"|\b(?:has|have|shows?)\s+(?:a\s+)?normal\b"
    r"|\b(?:is|are|appears?|remains?)\s+(?:(?:within|otherwise|entirely|grossly|largely)\s+){0,2}normal\b"
    r"|\bkorunmuş(?:tur)?\b(?!\s+değil)|\baçıktır\b"
    r"|\b" + _NOT_SEEN + r"|\b(?:anormallik|patoloji|lezyon|değişiklik|bulgu|özellik|bas[ıi](?:s[ıi])?|daralma"
    r"|şift\w*|tutulum\w*)\s+(?:yok(?:tur)?\b|bulunma(?:mak|m[ıi]ş|d[ıi])\w*)"
    r"|\bunremarkable\b|\bpreserved\b"
    r"|\bno\b[^.]{0,60}\b(?:seen|identified|observed|detected|present)\b",
    re.I,
)
# Phrases that look like the above but say the opposite, or speak about the history. They are taken out
# first: an abnormal finding must never be sent back to the writer as a baseless "normal".
_NOT_A_NORMAL_RE = re.compile(
    r"\b(?:normal|olağan|doğal|korunmuş)(?:(?!\s+(?:ve|olup|fakat|ancak|ama|dış\w*)\b)[^.;,]){0,40}?\b(?:değil\w*|olma[dy]\w*|" + _NOT_SEEN + r")"
    r"|\b(?:normal|olağan|doğal)\s+ve\s+\w+\s+değil\w*"
    r"|(?:\b(?:not|no longer|neither)|n['’]t)\b(?:\s+(?!and\b|but\b)\w+){0,3}?\s+(?:normal|unremarkable|preserved)\b"
    r"|\bno normal\b|\bloss of normal\b"
    r"|\bthan normal\b|\b(?:normal|olağan) ve anormal\b"
    r"|\b(?:BOS|subaraknoid|epidural yağ)(?:\s+(?:halka|sinyal|mesafe|aralı|boşlu)\w*){0,2}(?:\s+(?:net|belirgin|tam)(?:\s+olarak)?)?\s+" + _NOT_SEEN +
    r"|\bno (?:CSF|subarachnoid|epidural fat)(?:\s+(?:signal|space))?\s+(?:is|are)\b"
    r"|\b(?:öykü|anamnez)\w*[^.;]{0,60}?\b(?:bildiril|belirtil)m[ae]\w+|\bno history of\b[^.;]*",
    re.I,
)
_REVIEWED = ("no_abnormality_seen", "abnormality_suspected")


def unsupported_normals(report: DraftReport, findings: StructuredFindings) -> list[tuple[str, str]]:
    """(section, sentence) calling a structure normal that the reading never assessed."""
    basis = " \n".join(
        [f"{i.region} {i.note}" for i in (getattr(findings, "systematic_review", None) or []) if i.status in _REVIEWED]
        + [_finding_text(f) for f in findings.findings]
    )
    return [
        (name, s)
        for name, text in _section_texts(report)
        for s in _sentences(text)
        if any(
            _NORMAL_RE.search(_NOT_A_NORMAL_RE.sub(" ", clause))
            and any(said.search(clause) and not known.search(basis) for said, known in _REVIEWABLE)
            for clause in s.split(";")
        )
    ]


_STATED_AS_FACT_RE = re.compile(
    r"\bmevcut(?:tur\b|(?=\s*(?:\[|[.;,]|$|ve\b|olup\b)))|\bvardır\b"
    r"|\b(?:izlen|gözlen|saptan|bulun|görül|tespit edil)(?:mekte|makta|miş|mış|müş|di|dı|dü)(?:dir|dır|tir|tır|tür)?\b"
    r"|\b(?:is|are) (?:present|seen|identified|observed|noted)\b|\bconfirmed\b",
    re.I,
)
_HEDGED_RE = re.compile(
    r"şüphe\w*|\bolası\w*|\w*(?:abil|ebil)\w*|\bmuhtemel\w*|\bdüşündür\w*|\bbelirsiz\w*|\buyumlu\b(?!\s+olarak)|\blehine\b"
    r"|\b(?:compatible|consistent) with\b"
    r"|\bsuspect\w*|\bpossib\w*|\bmay\b|\bmight\b|\blikely\b|\bsuggest\w*",
    re.I,
)


def is_hedged(text: str) -> bool:
    """The text words something as suspected or possible."""
    return bool(_HEDGED_RE.search(text))


_UNCERTAIN = {"suspected", "possible", "uncertain"}


def _status(finding: object) -> str:
    status = getattr(finding, "finding_status", None)
    return str(getattr(status, "value", status))


def _states_as_fact(sentence: str) -> bool:
    """A hedge counts only for the statement it belongs to: in "ödem mevcuttur ve meninjiom ile uyumlu
    olabilir" the diagnosis is hedged, the oedema is not."""
    start = 0
    for m in _STATED_AS_FACT_RE.finditer(sentence):
        start = max(start, sentence.rfind(";", 0, m.start()) + 1)
        if not _HEDGED_RE.search(sentence[start : m.end()]):
            return True
        start = m.end()
    return False


def certainty_upgrades(report: DraftReport, findings: StructuredFindings) -> list[tuple[str, str]]:
    """(section, sentence) stating as fact what every finding it cites gives as uncertain."""
    out = []
    for name, text in _section_texts(report):
        for s in _sentences(text):
            if not _states_as_fact(s):
                continue
            cited = _cited_findings(report, findings, s)
            if cited and all(_status(f) in _UNCERTAIN for _, f in cited):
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
        for section, sentence in unsupported_normals(report, findings):
            warnings.append(
                f"Consistency: {section} calls a structure normal (\"{_short(sentence)}\") that the image "
                "reading did not assess — verify on the images."
            )
        for section, sentence in certainty_upgrades(report, findings):
            warnings.append(
                f"Consistency: {section} states an uncertain finding as certain (\"{_short(sentence)}\")."
            )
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
