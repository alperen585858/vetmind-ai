"""Slices that were read two opposite ways are reported by code, not by the writer model (#485).

``app/models/reading_consistency.py`` finds the disagreement; a writer model still tends to state one
side as a fact. Here the draft gets one fixed sentence per disagreement: both readings, the findings
behind each, and that a specialist has to look. It does not say which reading is right.

A sentence of the model is replaced only when every word of it is about the disputed reading. Any other
sentence stays word for word, with the fixed sentence in the same section, and grounding still flags
it: code never rewords what the model said. A replaced sentence that gave one side is kept in
``GenerationMetadata.replaced_readings`` and shown to the radiologist. Only fresh AI text goes through
here, never a radiologist's edit.
"""

from __future__ import annotations

import re
from dataclasses import dataclass

from app.llm.grounding import INCONSISTENT_EN, INCONSISTENT_TR
from app.llm.safety_lines import split_sentences
from app.llm.structured_output import AUTO_FINDINGS_HEADER, MARKER_GROUP_RE, extract_markers, is_placeholder_text
from app.models.reading_consistency import READING_KEY, WIDER_SIDE, certain_reading, says_wider_side, text_speaks_of
from app.schemas.findings import PotentialConflict, StructuredFindings
from app.schemas.report import DraftReport, ReplacedReading

_SECTIONS = ("findings", "impression", "recommendations")
_WIDER_SIDE = WIDER_SIDE

_TOPIC = {
    "lateral_ventricle_symmetry": ("Lateral ventrikül simetrisi", "Symmetry of the lateral ventricles"),
    "lateral_ventricle_size": ("Lateral ventrikül boyutu", "Size of the lateral ventricles"),
    "midline_shift": ("Orta hat kayması", "Midline shift"),
    _WIDER_SIDE: ("Hangi lateral ventrikülün daha geniş olduğu", "Which lateral ventricle is wider"),
}
_READING_EN = {
    "asimetrik": "asymmetric", "simetrik": "symmetric", "genişlemiş": "enlarged", "normal boyutta": "normal in size",
    "kayma var": "shifted", "kayma yok": "not shifted",
    "sağ daha geniş": "right wider", "sol daha geniş": "left wider",
}
# The words of a sentence that says nothing but the disputed reading: these and those of the aspects in
# dispute. Whole words only, no stems: "izlenmelidir" is an advice, "sola" a direction, "artış" a course.
# A word that is missing here costs a repetition; one too many loses what the model said.
_COMMON = (
    r"(?:izlen|gözlen|görül)(?:mektedir|iyor|üyor|miştir|müştür|memektedir"
    r"|memiştir|medi|miyor)|saptan(?:mıştır|maktadır|mamıştır|mamaktadır|madı)|görün(?:mektedir|üyor|ümdedir)"
    r"|mevcut(?:tur)?|var|vardır|yok|yoktur|değil|değildir|ve|olup|olabilir|olası|olasıdır|şüphesi|şüpheli|şüphelidir"
)
_VENTRICLES = r"lateral|yan|ventrikül(?:ler)?(?:in|ün|de|i|ü)?"
_OF_ASPECT = {
    "lateral_ventricle_symmetry": _VENTRICLES + r"|a?simetri(?:k|ktir|si)?",
    "lateral_ventricle_size": (
        _VENTRICLES + r"|geniş(?:tir|lemiş|lemiştir|leme|lemesi)?|dilate(?:dir)?|dilatasyon|normal(?:dir)?|boyut(?:u|ta|tadır|ları|larda|lardadır)?"
        r"|sınırlar(?:da|dadır)?|içinde(?:dir)?"
    ),
    "midline_shift": r"orta|hat(?:ta)?|kayma(?:sı)?|kaymış(?:tır)?|korunmuş(?:tur)?|yerinde(?:dir)?",
    _WIDER_SIDE: _VENTRICLES + r"|sağ|sol|sağda|solda|taraf",
}
# Set phrases of one aspect whose words alone could be about another ("geniş" is the size).
_PHRASE_OF_ASPECT = {
    "lateral_ventricle_symmetry": re.compile(r"\bsimetri(?:si)? (?:korunmuş|bozulmuş)(?:tur)?\b"),
    _WIDER_SIDE: re.compile(r"\bdaha (?:geniştir|geniş|dardır|dar)\b"),
}
# A section speaks about the matter when it cites one of these findings or holds one of these stems. On
# purpose wide: wording that no pattern knows still gets both readings beside it.
_VENTRICLE_STEM = re.compile(r"ventri|hidrosef|hydroceph|simetri|symmet|geniş|dilat|enlarg", re.I)
_STEM = {"midline_shift": re.compile(r"orta\s*(?:hat|çizgi)|midline|\bşift|\bkay(?:ma|mış|dı)|shift|deviasyon|deviye|sapma", re.I)}
# "kesitler arasında", with both readings cited: the model reports the disagreement itself.
_SOME_SLICES_RE = re.compile(r"kesitler arasında|(?:bazı|diğer) kesit|across slices|some slices", re.I)
_NOT_RE = re.compile(r"\b(?:değil|yok)", re.I)  # "farklı değildir" reports no disagreement
_DIFFER_RE = re.compile(r"\b(?:farklı|tutarsız|çelişkili)\b|bazı kesit.*diğer kesit", re.I)
# What follows a replaced sentence has to start with a structure of its own. "Bu durum …", "Görünüm …" or
# "Boyutu 12 mm" lean on the sentence before them; so may anything that is not on this list.
_OWN_SUBJECT_RE = re.compile(
    r"\s*(?:[-•*]\s+)?(?:beyin|serebell|serebr|orta\s+hat|lateral\s+ventrik|yan\s+ventrik|üçüncü\s+ventrik|dördüncü\s+ventrik"
    r"|hipofiz|hipokamp|korteks|kortikal|talam|bazal|olfakt|optik|omurilik|sulkus|periventriküler)",
    re.I,
)
_DISAGREEING = (
    r"bazı|diğer|diğerlerinde|kesitler|kesitlerde|arasında|farklı|tutarsız|çelişkili|ise|olduğu|olabileceği|izlenebileceği"
    r"|(?:değerlendirilmiş|bildirilmiş)(?:tir)?|okunmuş(?:tur)?"
)
# The fixed sentence asks for this too.
_ASKS_SPECIALIST_RE = re.compile(
    r"[;,]\s*uzman(?: radyolog)? (?:kontrolü|değerlendirmesi) (?:önerilir|gerekir|gereklidir)", re.I
)
_WORD_RE = re.compile(r"[^\W_]+")
# "3. ventrikül": the number is part of the name, not a list mark or the end of a sentence. Nothing in such
# a line is replaced.
_OTHER_VENTRICLE_RE = re.compile(r"\b(?:3|4|iii|iv|üçüncü|dördüncü|third|fourth)\b\W*(?:ve\s+\S+\s+)?ventri", re.I)
_BULLET_RE = re.compile(r"^\s*(?:[-•*]\s+|\d{1,2}[.)]\s+)?")


@dataclass(frozen=True)
class _Dispute:
    key: str
    sides: tuple[tuple[str, frozenset[str]], ...]  # reading -> the draft's [F#] aliases

    @property
    def aliases(self) -> frozenset[str]:
        return frozenset().union(*(a for _, a in self.sides))

    def sentence(self, language: str) -> str:
        def cited(aliases: frozenset[str]) -> str:
            return f"[{', '.join(sorted(aliases, key=lambda a: int(a[1:])))}]"

        tr, en = _TOPIC[self.key]
        if language == "en":
            sides = ", ".join(f"{_READING_EN[name]} on some slices {cited(a)}" for name, a in self.sides)
            return f"{en} {INCONSISTENT_EN} {sides}; assessment by a specialist is required."
        sides = ", ".join(f"bazı kesitlerde {name} {cited(a)}" for name, a in self.sides)
        return f"{tr} {INCONSISTENT_TR} {sides}; uzman radyolog değerlendirmesi gerekir."

    def stated_in(self, text: str) -> bool:
        if self.key == _WIDER_SIDE:
            return says_wider_side(text)
        return text_speaks_of(text, self.key)

    def spoken_of_in(self, text: str) -> bool:
        return bool(self.aliases & set(extract_markers(text)) or _STEM.get(self.key, _VENTRICLE_STEM).search(text))

    def reported_by(self, sentence: str) -> bool:
        """The sentence itself says that slices differ, and cites both readings."""
        markers = set(extract_markers(sentence))
        differ = _SOME_SLICES_RE.search(sentence) and _DIFFER_RE.search(sentence) and not _NOT_RE.search(sentence)
        return bool(differ) and all(markers & a for _, a in self.sides)

    def one_side_cited(self, markers: set[str]) -> bool:
        return sum(bool(markers & a) for _, a in self.sides) == 1


def _dispute(conflict: PotentialConflict, alias_of: dict[str, str]) -> _Dispute | None:
    key = (conflict.group_key or "").removeprefix(READING_KEY)
    if key not in _TOPIC or not conflict.readings:
        return None
    sides = tuple(
        (name, frozenset(alias_of[i] for i in ids if i in alias_of)) for name, ids in conflict.readings.items()
    )
    return _Dispute(key, sides) if len(sides) == 2 and all(a for _, a in sides) else None


def _disputes(report: DraftReport, conflicts: list[PotentialConflict]) -> list[_Dispute]:
    alias_of = {fid: alias for alias, fid in report.citation_map.items() if alias.startswith("F")}
    return [d for c in conflicts if (d := _dispute(c, alias_of))]


def _says_only_this(sentence: str, about: list[_Dispute], admits: bool) -> bool:
    cited = {m for m in extract_markers(sentence) if m.startswith("F")}
    if len({d.key == "midline_shift" for d in about}) != 1 or not cited <= frozenset().union(*(d.aliases for d in about)):
        return False
    # "Ventriküller normal" speaks of the third and fourth too.
    if about[0].key != "midline_shift" and not re.search(r"\b(?:lateral|yan)\b", sentence, re.I):
        return False
    bare = MARKER_GROUP_RE.sub(" ", _ASKS_SPECIALIST_RE.sub(" ", sentence) if admits else sentence)
    words = "|".join([_COMMON, *(_OF_ASPECT[d.key] for d in about), *([_DISAGREEING] if admits else [])])
    bare = bare.replace("I", "ı").replace("İ", "i").lower()
    for d in about:
        if phrase := _PHRASE_OF_ASPECT.get(d.key):
            bare = phrase.sub(" ", bare)
    return all(re.fullmatch(words, w) for w in _WORD_RE.findall(bare))


def _ended(text: str) -> bool:
    bare = MARKER_GROUP_RE.sub("", text).rstrip()
    return not bare or bare.endswith((".", "!", "?", ":"))


def _rewrite(
    text: str, disputes: list[_Dispute], language: str, name: str, *, replace: bool
) -> tuple[str, list[str]]:
    """``text`` with the fixed sentences it needs, and the one-sided sentences they replace.

    Nothing is moved: a fixed sentence takes the very place of the one it replaces, else it goes to the
    end. A sentence after it ("Boyutu 12 mm …") would otherwise speak about another structure."""
    fixed = {d.key: d.sentence(language) for d in disputes}
    in_findings = name == "findings"
    present = {k for k, v in fixed.items() if v in text}
    wanted = {d.key for d in disputes if in_findings}
    replaced: list[str] = []
    lines: list[str] = []
    source = text.split("\n")
    for n, line in enumerate(source):
        bulleted = _BULLET_RE.match(line)
        lead = bulleted.group(0) if bulleted else ""
        sentences = split_sentences(line[len(lead):])
        out: list[str] = []
        changed = False
        for i, sentence in enumerate(sentences):
            if sentence.strip() in fixed.values():
                out.append(sentence)
                continue
            about = [d for d in disputes if d.stated_in(sentence) or (language == "en" and d.one_side_cited(
                set(extract_markers(sentence))))]
            admits = bool(about) and all(d.reported_by(sentence) for d in about)
            following = sentences[i + 1] if i + 1 < len(sentences) else next((x for x in source[n + 1:] if x.strip()), "")
            if (
                replace
                and language == "tr"
                # The model's own report of the disagreement gives way only in the findings.
                and (in_findings or not admits)
                and not present & {d.key for d in about}
                and not _OTHER_VENTRICLE_RE.search(line)
                and _says_only_this(sentence, about, admits)
                and (not following.strip() or _OWN_SUBJECT_RE.match(following))
                # Not one half of a sentence that is broken over two lines.
                and _ended(sentence)
                and (i > 0 or lead.strip() or n == 0 or _ended(source[n - 1]))
            ):
                out += [fixed[d.key] for d in about]
                present |= {d.key for d in about}
                changed = True
                if not admits:
                    replaced.append(sentence.strip())
                continue
            out.append(sentence)
            wanted |= {d.key for d in about}
        lines.append(f"{lead}{' '.join(out)}" if changed else line)
    # Without the fixed sentences: one of them may cite a finding of another dispute, and the answer has
    # to be the same when code reads its own draft again (``still_open``).
    own_words = text
    for v in fixed.values():
        own_words = own_words.replace(v, "")
    # An impression is where a one-sided conclusion does harm, so it does not depend on recognising one,
    # nor on a sentence that seems to report the disagreement ("… kesitler arasında tutarlı [F1, F2]").
    wanted |= {d.key for d in disputes if name == "impression" or d.spoken_of_in(own_words)}
    bullet = "- " if re.search(r"^\s*[-•*]\s", text, re.M) else ""
    lines += [f"{bullet}{v}" for k, v in fixed.items() if k in wanted - present]
    return "\n".join(lines).strip("\n"), replaced


def write_conflicts(
    report: DraftReport, conflicts: list[PotentialConflict], language: str, *, replace: bool = True
) -> None:
    """Put the fixed sentence for each disagreement in ``report``: always in the findings and the
    impression, and in recommendations that speak about it. ``replace=False`` (a revision the
    radiologist asked for) only adds: a sentence there may be the one they wanted."""
    disputes = _disputes(report, conflicts)
    if not disputes:
        return
    for name in _SECTIONS:
        section = getattr(report, name)
        if name != "findings" and is_placeholder_text(section.text):
            continue
        # The list of the imaging model's own findings: each line is what a finding says, nothing to replace.
        listed = section.text.startswith(tuple(AUTO_FINDINGS_HEADER.values()))
        text, replaced = _rewrite(section.text, disputes, language, name, replace=replace and not listed)
        if text == section.text:
            continue
        section.text = text
        section.cited_finding_ids = [
            report.citation_map[a] for a in extract_markers(text) if a.startswith("F") and a in report.citation_map
        ]
        report.generation.replaced_readings += [ReplacedReading(section=name, text=t) for t in replaced]
    if report.generation.replaced_readings:
        # A passage only a replaced sentence cited is no longer used.
        cited = {
            report.citation_map.get(a)
            for t in [report.technique.text, *(getattr(report, n).text for n in _SECTIONS),
                      *(f"[{c}]" for d in report.differentials for c in d.citations)]
            for a in extract_markers(t)
        }
        report.used_passage_ids = [i for i in report.used_passage_ids if i in cited]


def reading_conflicts(findings: StructuredFindings) -> list[PotentialConflict]:
    """The disagreements code may write down: each side with the findings that give it beyond doubt.

    One that rests on a doubtful finding only keeps the warnings it always had."""
    by_id = {f.finding_id: f for f in findings.findings}
    certain = []
    for c in findings.potential_conflicts or []:
        key = (c.group_key or "").removeprefix(READING_KEY)
        if not c.readings or key not in _TOPIC:
            continue
        readings = {
            name: [i for i in ids if i in by_id and certain_reading(by_id[i], key) == name]
            for name, ids in c.readings.items()
        }
        if all(readings.values()):
            certain.append(c.model_copy(update={"readings": readings}))
    return certain


# Any word that can be about one of these readings, or about readings at all ("F2 doğru", "kayma yok").
# Stems, wide on purpose: a note taken for one leaves the wording to the radiologist, with the warnings.
_NOTE_RE = re.compile(
    r"\bf\d+\b|ventri|hidrosef|hydroceph|simetri|symmet|geniş|dilat|\bdar|boyut|normal|sınır|\bhat|çizgi|kay(?:ma|mış|dı)|\bşift"
    r"|korun|yerinde|bozuk|bozul|\bsağ|\bsol|taraf|\bfark|eşit|çeliş|tutarsız|uyumsuz|uyuşmaz|yer değiştir|\baynı|olağan|kısm|kısım|bölüm|artefakt|deviasyon|deviye|sapma|itil|\boku(?:ma|n)|kesit|\bilk\b|ikinci|esas|doğru|yanlış|cümle|ifade|büyü|küçü"
    r"|midline|shift|enlarg|\bwid|narrow|\bsize|\bleft|\bright|\bside|slice|reading|conflict|inconsisten"
)


def still_open(
    conflicts: list[PotentialConflict], previous: DraftReport, expert_note: str, language: str
) -> list[PotentialConflict]:
    """In a revision the radiologist asks for: the conflicts, if they left the draft as code wrote it and
    do not speak about the matter in their note; otherwise none, the wording is theirs.

    Every AI draft went through ``write_conflicts``, which changes nothing the second time. If a fixed
    sentence would have to be added to the previous draft, somebody took it out or wrote about the matter
    in a section that has none."""
    note = expert_note.replace("I", "ı").replace("İ", "i").lower()
    if _NOTE_RE.search(note):
        return []
    disputes = _disputes(previous, conflicts)
    for name in _SECTIONS:
        text = getattr(previous, name).text
        if name != "findings" and is_placeholder_text(text):
            continue
        if _rewrite(text, disputes, language, name, replace=False)[0].split() != text.split():
            return []
    return conflicts
