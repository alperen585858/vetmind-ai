"""Study-wide reading consistency: the same structure read two opposite ways (#183).

The VLM reads a study in batches of a few slices. One batch may write "lateral ventricles are
symmetric", another "the right lateral ventricle is wider". Each finding sits on its own
series / SOP, so ``detect_potential_conflicts`` (grouped by SOP → series → location) never puts
them side by side, and both carry the same code (``VENTRICLE-SYMMETRY``), so code opposition
cannot tell them apart either. The draft then lists both readings as separate facts.

This module reads the finding descriptions (Turkish, as the VLM writes them) for a few aspects
of one structure, sorts each finding into one reading per aspect, and flags an aspect that has
two opposite readings anywhere in the study. Findings are never dropped or resolved: the
conflict names which findings say what, and the draft must report the disagreement.
"""

from __future__ import annotations

import re
from dataclasses import dataclass

from app.models.reading_consistency_en import ClauseReading, clause_readings, is_english
from app.models.structured_readings import field_reading, field_side, self_contradicting
from app.schemas.findings import ConflictReasonCode, Finding, PotentialConflict

# "izlenmiyor / izlenmemektedir / izlenmedi / görülmüyor / gözlemlenmemektedir / tespit edilmedi …"
# but not "izlenmektedir".
_NEGATION = re.compile(
    r"\b(yok|değil)(t[uü]r|d[iıuü]r|d[iıuü])?\b|\bolma(y[ıa]\w*|z|dı|mı[sş])|(izlen|görül|saptan|gözlen|gözlemlen|rastlan|bulun|tespit\s+edil|göster|düşündür)(m[iıuü][yr]|m[ea][dmz])"
)
# A clause that cannot be read says nothing either way.
# Words that put a size above normal: "normal sınırların hafif üzerinde", "normal ölçüleri aşıyor".
# A clause holding one is never read as normal size, however many words stand in between.
_EXCEEDS = r"üzerinde|üstünde|dışında|fazla|\baş(ıyor|mış|makta|an)\w*"
_UNREADABLE = re.compile(r"değerlendiril[ea]m|mümkün değil|görünmüyor|seçilemiyor|izlenemiyor")
# A doubt says nothing either way: "kayma dışlanamaz", "ekarte edilemez". Advice does only when it
# is about a possibility ("orta hat kayması açısından kontrol önerilir"); after a finding it leaves
# the finding as it is: "orta hat sola kaymış olduğundan kontrol önerilir" still reads as a shift.
_DOUBT = re.compile(r"dışlanama|ekarte\s+edilem")
_ADVICE = re.compile(r"önerilir|takip\s+edilmeli")
_ABOUT_A_POSSIBILITY = re.compile(r"açısından|yönünden|\biçin\b|olasılı|ihtimal|şüphe")


def _is_hedge(text: str) -> bool:
    return bool(_DOUBT.search(text) or (_ADVICE.search(text) and _ABOUT_A_POSSIBILITY.search(text)))


def _without_hedges(clause: str) -> str:
    if not _is_hedge(clause):
        return clause
    # Only the piece that holds the hedge goes ("kaymıştır ve kontrol önerilir" keeps "kaymıştır");
    # it leaves an empty place, so nothing reads across it as if it were next door.
    kept = []
    for part in clause.split(","):
        if _is_hedge(part):
            pieces = _HEDGE_PIECE_SPLIT.split(part)
            part = " , ".join(_before_the_hedge(piece) if _is_hedge(piece) else piece for piece in pieces)
        kept.append(part)
    return ",".join(kept)


def _before_the_hedge(piece: str) -> str:
    """'orta hat sola kaymış olduğundan klinik korelasyon için kontrol önerilir' keeps the finding:
    what ends with a finished statement before the hedge stays, the rest goes."""
    hedge = _DOUBT.search(piece) or _ADVICE.search(piece)
    stop = hedge.start() if hedge else len(piece)
    ends = [m.end() for m in _FINISHED.finditer(piece, 0, stop)]
    return piece[: ends[-1]] if ends else ""


_FINISHED = re.compile(
    r"\b\w+(m[ıiuü][sş](t[ıiuü]r)?|[dt][ıiuü]r|mekte(dir)?|makta(dır)?)\b|\bolduğundan\b|\bnedeniyle\b"
)
_HEDGE_PIECE_SPLIT = re.compile(r"\s+(?:ve|olup)\s+|\s*[()]\s*")
_CLAUSE_SPLIT = re.compile(r"[.;]\s*|\s+(?:ancak|fakat|ama)\s+")


def _fold(text: str) -> str:
    folded = (text or "").replace("I", "ı").replace("İ", "i").lower()
    if ENGLISH_READINGS:
        folded = _MIDLINE_HYPHEN.sub("midline", folded)  # "mid-line shift"
    return _ORTA_HAT_HYPHEN.sub("orta hat", folded)  # "orta-hat kayması"


_ORTA_HAT_HYPHEN = re.compile(r"orta-hat")
_MIDLINE_HYPHEN = re.compile(r"\bmid-line\b")


@dataclass(frozen=True)
class _Aspect:
    key: str
    label: str
    structure: re.Pattern[str]
    normal_label: str
    abnormal_label: str
    normal: re.Pattern[str]
    abnormal: re.Pattern[str]
    # A comma-separated part about something else ("L7-S1 kayma"): its abnormal word is not this aspect's.
    elsewhere: re.Pattern[str] | None = None


_LATERAL_VENTRICLES = re.compile(r"lateral\s+ventrik|yan\s+ventrik")
_OTHER_VENTRICLES = re.compile(r"\b(3|4|üçüncü|dördüncü)\.?\s*(ve\s+(3|4)\.?\s*)?ventrik")

ASPECTS: tuple[_Aspect, ...] = (
    _Aspect(
        key="lateral_ventricle_symmetry",
        label="lateral ventrikül simetrisi",
        structure=_LATERAL_VENTRICLES,
        normal_label="simetrik",
        abnormal_label="asimetrik",
        # simetrik, simetriktir, simetrisi; "eşit / benzer genişlikte", "genişlikleri eşit"
        # (not "eşit olmayan", "eşit değil")
        normal=re.compile(
            r"\bsimetri(k\w*|si)?\b(?!\s*(değil|bozuk))|\b(eşit|benzer)\s+(genişlik|boyut)\w*+(?!\s+(olmay|değil))"
            r"|genişlik\w*\s+eşit\b(?!\s+(olmay|değil))"
        ),
        # "daha geniş", "soldan (daha) geniş", "sol … daralmış", "taraflar arası fark" (denied later:
        # "fark izlenmedi")
        abnormal=re.compile(
            r"asimetri|simetri(si)?\s+bozu(?!lma(mı|dı|z))|(kıyasla|oranla|nazaran)\s+(daha\s+)?(geniş|büyük|dar|küçük)|simetrik\s+değil|daha\s+(geniş|büyük|dar|küçük)"
            r"|\b(sağ|sol)dan\s+(\w+\s+){0,2}(geniş(?!le(me(mi|di|z)|miyor))|büyük|dar|küçük|fazla(?!\s+\w+m[ae]m[ıi][şs]))|\b(sağ|sol)\s+(\w+\s+){0,2}daral(?!ma(mı|dı|z)|mıyor)"
            r"|\b(eşit|benzer)\s+(genişlik|boyut)\w*\s+olmay|genişlik\w*\s+eşit\s+(olmay|değil)"
            r"|taraflar\s+arası\s+fark"
        ),
    ),
    _Aspect(
        key="lateral_ventricle_size",
        label="lateral ventrikül boyutu",
        structure=_LATERAL_VENTRICLES,
        normal_label="normal boyutta",
        abnormal_label="genişlemiş",
        # "normal boyutta / genişlikte", "boyutları / genişliği normal", "geniş değil", "genişlememiş"
        # ("daha geniş değil" compares the sides and says nothing about size)
        normal=re.compile(
            # "normal" itself, not "normalden (fazla)" nor "normal sınırın üstünde / değerlerin üzerinde"
            rf"normal\s+(boyut|sınır|varyant|genişlik)(?![^,;]*({_EXCEEDS}))"
            # "boyutları normal / normaldir", not "normalden" (a comparison)
            rf"|(boyut|genişli[kğ])\w*\s+(\w+\s+){{0,2}}normal(?!den|in\b)(?![^,;]*({_EXCEEDS}))"
            # "normalin üst / alt sınırında": still within normal
            r"|normalin\s+(üst|alt)\s+sınır"
            r"|(?<!daha\s)(?<!sağdan\s)(?<!soldan\s)(?<!kadar\s)(?<!ventrikülden\s)geniş\s+değil|genişle(me(mi[sş]|di|z|yen)|miyor)"
            r"|(genişli[kğ]|boyut)\w*\s+(\w+\s+){0,2}art(ma(mı[sş]|dı|z)|mıyor)"
        ),
        # Not the width noun ("genişlik", "genişliği") nor a comparison ("daha geniş", "soldan geniş").
        abnormal=re.compile(
            r"(?<!daha\s)(?<!sağdan\s)(?<!soldan\s)(?<!kıyasla\s)(?<!oranla\s)(?<!nazaran\s)(?<!ventrikülden\s)(?<!kadar\s)geniş(?!\s*değil)(?!li[kğ])(?!le(me(mi[sş]|di|z|yen)|miyor))\w*|boyut\w*\s+(\w+\s+)?art(?!ma(mı|dı|z)|mıyor)|dilat"
            # "genişliği artmış", "genişliğinde artış" (not "artmamış")
            r"|genişli[kğ]\w*\s+(\w+\s+){0,2}art(?!ma(mı|dı|z)|mıyor)"
            # "normalden fazla / geniş / belirgin artmış", "normal sınırların üzerinde"
            r"|normal(den|in)\s+(\w+\s+){0,2}(fazla|geniş|büyük|art|üzerinde|üstünde)|normal\w*\s+(\w+\s+){0,4}(" + _EXCEEDS + ")"
            r"|ventrikülomegali|hidrosefal"
        ),
    ),
    _Aspect(
        key="midline_shift",
        label="orta hat kayması",
        # "Şift" names the midline on its own ("şift izlenmiyor"); "kayma" only in a sentence or
        # finding about the midline, since the structure is checked first.
        structure=re.compile(r"orta\s*hat|\bşift"),
        normal_label="kayma yok",
        abnormal_label="kayma var",
        # "orta hat korunmuş / normal / yerinde / düz / düzgün / düzdür / simetrik"; only the midline's
        # own words may sit between ("orta hat yapısı / çizgisi / (falx)"), not "ventriküller";
        # "orta hatta yerleşmiş"; "şiftsiz". Not "düzensiz", not "korunmamış"; "… değil" in
        # _clause_reading.
        normal=re.compile(
            r"orta\s*hat\w*\s+((yapı\w*|çizgi\w*|konum\w*|\([^)]*\))\s+){0,2}"
            r"(korun(?!m[aı])|normal|yerinde|ortada|düz(gün|dür)?\b|simetrik)"
            r"|\bfal[kx]\w*\s+(\w+\s+)?orta\s*hatta\b"
            r"|orta\s*hatta\s+yerleş|\bşiftsiz|\bkaymasız"
            # Denied shift verbs: "kaymamış / kaymamıştır / kaymamaktadır / kaymadı / kaymıyor / kaymaz".
            r"|\bkay(ma(m|d[ıi]|dan|z\b)|m[ıi]yor)|yer\s+değiştirme(m|d|z)"
            # "şift / kayma olmaksızın": only the shift word right before it; "kitle etkisi olmaksızın" is not.
            r"|\b(şift|kay(ma|mış))\w*\s+olmaksızın"
        ),
        # A denial later in the clause turns these into "kayma yok" ("şift izlenmemektedir").
        abnormal=re.compile(
            r"orta\s*hat\w*\s+(\S+\s+){0,3}((?!kay(ma(m|d[ıi]|dan|z\b)|m[ıi]yor))kay(ma|mış)(?!sız)(?!\w*\s+olmaksızın)|yer\s+değiştir(?!me(m|d|z))|deviasyon|devi[ey])"
            r"|\bşift(?!siz)(?!\w*\s+olmaksızın)\w*|\b(?!kay(ma(m|d[ıi]|dan|z\b)|m[ıi]yor))kay(ma|mış|dı)(?!sız)(?!\w*\s+olmaksızın)\w*"
        ),
        # "T2" alone is the sequence, so thoracic levels only as a range ("T12-L1").
        elsewhere=re.compile(r"\b[lcs]\d|\bt\d+\s*-\s*[lt]?\d|lomber|torakal|servikal|sakral|vertebra|omur|\bdisk|spondil"),
    ),
)
ASPECTS_BY_KEY: dict[str, _Aspect] = {a.key: a for a in ASPECTS}

_SIDE_TOKEN = re.compile(r"\b(sağ|sol)\w*")
# The side compared with: "sol tarafa göre", "sol lateral ventriküle kıyasla / oranla", "sola nazaran",
# "sağ lateral ventrikülden (daha geniş)".
_REFERENCE_SIDE = re.compile(
    r"\s*((?!sağ|sol)\w+\s+){0,2}(göre|kıyasla|oranla|nazaran|aksine|tersine)\b|\s+((lateral|yan)\s+)?ventrik\w*(den|dan)\b"
)
_ABLATIVE_SIDE = re.compile(r"(sağ|sol)(dan|den)$")  # "soldan daha geniş": the side compared with
# "sola şift", "orta hat sola kaymış": the direction of a shift, not a ventricle's side.
_SHIFT_AFTER = re.compile(r"\s+(\w+\s+)?(kay|şift|deviye|deviasyon|yer\s+değiştir)")
_VENTRICLE_AFTER = re.compile(r"\s+(lateral|yan)\s+ventrik")
_SIDE_CUE = re.compile(
    r"geniş(?!li[kğ])|asimetri|\bdar\b|daral|büyük|küçük"
    r"|genişli[kğ]\w*\s+(\w+\s+){0,2}(art(?!ma(mı|dı|z)|mıyor)|fazla)"
)
# A denied cue names no wider side: "sağ daha geniş değil", "sağ lateral ventrikül genişlememiş".
_DENIED_SIDE_CUE = re.compile(
    r"(geniş|büyük|dar|küçük|fazla)\w*\s+değil|genişle(me(mi[sş]|di|z|yen)|miyor)|daral(ma(mı[sş]|dı|z)|mıyor)"
)
_BOTH_SIDES = re.compile(r"\b(sağ\s+(ve|veya|ya\s+da|ile)\s+sol|sol\s+(ve|veya|ya\s+da|ile)\s+sağ|her\s+iki)\b")
_NARROW_CUE = re.compile(r"\bdar\b|daral|küçük")


# Checklist findings start with the item's label: "Lateral ventriküller (boyut, simetri): …".
_CHECKLIST_LABEL = re.compile(r"^([^:(]{0,80})\([^)]*\):\s*")


def _clauses(text: str) -> list[str]:
    # The item's name stays ("orta hat (şift): korunmuş" → "orta hat korunmuş"); the words in
    # parentheses go, since "(boyut, simetri)" names aspects and says nothing about them.
    body = _CHECKLIST_LABEL.sub(r"\1", _fold(text), count=1)
    return [c for c in _CLAUSE_SPLIT.split(body) if c and c.strip()]


def _clause_reading(clause: str, aspect: _Aspect) -> str | None:
    """'normal', 'abnormal' or None for one clause."""
    clause = _without_hedges(clause)
    if not clause.strip() or _UNREADABLE.search(clause):
        return None
    abnormal = next((m for m in aspect.abnormal.finditer(clause) if not _elsewhere(clause, m, aspect)), None)
    if abnormal:
        # "genişleme veya asimetri yok": the abnormal word is denied later in the clause.
        reach = _denial_reach(clause, abnormal.end())
        if _NEGATION.search(clause, abnormal.end(), reach):
            return "normal"
        rest = clause[reach:]
        if rest and _NEGATION.search(rest) and (aspect.abnormal.search(rest) or aspect.normal.search(rest)):
            # "lateral ventriküller sağa kaymış, orta hat kayması yok": a later statement denies the
            # same aspect, so the clause says both.
            return None
        # "ilk kesitte simetrik, ikinci kesitte asimetrik", "kaymamıştır, sola şift": both ways.
        normal = aspect.normal.search(clause)
        if (
            normal
            and not _TOPIC_NOUN.fullmatch(normal.group(0))
            and not _DENIED_WORD.match(clause, normal.end())
            and not _overlaps(normal, abnormal)
        ):
            return None
        return "abnormal"
    normal = aspect.normal.search(clause)
    if normal:
        # "orta hat düz değil", "normal değildir": the normal word itself is denied, so neither way.
        return None if _DENIED_WORD.match(clause, normal.end()) else "normal"
    return None


# A part that ends in a predicate is a statement of its own, and a denial after it does not reach
# back: "lateral ventriküller asimetrik, kitle etkisi izlenmedi", "orta hat sola kaymış olup …
# simetrik olmayıp", "sola şift mevcut ve …". A part that is only a noun is a list item:
# "asimetri, kitle etkisi veya şift izlenmedi", "genişleme ve asimetri yok" deny them all.
_STATEMENT_END = re.compile(
    r"(\w+(m[ıiuü][sş]|[dt][ıiuü]r)|\b(a?simetrik|geniş|dar|büyük|küçük|belirgin|var|mevcut|dilate?"
    r"|üzerinde|üstünde|dışında|fazla|sınır(lar)?[ıi]nda|normal|sınırlarda|düz|ortada|önerilir|edilmeli(dir)?))\s*$"
)
_PART_BOUNDARY = re.compile(r",|\s+(ve|olup|ile\s+birlikte)\s+")
_LIST_GOES_ON = re.compile(r"\b(veya|ya\s+da|ve|ile)\b")


def _denial_reach(clause: str, start: int) -> int:
    """Where a denial found after ``start`` stops reaching back to it.

    "olup" always closes a statement; a part ending in a predicate is a statement; a comma closes a
    noun-only part unless the list goes on after it ("asimetri, kitle etkisi veya şift izlenmedi").
    """
    for boundary in _PART_BOUNDARY.finditer(clause, start):
        if boundary.group(1) == "olup" or _STATEMENT_END.search(clause, 0, boundary.start()):
            return boundary.start()
        if boundary.group(0) == ",":
            following = clause[boundary.end():].split(",", 1)[0]
            conjunction = _LIST_GOES_ON.search(following)
            # The list goes on only if the conjunction comes before any statement of its own:
            # "asimetri, kitle etkisi veya şift izlenmedi" but not "daralma, kitle etkisi yok ve …".
            if not conjunction or _NEGATION.search(following, 0, conjunction.start()):
                return boundary.start()
    return len(clause)


# For reading sides a finding noun also closes a statement: "sol ventrikülde daralma ve sağ lateral
# ventrikül daha geniş" is two of them.
_SIDE_STATEMENT_END = re.compile(
    _STATEMENT_END.pattern + r"|\b(daralma|genişleme|dilatasyon|asimetri|değil(dir)?|yok(tur)?)\s*$"
)
_PLURAL_VENTRICLES = re.compile(r"ventrikül(ler|leri)\b")


def _statement_parts(clause: str) -> list[str]:
    """Comma parts, each split again after a finished statement: "sağ daha geniş ve sol taraf daha
    dar" is two statements, "sağ ve sol lateral ventrikül" is one."""
    parts: list[str] = []
    for part in clause.split(","):
        last = 0
        for boundary in _PART_BOUNDARY.finditer(part):
            if boundary.group(0) != "," and (
                boundary.group(1) == "olup" or _SIDE_STATEMENT_END.search(part, last, boundary.start())
            ):
                parts.append(part[last : boundary.start()])
                last = boundary.end()
        parts.append(part[last:])
    return parts


# "lateral ventrikül simetrisi … farklı / bozulmuş": the name of the aspect, not a reading of it.
_TOPIC_NOUN = re.compile(r"simetri(si)?")


def _overlaps(a: re.Match[str], b: re.Match[str]) -> bool:
    return a.start() < b.end() and b.start() < a.end()


# "normal değil", "normal konumda değil", "simetrik olmayıp", "yerinde olmayan"
_DENIED_WORD = re.compile(r"\w*(\s+\w+)?\s+(değil|olma(y[ıa]\w*|z|dı|mı[sş]))")


def _elsewhere(clause: str, match: re.Match[str], aspect: _Aspect) -> bool:
    """The abnormal word sits in a comma-separated part about another structure."""
    if aspect.elsewhere is None:
        return False
    end = match.end() - 1
    start = clause.rfind(",", 0, end) + 1
    stop = clause.find(",", end)
    return bool(aspect.elsewhere.search(clause[start : stop if stop != -1 else len(clause)]))


# English readings are switched off. Four independent reviews found English wordings the rules
# read the opposite way ("There is no mass effect, midline shift or herniation." as a shift), and
# patching wordings did not end. Until the model gives these answers as fields instead of prose,
# an English finding gives no reading here, so no conflict is raised from English text. The
# English rules stay in reading_consistency_en.py, tested and measured
# (scripts/reading_rules_eval.py --english); switch them on only with that scorecard showing no
# reversed reading on text they were not written against.
ENGLISH_READINGS = False

# The structures in English: "lateral ventricles", "midline" / "falx".
_EN_LATERAL_VENTRICLES = re.compile(r"lateral\s+ventric")
_EN_MIDLINE = re.compile(r"\bmidline\b|\bfalx\b")


def _about(finding: Finding, aspect: _Aspect) -> bool:
    text = _fold(f"{finding.anatomical_location} {finding.description}")
    if aspect.structure.search(text):
        return True
    english = _EN_LATERAL_VENTRICLES if aspect.structure is _LATERAL_VENTRICLES else _EN_MIDLINE
    if ENGLISH_READINGS and english.search(_dotted(text)):
        return True
    # "Beyin" location + VENTRICLE-* code: the lateral ventricles unless 3rd / 4th are named.
    return (
        aspect.structure is _LATERAL_VENTRICLES
        and finding.finding_code.upper().startswith("VENTRIC")
        and ("ventrik" in text or (ENGLISH_READINGS and "ventric" in text))
        and not _OTHER_VENTRICLES.search(text)
        and not (ENGLISH_READINGS and _ENGLISH_OTHER_VENTRICLES.search(text))
    )


_ASPECT_FIELD = {"lateral_ventricle_symmetry": "symmetry", "lateral_ventricle_size": "size", "midline_shift": "midline"}


# A Turkish letter or word: the clause is Turkish or mixed, and the Turkish rules read it first.
_TURKISH = re.compile(
    r"[çğıöşü]|\b(ve|ile|veya|yok|de[gğ]il\w*|var|mevcut|olup|izlen\w*|g[oö]r[uü]l\w*|saptan\w*|kay(ma|mı)\w*"
    r"|ventrik[uü]l\w*|orta\s+hat\w*|sa[gğ]\w*|sol\w*)\b"
)


def _english_only(clause: str) -> bool:
    """English with no Turkish word: read with the English rules only. The Turkish ones would
    take "dilated" for "dilate" and miss its denial ("not dilated")."""
    clause = _dotted(clause)
    return is_english(clause) and not _TURKISH.search(clause)


def _dotted(clause: str) -> str:
    """English capitals fold to "ı" in _fold ("THE MIDLINE" → "the mıdlıne"); read them as "i"."""
    return clause.replace("ı", "i")


def _turkish_silent(clause: str) -> bool:
    """A clause the English rules read: English only, or mixed English the Turkish rules found
    nothing in (no Turkish reading word, denial, hedge, side or "cannot be assessed")."""
    if _english_only(clause):
        return True
    if not is_english(clause):
        return False
    if _NEGATION.search(clause) or _UNREADABLE.search(clause) or _DOUBT.search(clause) or _ADVICE.search(clause):
        return False
    if _SIDE_TOKEN.search(clause):
        return False
    return not any(a.normal.search(clause) or a.abnormal.search(clause) for a in ASPECTS)


def _english(clauses: list[str]) -> list[ClauseReading | None]:
    """English readings for the clauses the Turkish rules are silent on; None for the others."""
    if not ENGLISH_READINGS:
        return [None] * len(clauses)
    if not any(_turkish_silent(c) for c in clauses):
        return [None] * len(clauses)
    readings = clause_readings([_dotted(c) for c in clauses])
    return [r if _turkish_silent(c) else None for c, r in zip(clauses, readings, strict=True)]


def finding_reading(finding: Finding, aspect: _Aspect) -> str | None:
    """One reading per finding; a finding that says both ways (or neither) gives none.

    A field the model answered comes first, in any language; when the finding's own text reads
    the other way it gives none. Without a field, the text rules read it as before."""
    answered, reading = _field_result(finding, aspect)
    return reading if answered else _text_reading(finding, aspect)


def _field_result(finding: Finding, aspect: _Aspect) -> tuple[bool, str | None]:
    """(the model answered a field the check uses, the reading it gives). Fields that contradict
    each other or the finding's own text give no reading; the text is then not read either."""
    if not _field_applies(finding, aspect):
        return False, None
    if aspect is ASPECTS[0] and self_contradicting(finding):
        return True, None
    field = field_reading(finding, aspect.key)
    if field is None:
        return False, None
    if aspect is ASPECTS[0] and field == "normal" and _text_side(finding):
        return True, None  # symmetric field, the text names a wider side
    text = _text_reading(finding, aspect)
    return True, field if text in (None, field) else None


def _side_result(finding: Finding) -> tuple[bool, str | None]:
    if not _field_applies(finding, ASPECTS[0]):
        return False, None
    if self_contradicting(finding) or finding.wider_ventricle == "NONE" or finding.ventricle_symmetry == "SYMMETRIC":
        return True, None  # contradicting fields, or symmetric / neither side wider (also when the text names one)
    field = field_side(finding)
    if field is None:
        return False, None
    if _text_reading(finding, ASPECTS[0]) == "normal":
        return True, None  # a wider side in the field, symmetric in the text
    text = _text_side(finding)
    return True, field if text in (None, field) else None


def field_text_disagrees(finding: Finding) -> bool:
    """The model filled a reading field that counts here, and it says the opposite of the
    finding's own Turkish text or of another field: the check then took no reading from it."""
    for aspect in ASPECTS:
        answered, reading = _field_result(finding, aspect)
        if answered and reading is None:
            return True
    # A wider side in the field against the text's own wider side (or its "symmetric").
    answered, side = _side_result(finding)
    return answered and side is None and field_side(finding) is not None


def field_answered(finding: Finding) -> bool:
    """The model filled a reading field the check uses on this finding (agreeing or not)."""
    return any(_field_result(finding, a)[0] for a in ASPECTS) or _side_result(finding)[0]


def field_text_disagreements(findings: list[Finding]) -> int:
    """How many findings' fields disagree with their own text or with each other."""
    return sum(field_text_disagrees(f) for f in findings)


def check_readings(finding: Finding) -> tuple[str | None, ...]:
    """Every reading the cross-slice check takes from one finding (fields and text)."""
    return (*(finding_reading(finding, a) for a in ASPECTS), wider_side(finding))


def field_check_reading(finding: Finding, key: str) -> str | None:
    """The reading the cross-slice check takes from the finding's fields alone ("normal" /
    "abnormal", or "sağ" / "sol" for the wider side); None when it takes none from them."""
    if key == "lateral_ventricle_wider_side":
        return _side_result(finding)[1]
    return _field_result(finding, ASPECTS_BY_KEY[key])[1]


# English (and a few more Turkish) words of a finding outside the brain, for the fields only.
# Words of a finding outside the brain, for the fields only. A strong one (the spine itself, an
# organ) always keeps the field from counting, even next to a brain word: when in doubt the field
# is ignored and today's text rules read the finding, which never adds a reading.
_STRONG_NOT_BRAIN = re.compile(
    r"\b(spine|spinal|omurga\w*|omur\w*|vertebra\w*|dis[ck]\w*|ivdd|lumbar|lomber|thoracolumbar|torakolomber"
    r"|sacral|sakral|spondil\w*|nucleus\s+pulposus|abdom\w*|karin\w*|batin\w*|pelvi\w*|mesane\w*|bladder"
    r"|mediast\w*|thorax|toraks|sternum|trache\w*|trake\w*|esophag\w*|[oö]zofag\w*|hemithorax|g[oö][gğ][uü]s\w*"
    r"|lung\w*|akci[gğ]er\w*|liver|karaci[gğ]er\w*|kidney\w*|b[oö]brek\w*|laryn\w*|larenks|pharyn\w*|farenks"
    r"|chest|pleura\w*|plevra\w*|rib|ribs|kaburga\w*|diaphragm\w*|diyafram\w*|stomach|mide\w*)\b"
    r"|\b[lcst]\d+\s*-\s*[lcst]?\d"
)
# Weak ones also appear in brain findings ("midline shift with subfalcine herniation", "cervical
# region not assessed"): a word that names only the brain outweighs them.
_WEAK_NOT_BRAIN = re.compile(
    r"\b(herniat\w*|protrusion|extrusion|bulg\w*|cervical|servikal|torakal|thoracic|neck|boyun\w*|cord)\b"
)
# Cerebrospinal fluid is named in spine findings too: it is not a brain word.
_CSF = re.compile(r"\b(cerebro-?spinal|serebro-?spinal|beyin\s*-?\s*omurilik)\w*")
_BRAIN = re.compile(
    r"\b(brain|beyin\w*|cerebr\w*|serebr\w*|falx|falks\w*|subfalc\w*|subfalks\w*|hemispher\w*|hemisfer\w*"
    r"|intra-?cranial|intrakraniyal|cranium|kranyum|kafa\s*i[cç]\w*|foramen\s+magnum|tentori\w*"
    r"|(frontal|parietal|temporal|occipital|oksipital|piriform)\s+(lobe|lob\w*|cortex|korteks)"
    r"|(posterior|caudal|kaudal|rostral|middle|orta|arka)\s+(cranial\s+|kraniyal\s+)?fossa\w*"
    r"|cerebell\w*|serebell\w*|telencephal\w*|telensefal\w*|diencephal\w*|diensefal\w*|thalam\w*|talam\w*"
    r"|mesencephal\w*|mezensefal\w*|midbrain|pons|medulla\s+oblongata|pituitar\w*|hipofiz\w*"
    r"|basal\s+ganglia|bazal\s+gangli\w*|brainstem|brain\s+stem|beyin\s+sap\w*"
    r"|uncal\s+hernia\w*|unkal\s+hernia\w*|tonsillar\s+hernia\w*|tonsiller\s+hernia\w*)\b"
)
# A heart finding is never about the brain's midline, whatever ventricle it names ("sağ ventrikül").
_CARDIAC = re.compile(r"\b(kalp|kardiy\w*|heart|cardiac|myocard\w*|miyokard\w*)\b")
_MID_LINE = re.compile(r"\bmid[\s-]+line\b")
_HEART = re.compile(
    r"\b(kalp|kardiy\w*|heart|cardiac|myocard\w*|miyokard\w*|hipertrofi\w*|hypertroph\w*|atri\w*|septal"
    r"|thorax|toraks)\b"
)


def _field_applies(finding: Finding, aspect: _Aspect) -> bool:
    return field_applies(finding.finding_code, finding.anatomical_location, finding.description, aspect.key)


def field_applies(code: str, location: str, description: str, aspect_key: str) -> bool:
    """A field counts only on a finding about its structure, named in Turkish or English: the
    lateral ventricles for the ventricle fields, the midline for midline_shift. A model that fills
    the fields on a mass in the frontal lobe gives no reading there. Naming the structure is a much
    narrower question than reading what the text says about it, so this works in both languages."""
    text = _fold(f"{location} {description}")
    dotted = _MID_LINE.sub("midline", _dotted(text))  # "mid-line", "mid line"
    if aspect_key == "midline_shift":
        midline = ASPECTS_BY_KEY["midline_shift"]
        # Not a spine or body finding ("L4-L5 orta hat disk", "midline disc extrusion, lumbar
        # spine", "midline abdominal mass"): its midline is not the brain's.
        plain = _dotted(text)
        brain = _BRAIN.search(_CSF.sub(" ", plain)) or _LATERAL_VENTRICLES.search(text) or _EN_LATERAL_VENTRICLES.search(dotted)
        if _CARDIAC.search(plain) or _STRONG_NOT_BRAIN.search(plain) or _CSF.search(plain):
            return False
        weak = (midline.elsewhere is not None and midline.elsewhere.search(text)) or _WEAK_NOT_BRAIN.search(plain)
        if weak and not brain:
            return False
        return bool(midline.structure.search(text) or _EN_MIDLINE.search(dotted))
    lateral = bool(_LATERAL_VENTRICLES.search(text) or _EN_LATERAL_VENTRICLES.search(dotted))
    if lateral:
        return True
    # "Beyin" location + VENTRICLE-* code naming the ventricles, unless the 3rd / 4th are named.
    return (
        code.upper().startswith("VENTRIC")
        and ("ventrik" in text or "ventric" in dotted)
        and not _HEART.search(dotted)
        and not _OTHER_VENTRICLES.search(text)
        and not _ENGLISH_OTHER_VENTRICLES.search(dotted)
    )


def applied_field_values(finding: Finding) -> tuple[str | None, ...]:
    """The four fields, each only where it counts on this finding: a stray field on a finding
    about something else is left out, so it does not keep two answers apart."""
    lateral = _field_applies(finding, ASPECTS[0])
    midline = _field_applies(finding, ASPECTS_BY_KEY["midline_shift"])
    return (
        finding.ventricle_symmetry if lateral else None,
        finding.ventricle_size if lateral else None,
        finding.wider_ventricle if lateral else None,
        finding.midline_shift if midline else None,
    )


def _text_reading(finding: Finding, aspect: _Aspect) -> str | None:
    if not _about(finding, aspect):
        return None
    clauses = _clauses(finding.description)
    if not ENGLISH_READINGS and any(_english_only(c) for c in clauses):
        # Off: a finding with an English sentence gives nothing. Dropping only that sentence would
        # let the Turkish one stand alone where the two together said both ways.
        return None
    readings = {r for r in (_clause_reading(c, aspect) for c in clauses if not _english_only(c)) if r}
    attr = _ASPECT_FIELD[aspect.key]
    readings |= {r for e in _english(clauses) if e and (r := getattr(e, attr))}
    return readings.pop() if len(readings) == 1 else None


def wider_side(finding: Finding) -> str | None:
    """'sağ' / 'sol': the lateral ventricle a finding calls the wider one, if it names exactly one.
    The model's field first, as in finding_reading."""
    answered, side = _side_result(finding)
    return side if answered else _text_side(finding)


def _text_side(finding: Finding) -> str | None:
    if not _about(finding, ASPECTS[0]):
        return None
    clauses = _clauses(finding.description)
    if not ENGLISH_READINGS and any(_english_only(c) for c in clauses):
        return None
    sides = _wider_sides([c for c in clauses if not _english_only(c)])
    for e in _english(clauses):
        if e:
            sides |= e.sides
    return sides.pop() if len(sides) == 1 else None


def _wider_sides(clauses: list[str]) -> set[str]:
    """Per comma part: "sol lateral ventrikül daralmış, sağ daha geniş" names one side twice."""
    sides: set[str] = set()
    for clause in clauses:
        clause = _without_hedges(clause)
        if _UNREADABLE.search(clause):
            continue
        clause_sides: set[str] = set()
        parts = _statement_parts(clause)
        for i, part in enumerate(parts):
            side = _part_side(part)
            if (
                side is None
                and i
                and _SIDE_CUE.search(part)
                and not _named_sides(part)
                # not into "lateral ventriküller …" (both), nor from a part that denies something
                and not _PLURAL_VENTRICLES.search(part)
                and not _NEGATION.search(parts[i - 1])
                # only from a bare subject ("Sağ lateral ventrikül, …"), not from a statement
                and not _SIDE_STATEMENT_END.search(parts[i - 1])
            ):
                # "Sağ lateral ventrikül, sol lateral ventriküle göre daha geniş": the subject is
                # in the part before.
                side = _part_side(f"{parts[i - 1]},{part}")
            if side:
                clause_sides.add(side)
        if len(clause_sides) == 1 and _other_side_unexplained(parts, next(iter(clause_sides))):
            # "sağ tarafta belirgin, sol da hafif genişlemiş": the other side is named with nothing
            # that says it is the smaller one, so which is wider is not read here.
            clause_sides = set()
            continue
        if not clause_sides:
            clause_sides = _main_clause_side(clause)
        sides |= clause_sides
    return sides


def _other_side_unexplained(parts: list[str], side: str) -> bool:
    other = "sol" if side == "sağ" else "sağ"
    return any(
        other in {m.group(1) for m in _named_sides(part)} and not _SMALLER_OR_NORMAL.search(part)
        for part in parts
    )


# What a part about the other side says that makes it the smaller or the normal one.
_SMALLER_OR_NORMAL = re.compile(
    r"normal|olağan|simetri|\bdar\b|daral|küçük|kompres|bası|silin|korun|değil|yok|izlenme|"
    r"görülme|saptanma|ol(ma|mı)|genişle(me(mi[sş]|di|z|yen)|miyor)|göre|kıyasla|oranla|nazaran|"
    r"aksine|tersine|(den|dan)\b|ventrikül(den|dan)|ile\b|kadar|karşılaştır|arasında|her\s+iki|"
    # the other side belongs to something else: "sağ frontal kitle nedeniyle sol … genişleme"
    r"kitle|lezyon|nedeniyle|bağlı|hemisfer|frontal\s+(?!horn)|parietal|oksipital\s+(?!horn)|talamus"
)


def _main_clause_side(clause: str) -> set[str]:
    """Where the parts name no side, the rule main has always used: a side cue in the clause and one
    side named ("lateral ventriküller asimetrik, sol daha belirgin"), the other side for a narrow
    cue. Not when the clause denies something, compares, says the sides are equal or names a shift
    direction, where that rule read the wrong side."""
    if _LESION.search(clause):  # "sağ frontal kitle, … ventriküller asimetrik": the lesion's side
        return set()
    # The shift's direction counts as a side named, as on main ("sağ …, orta hat sola kaymış" names
    # two); its piece is then left out, so it is not taken for a ventricle.
    pieces = _PIECE_SPLIT.split(clause)
    shift_sides = {m.group(1) for p in pieces if _SHIFT_PART.search(p) for m in _SIDE_TOKEN.finditer(p)}
    clause = ",".join(p for p in pieces if not _SHIFT_PART.search(p))
    if (
        not _MAIN_SIDE_CUE.search(_DENIED_SIDE_CUE.sub(" ", clause))
        or _DENIED_SIDE_CUE.search(clause)
        or _NEGATION.search(clause)
        or _MAIN_SIDE_VETO.search(clause)
    ):
        return set()
    # the side compared with ("sola göre", "sağ lateral ventrikülden") is not the wider one
    named = {m.group(1) for m in _named_sides(clause)}
    if len(named) != 1 or (shift_sides and shift_sides != named):
        return set()
    side = named.pop()
    if _NARROW_CUE.search(clause):
        side = "sol" if side == "sağ" else "sağ"
    return {side}


_MAIN_SIDE_CUE = re.compile(r"geniş|asimetri|\bdar\b|daral|büyük|küçük")
_MAIN_SIDE_VETO = re.compile(
    r"\bkadar\b|\bile\s+(aynı|eşit|benzer)|\baz\b|azal|eşit|\bsimetrik\b|\b(sağ|sol)dan\s+(sağ|sol)a\b|"
    r"kay|şift|deviye|deviasyon|yer\s+değiştir|orta\s+hat"
)
_LESION = re.compile(r"kitle|lezyon|infarkt|hemisfer|tümör|kanama|hematom|\bkist|apse|ödem|\blob")
_PIECE_SPLIT = re.compile(r",|\s+(?:ve|olup|ile\s+birlikte)\s+")
_SHIFT_PART = re.compile(r"orta\s+hat|şift|kayma|kaymış|deviye|deviasyon|yer\s+değiştir")


def _named_sides(part: str) -> list[re.Match[str]]:
    """Side words that name a side, not the one compared with ("soldan", "sola göre")."""
    return [
        m
        for m in _SIDE_TOKEN.finditer(part)
        if not _REFERENCE_SIDE.match(part, m.end())
        and not _ABLATIVE_SIDE.match(m.group(0))
        and not _SHIFT_AFTER.match(part, m.end())
    ]


_EQUAL_TO = re.compile(r"\bkadar\b|\bile\s+(aynı|eşit|benzer)")


def _part_side(part: str) -> str | None:
    # A denial after the side cue names no side: "soldan daha geniş izlenmemektedir", "… geniş
    # olmayıp simetrik". One before it does not: "eşit genişlikte olmayıp sağ daha geniş".
    if _EQUAL_TO.search(part):  # "sağ lateral ventrikül kadar geniş": the same width, no wider side
        return None
    cue = _SIDE_CUE.search(_DENIED_SIDE_CUE.sub(" ", part))
    if cue and _NEGATION.search(part, cue.start()):
        return None
    if not _SIDE_CUE.search(_DENIED_SIDE_CUE.sub(" ", part)) or _BOTH_SIDES.search(part):
        return None
    tokens = _named_sides(part)
    named = {m.group(1) for m in tokens}
    if len(named) > 1:
        # "Sol frontal lezyona bağlı sağ lateral ventrikül daha geniş": the side of the ventricle.
        named = {m.group(1) for m in tokens if _VENTRICLE_AFTER.match(part, m.end())}
    if len(named) != 1:
        return None
    side = named.pop()
    if _NARROW_CUE.search(part):  # "sol taraf daha dar" → the right one is wider
        side = "sol" if side == "sağ" else "sağ"
    return side


def _text_about(text: str, aspect: _Aspect) -> bool:
    folded = _fold(text)
    if aspect.structure.search(folded):
        return True
    # "Ventriküller asimetrik": the lateral ventricles unless 3rd / 4th are named.
    return aspect.structure is _LATERAL_VENTRICLES and "ventrik" in folded and not _OTHER_VENTRICLES.search(folded)


# Where a report sentence turns to another reading or another subject. Not "ve"/"veya":
# "genişleme veya asimetri yok" denies both, and splitting it would lose the denial.
_PART_SPLIT = re.compile(r"\s*(?:[;/]|,(?![^\[\]]*\]))\s*|\s+(?:olup|ancak|fakat|ama)\s+")  # not inside [F1, F2]


# A draft in English names the structure in English; its readings are not read (Turkish only).
# Words that name an aspect without naming the structure ("asimetri ile uyumlu",
# "consistent with asymmetry"). Not generic words like "daha büyük", "geniş" or "shift":
# "lezyon daha büyük" is not about the ventricles.
_TOPIC_WORDS = {
    "lateral_ventricle_symmetry": re.compile(r"simetri|symmetr"),
    "lateral_ventricle_size": re.compile(r"ventrikülomegali|hidrosefal|ventriculomegaly|hydroceph"),
    "lateral_ventricle_wider_side": re.compile(r"(?!)"),
    # "kayma" alone: only ever asked when a midline conflict exists, so not a slipped vertebra.
    "midline_shift": re.compile(r"orta\s*hat|\bşift|\bkay(ma|mış)|midline"),
}
_ENGLISH_VENTRICLES = re.compile(r"ventric")
_ENGLISH_OTHER_VENTRICLES = re.compile(r"\b(third|fourth|3rd|4th)\b")


def mentions_structure(text: str, key: str) -> bool:
    """Whether a report sentence (Turkish or English) names an aspect's structure or one of its
    readings: "lateral ventriküller …", "asimetri ile uyumlu", "consistent with asymmetry" (#485)."""
    wider = key == "lateral_ventricle_wider_side"
    aspect = ASPECTS[0] if wider else next((a for a in ASPECTS if a.key == key), None)
    if aspect is None:
        return False
    folded = _fold(text)
    if _OTHER_VENTRICLES.search(folded) or _ENGLISH_OTHER_VENTRICLES.search(folded):
        return False
    if _text_about(text, aspect) or _TOPIC_WORDS[key].search(folded):
        return True
    return key != "midline_shift" and bool(_ENGLISH_VENTRICLES.search(folded))


def split_parts(text: str) -> list[str]:
    """A report sentence cut where it turns to another reading or subject (see _PART_SPLIT)."""
    return [p for p in _PART_SPLIT.split(text) if p and p.strip()]


def reading_parts(text: str, key: str) -> list[tuple[str, str | None]]:
    """A report sentence cut into parts, each with the reading of one aspect it states (#485).

    The reading is a name the conflict uses ("asimetrik", "kayma yok", "sağ daha geniş") or None.
    Empty list: the sentence is not about the aspect. Turkish wording only, like the detector."""
    wider = key == "lateral_ventricle_wider_side"
    aspect = ASPECTS[0] if wider else next((a for a in ASPECTS if a.key == key), None)
    if aspect is None or not _text_about(text, aspect):
        return []
    names = {"normal": aspect.normal_label, "abnormal": aspect.abnormal_label}
    out: list[tuple[str, str | None]] = []
    for part in split_parts(text):
        folded = _fold(part)
        reading: str | None
        if wider:
            sides = _wider_sides([folded])
            reading = f"{sides.pop()} daha geniş" if len(sides) == 1 else None
        else:
            found = _clause_reading(folded, aspect)
            reading = names[found] if found else None
        out.append((part, reading))
    return out


def sentence_readings(text: str, key: str) -> set[str]:
    """The readings of one aspect a report sentence states. Two: it gives both (#485)."""
    return {r for _, r in reading_parts(text, key) if r}


def _conflict(
    n: int,
    *,
    key: str,
    label: str,
    readings: dict[str, list[Finding]],
    location: str,
) -> PotentialConflict:
    members = [f for group in readings.values() for f in group]
    models = {f.source_model for f in members}
    counts = " / ".join(f"{name} ({len(group)} bulgu)" for name, group in readings.items())
    return PotentialConflict(
        conflict_id=f"reading-{n}",
        finding_ids=[f.finding_id for f in members],
        anatomical_location_key=location,
        reason=f"OLASI ÇELİŞKİ KORUNDU: kesitler arasında zıt okuma — {label}: {counts}",
        reason_codes=[
            (ConflictReasonCode.MULTI_MODEL if len(models) > 1 else ConflictReasonCode.SINGLE_MODEL).value,
            ConflictReasonCode.OPPOSING_READINGS.value,
        ],
        group_key=f"reading:{key}",
        readings={name: [f.finding_id for f in group] for name, group in readings.items()},
    )


def detect_reading_conflicts(findings: list[Finding]) -> list[PotentialConflict]:
    """Aspects read two opposite ways across the study. Marks the findings' conflict group."""
    conflicts: list[PotentialConflict] = []
    for aspect in ASPECTS:
        normal: list[Finding] = []
        abnormal: list[Finding] = []
        for f in findings:
            reading = finding_reading(f, aspect)
            if reading == "normal":
                normal.append(f)
            elif reading == "abnormal":
                abnormal.append(f)
        if normal and abnormal:
            conflicts.append(
                _conflict(
                    len(conflicts) + 1,
                    key=aspect.key,
                    label=aspect.label,
                    readings={aspect.abnormal_label: abnormal, aspect.normal_label: normal},
                    location=aspect.label.rsplit(" ", 1)[0],
                )
            )
    by_side: dict[str, list[Finding]] = {}
    for f in findings:
        side = wider_side(f)
        if side:
            by_side.setdefault(side, []).append(f)
    if len(by_side) == 2:
        conflicts.append(
            _conflict(
                len(conflicts) + 1,
                key="lateral_ventricle_wider_side",
                label="hangi lateral ventrikül daha geniş",
                readings={"sağ daha geniş": by_side["sağ"], "sol daha geniş": by_side["sol"]},
                location="lateral ventrikül",
            )
        )
    for conflict in conflicts:
        ids = set(conflict.finding_ids)
        for f in findings:
            if f.finding_id in ids:
                f.conflict_group_id = conflict.conflict_id
    return conflicts
