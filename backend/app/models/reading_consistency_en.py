"""English wording for the slice-reading rules (``app.models.reading_consistency``).

With ``VETMIND_LLM_REPORT_LANGUAGE=en`` the VLM writes its findings in English, and the Turkish
rules read none of them, so two slices that disagree are never flagged. This module reads the
same four aspects from English text with the same conventions as the Turkish rules:

- relative width ("the right is wider") is symmetry and the wider side, not size;
- enlargement of both ventricles is size, not symmetry;
- "possible" still reads; "cannot be excluded" and advice about a possibility do not;
- a clause that says both ways, or cannot be assessed, gives no reading;
- a part about another structure ("right frontal mass", "L7-S1") gives none.

It is called only for a clause the Turkish rules gave nothing for and that holds English words,
so Turkish readings never change. Readings use the Turkish module's names: "normal" /
"abnormal" per aspect, "sağ" / "sol" for the wider side.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field

# --- words that mark a clause as English --------------------------------------------------------

_ENGLISH_WORD = re.compile(
    r"\b(the|is|are|of|no|not|with|without|and|on|to|appears?|seen|shift(ed)?|midline|ventricles?|ventricular"
    r"|symmetric\w*|asymmetr\w*|enlarg\w*|dilat(ed|ation|ion)|wider|larger|preserved|normal\s+in"
    r"|ventriculomegaly|hydroceph\w*)\b"
)


def is_english(clause: str) -> bool:
    return bool(_ENGLISH_WORD.search(clause))


# --- normalising ----------------------------------------------------------------------------------

_CONTRACTIONS = re.compile(r"\b(is|are|was|were|do|does|did|has|have|had)n['’]t\b")
# "is not / do not appear / has not" → "not": the verb before a denial does not stop it.
_AUX_NOT = re.compile(r"\b(?:is|are|was|were|do|does|did|has|have|had|can|could|will|would)\s+not\b")
_NOT_APPEAR = re.compile(r"\bnot\s+(?:appear|seem|look|show|demonstrate|reveal|exhibit)s?(?:\s+to\s+be)?\b")
# "unremarkable in size and symmetry": one statement, not two parts.
_TIMES_AS = re.compile(
    r"\b(twice|half|double|\w+\s+times|\d+(?:\.\d+)?\s*(?:x|times|%))\s+as\s+(?:wide|large|big|broad)\s+as\b", re.I
)
def _times_as(m: re.Match[str]) -> str:
    """"twice as wide as" → wider than; "half / 50% / 0.7 times as wide as" → narrower than."""
    how = m.group(1).lower()
    number = re.match(r"\d+(?:\.\d+)?", how)
    if how == "half" or (number and float(number.group(0)) < (100 if "%" in how else 1)):
        return "narrower than"
    return "wider than"


_NOT_EVENLY = re.compile(r"\b(?:is\s+|are\s+)?not\s+(?:symmetrically|equally|evenly|uniformly)\b")
_SIZE_AND = re.compile(r"\b(size|width)\s+and\s+(symmetry|shape|configuration|morphology)\b")


def _normalise(clause: str) -> str:
    text = _CONTRACTIONS.sub(r"\1 not", clause.replace("’", "'"))
    text = re.sub(r"\bcannot\b", "can not", text)
    text = _NOT_APPEAR.sub("not", text)
    text = _SIZE_AND.sub(r"\1 \2", text)
    text = _NOT_EVENLY.sub("asymmetrically", text)
    text = _TIMES_AS.sub(_times_as, text)
    # "can not be assessed" keeps its verb: _UNREADABLE and _DOUBT read it before the denial is folded.
    return text


# --- what a clause cannot be read for -------------------------------------------------------------

# Not a reading of this study: unsure, cannot be judged, or a change since a previous study
# ("has resolved", "is unchanged"). The whole clause gives nothing.
_UNSURE = re.compile(
    r"\bunable\s+to\b|\b(?:difficult|hard)\s+to\b|\bunclear\b|\bnot\s+clear\b|\buncertain\b|\bwhether\b"
    r"|\bif\s+(?:the|there|present|any|real|true)\b|\b(?:less|more|other)\s+than\s+(?:symmetric\w*|normal|equal\w*)"
    r"|\bnot\s+(?:obviously|clearly|definitely|definitively|convincingly|markedly|substantially|appreciably|particularly|overtly|grossly)\b|\bmay\s+or\s+may\s+not\b|\bequivocal\w*|\bversus\b|\bvs\b|\bnot\s+confirmed\b|\bunconfirmed\b"
    r"|\bapparent\b|\b(?:head\s+)?rotation\b|\bpositioning\b|\bobliquity\b|\boblique\b"
    r"|\b(?:resolved|resolving|improved|improving|worsened|regressed)\b|\bunchanged\s+(?:from|since|compared|to|in\s+comparison)\b"
    r"|\b(?:has|have|had)\s+(?:increased|grown|enlarged|decreased|reduced|progressed)\b|\b(?:prior|previous\w*)\b|\b0(?:\.0+)?\s*mm\b|:\s*0\b|\b0(?:\.0+)?\s*$"
)
_ELLIPSIS = re.compile(
    r"(?:\b(?:but|while|whereas)\s+)?\b(?:the\s+)?(?:right|left)(?:\s+one|\s+side|\s+lateral\s+ventricle)?\s+(?:is|are)(?:\s+not)?\s*(?:[.;,]|$)"
)
_UNREADABLE = re.compile(
    r"\b(can|could)\s+not\s+be\s+(\w+ly\s+)?(assessed|evaluated|determined|visuali[sz]ed|seen|confirmed|verified)"
    r"|\b(?:is|are|was|were)\s+limited\b|\blimited\s+(?:by|due|evaluation|assessment|visuali[sz]ation)\b"
    r"|\b(?:impossible|not\s+possible)\s+to\b|\bnot\s+(?:assessed|evaluated)\b|\bindetermina\w*"
    r"|\bnot\s+(visuali[sz]ed|assessable|evaluable|well\s+seen)|\bobscured\b|\bnon-?diagnostic\b"
)
_DOUBT = re.compile(
    r"\b(can|could)\s+not\s+be\s+(excluded|ruled\s+out)|\bnot\s+(be\s+)?excluded\b"
    r"|\b(can|could)\s+not\s+(rule\s+out|exclude)\b"  # "cannot rule out midline shift"
    r"|\bnot\s+(?:be\s+|been\s+)?ruled\s+out\b"
)
_ADVICE = re.compile(
    r"recommend\w*|\badvis\w*|\bsuggest\w*|follow[-\s]?up|should\s+be\s+(followed|monitored|re-?evaluated)"
    r"|\bconsider\w*|\bcorrelation\b|\bwarranted\b"
)
# A general statement, not a reading: "asymmetry can be a normal variant in dogs".
_GENERAL = re.compile(r"\bcan\s+be\s+(a\s+)?normal\s+variant")  # "may be" is about this case
_ABOUT_A_POSSIBILITY = re.compile(r"\bfor\b|rule\s+out|\bpossib\w*|\bsuspect\w*|\bsuspicion|\bexclude|\bevaluat\w*")


def _is_hedge(piece: str) -> bool:
    return bool(
        _DOUBT.search(piece) or _GENERAL.search(piece) or (_ADVICE.search(piece) and _ABOUT_A_POSSIBILITY.search(piece))
    )


# --- parts and their subject -----------------------------------------------------------------------

# A clause is cut into parts at commas and at "and" / "while" / "whereas". "or" and "nor" stay
# inside a part: "no dilatation or asymmetry" denies both.
_PART_SPLIT = re.compile(r"\s*,\s*|\s+(?:and|while|whereas)\s+")

_VENTRICLE = re.compile(r"ventri[ck]")
_OTHER_VENTRICLE = re.compile(r"\b(third|fourth|3rd|4th|3\.|4\.)\s+(and\s+\w+\s+)?ventri[ck]|üçüncü|dördüncü")
_MIDLINE = re.compile(r"\bmidline\b|\bfalx\b|\bshift(ed|s|ing)?\b|orta\s*hat")
_SPINE = re.compile(
    r"\b[lcst]\d+\s*-\s*[lcst]?\d|\b[lc]\d\b|\blumbar|\bthoracic|\bcervical|\bsacral|\bvertebra\w*|\bspondyl\w*"
    r"|listhesis|\bdis[ck]s?\b|\bspinal|\bcord\b"
)
_OTHER_STRUCTURE = re.compile(
    r"\b(kidney|bulbs?|lobes?|mass(es)?|lesions?|cysts?|tumou?rs?|ha?emorrhage|ha?ematoma|abscess|o?edema|infarcts?"
    r"|hemispheres?|thalam\w*|hippocamp\w*|cerebell\w*|brainstem|pituitary|sinus\w*|bullae?|muscles?|canal|skull"
    r"|septum|lymph|parenchyma|frontal|temporal|parietal|occipital|olfactory|gland)\b"
)


@dataclass
class _Part:
    text: str
    ventricle: bool
    midline: bool
    spine: bool
    verb: bool = True  # a statement of its own; False: a noun phrase ("no dilatation", "asymmetry")
    named: bool = True  # names its own subject (also another structure's)


def _parts(clause: str, topic: set[str]) -> list[_Part]:
    """Parts with the subject each one speaks about. A part that names no subject speaks about
    the one before it ("the lateral ventricles are asymmetric, the right is larger"); ``topic``
    carries the last subject across clauses and is updated."""
    out: list[_Part] = []
    leading = not topic  # parts before the first subject of a finding take that subject
    for raw in _PART_SPLIT.split(clause):
        text = raw.strip()
        if not text:
            continue
        verb = bool(_VERB.search(text))
        text = _AUX_NOT.sub("not", text)
        ventricle = bool(_VENTRICLE.search(text)) and not _OTHER_VENTRICLE.search(text)
        midline = bool(_MIDLINE.search(text))
        spine = bool(_SPINE.search(text))
        other = bool(_OTHER_STRUCTURE.search(text) or _OTHER_VENTRICLE.search(text))
        named = ventricle or midline or other or spine
        if named:
            topic.clear()
            topic.update({"ventricle"} if ventricle else set())
            topic.update({"midline"} if midline else set())
            if spine:
                topic.add("spine")
        else:
            ventricle = "ventricle" in topic
            midline = "midline" in topic
            spine = "spine" in topic
        out.append(_Part(text, ventricle, midline, spine, verb, named))
    if leading:
        # "Symmetric, normal-sized lateral ventricles": the subject comes after its words.
        first = next((p for p in out if p.named), None)
        if first:
            for p in out:
                if p.named:
                    break
                p.ventricle, p.midline, p.spine = first.ventricle, first.midline, first.spine
    return out


# --- denial -----------------------------------------------------------------------------------------

_NEGATOR = re.compile(
    r"\b(no|not|without|neither|nor|non)\b|\b(?:negative\s+for|absence\s+of|lack\s+of|free\s+of)\b"
    r"|\bnothing\s+(?:to\s+)?suggests?\b"
)
# A verb between a denial and the word ends the denial's reach: "no midline shift, the lateral
# ventricles are dilated" is cut at the comma anyway; "no evidence that … is" is rare.
_VERB = re.compile(r"\b(is|are|was|were|appears?|seems?|shows?|has|have|measures?)\b")
_LIST_DENIAL = re.compile(r"(?:there\s+)?(?:no|without|neither)\b")
_DENIED_AFTER = re.compile(
    r"\bnot\s+(seen|present|observed|identified|noted|evident|appreciated|demonstrated|detected|visible)\b"
    r"|\babsent\b|\bnone\b|:\s*(?:no|negative|not\s+present)\b|\bno\s+longer\s+(?:seen|present|visible|evident|identified)"
    r"|\bnot\s+significant\b|\bnot\s+(?:found|there|appreciable|demonstrable|discernible)\b|\blacking\b"
    r"|\b(?:is|are|was|were)\s+negative\b|:\s*nil\b"
    r"|\b(?:ruled\s+out|excluded|unlikely|improbable|not\s+likely)\b|\bwithin\s+(?:the\s+)?normal\s+(?:limits|range)\b"
)


def _denied(part: str, start: int, end: int, tail: str = "") -> bool:
    before = part[:start]
    for neg in _NEGATOR.finditer(before):
        between = before[neg.end() :]
        if neg.group(0) in {"neither", "nor"} or not _VERB.search(between):
            return True
    return bool(_DENIED_AFTER.search(part, end) or (tail and _DENIED_AFTER.search(tail)))


# --- the aspects ---------------------------------------------------------------------------------------

_COMPARATIVE = r"(?:wider|larger|bigger|greater|narrower|smaller)"
_NOT_THAN_NORMAL = r"(?!\s+than\s+(?:the\s+)?(?:normal|expected|usual))"

_SYMMETRY_NORMAL = re.compile(
    r"\bsymmetric(?:al)?(?:ally)?\b|\bsymmetrically\b|\b(?:normal|unremarkable)\s+in\s+(?:size\s+)?symmetry\b"
    r"|\bsymmetry\s+(?:\w+\s+){0,4}?(?:is\s+|are\s+)?(?:preserved|maintained|normal|intact)"
    r"|\b(?:equal|similar)\s+(?:in\s+)?(?:size|width)\b|\bequally\s+sized\b|\bof\s+(?:equal|similar|the\s+same)\s+(?:size|width)"
    r"|\bas\s+(?:wide|large|big)\s+as\b|\bsame\s+size\s+as\b"
)
_SYMMETRY_ABNORMAL = re.compile(
    r"\basymmetr\w*|\bsymmetry\s+(?:\w+\s+){0,4}?(?:is\s+|are\s+)?(?:lost|disturbed|abnormal)"
    r"|\bunequal\b|\bdiffer\w*\s+in\s+(?:size|width)|\b(?:size|width)\s+difference|\bdifference\s+in\s+(?:size|width)"
    r"|side-to-side\s+difference"
    rf"|\b{_COMPARATIVE}\b{_NOT_THAN_NORMAL}|\b(?:more|less)\s+(?:dilated|enlarged|prominent|distended)"
    r"|\b(?:more|less)\s+(?:pronounced|marked)\b|\b(?:right|left)\s+more\s+than\s+(?:the\s+)?(?:right|left)\b"
    r"|\b(?:r|right|l|left)\s*[<>]\s*(?:r|right|l|left)\b|\b(?:compressed|effaced|collapsed|narrowed)\b"
    r"|\beffac\w*|\bcompress\w*|\bunilateral\w*|\b(?:right|left)-sided\s+(?:lateral\s+)?ventri[ck]"
)
_SIZE_NORMAL = re.compile(
    r"\b(?:normal|unremarkable)\s+(?:in\s+)?(?:size|width|dimensions?|calibre|caliber)\b|\b(?:size|width)\s*:\s*normal\b|\bnormal[-\s]sized\b"
    r"|\bof\s+normal\s+(?:size|width)\b|\bwithin\s+(?:the\s+)?normal\s+(?:limits|range)"
    r"|\b(?:size|width|dimensions?)\s+(?:\w+\s+){0,5}?(?:is|are)\s+(?:normal|within\s+normal)"
    r"|\bupper\s+(?:limit|end)\s+of\s+normal|\bnon-?dilated\b|\bundilated\b"
    # "the left is normal": one side named normal next to the other dilated says both ways.
    r"|\b(?:right|left)(?:\s+(?:one|side|lateral\s+ventricle))?\s+(?:is\s+)?normal\b"
)
_SIZE_ABNORMAL = re.compile(
    r"(?<!more\s)(?<!less\s)(?<!non-)\b(?:enlarg\w*|dilat\w*|distend\w*|distension)"
    r"|ventriculomegaly|hydroceph\w*|\bincreased\s+in\s+size|\b(?:size|width)\s+(?:\w+\s+){0,5}?(?:is|are)\s+(?:\w+\s+)?increased"
    r"|\b(?:above|beyond|exceeds?|exceeding)\s+(?:the\s+)?normal|\b(?:larger|wider|bigger)\s+than\s+(?:normal|expected|usual)"
)
_EXCEEDS_BEFORE = re.compile(r"\b(above|beyond|exceeds?|exceeding|than|times|twice|double)\s+(the\s+)?(\w+\s+)?$")

_MIDLINE_NORMAL = re.compile(
    r"\bmidline\b(?:\s+(?:structures?|anatomy))?\s*:?\s+(?:(?:is|are|remains?|appears?)\s+)?(?:\w+\s+)?"
    r"(?:preserved|maintained|intact|normal|central|cent(?:er|r)ed|straight|undisplaced|undeviated"
    r"|(?:normally|centrally)\s+(?:positioned|located)|in\s+(?:its\s+|their\s+|a\s+)?(?:normal\s+)?(?:place|position))\b"
    r"|\bfalx\b(?:\s+cerebri)?\s+(?:is|lies|appears)\s+(?:\w+\s+)?(?:in\s+the\s+)?"
    r"(?:midline|central|centrally\s+(?:positioned|located)|cent(?:er|r)ed|straight)\b"
    # "on another it is central": the midline named in the part before
    r"|\b(?:it|they)\s+(?:is|are|remains?)\s+(?:\w+\s+)?(?:central|cent(?:er|r)ed|preserved|in\s+place|straight|intact)\b"
    r"|\bmidline\s+(?:shift\s+)?(?:none|absent)\b"
)
_MIDLINE_ABNORMAL = re.compile(
    r"\bshift(?:ed|s|ing)?\b|\bdeviat(?:ed|ion|es|e)\b|\bdisplac(?:ed|ement)\b|\b(?:left|right)ward\b"
    r"|\bsubfalcine\s+herniation|\bmidline\s+(?:\w+\s+)?to\s+the\s+(?:right|left)|\bmidline\s+(?:shift\s+)?present"
)


# Words of denial or doubt that the rules above do not read. A part that has one and an abnormal word
# gives no reading: a missed conflict is safer than a shift read into "midline shift is not a concern".
_CAUTION = re.compile(
    r"\bnot\b|\bnothing\b|\bnil\b|\bn/a\b|\black\w*|\bnegative\b|\bdoubt\w*|\bif\b"
    r"|\bconfirm\w*|\bverif\w*|\bcertain\b|\bdefinite\b|\bconclusive\b|\bestablished\b|\bproven\b"
    r"|\bassess\w*|\bevaluat\w*|\bdetermin\w*|\bconcern\b|\bissue\b|\bunlikely\b"
    r"|\bnonexist\w*|\bunproven\b|\bdebatabl\w*|\bunsure\b"
)
_ONE_SIDE_WORD = re.compile(r"compress|effac|collapsed|narrowed|unilateral")
_COMPARISON = re.compile(r"(?:wider|larger|bigger|greater|narrower|smaller)|(?:more|less)\s+\w+")
_DENIAL_IN_MATCH = re.compile(r"\b(no|not)\b")  # "the midline not preserved"; "non-dilated" is a normal word


def _part_reading(
    part: str,
    normal: re.Pattern[str],
    abnormal: re.Pattern[str],
    *,
    size: bool = False,
    denied_is_abnormal: bool = False,
    tail: str = "",
) -> set[str]:
    """The readings a part gives. A denied normal word ("not normal in size", "the midline is not
    preserved") says neither way, except for symmetry: "not symmetric" is asymmetric."""
    readings: set[str] = set()
    taken: list[tuple[int, int]] = []
    for m in abnormal.finditer(part):
        taken.append(m.span())
        if not _denied(part, m.start(), m.end(), tail):
            if not _CAUTION.search(part):
                readings.add("abnormal")
            # else: "midline shift is not a concern", "mild if present": not a firm reading
        elif _COMPARISON.fullmatch(m.group(0)) and not re.search(r"\b(neither|nor)\b", part[: m.start()]):
            readings.add("denied-normal")  # "the left is not larger": it may be smaller
        elif _ONE_SIDE_WORD.match(m.group(0)):
            readings.add("denied-normal")  # "not compressed" does not say the two are equal
        else:
            readings.add("normal")
    for m in normal.finditer(part):
        if any(m.start() < e and s < m.end() for s, e in taken):
            continue
        if size and _EXCEEDS_BEFORE.search(part[: m.start()]):
            continue  # "above normal size": the size word belongs to the excess
        if _DENIAL_IN_MATCH.search(m.group(0)) or _denied(part, m.start(), m.end(), tail):
            readings.add("abnormal" if denied_is_abnormal else "denied-normal")
            continue
        readings.add("normal")
    return readings


# --- the wider side ---------------------------------------------------------------------------------------

_WIDER = re.compile(
    r"\b(?:wider|larger|bigger|greater|more\s+(?:dilated|enlarged|prominent|distended|pronounced|marked)|dilated|enlarged|distended"
    r"|dilatation|dilation|enlargement|ventriculomegaly)\b"
)
_NARROWER = re.compile(r"\b(?:narrower|smaller|compress\w*|effac\w*|collapsed|narrowed|less\s+dilated)\b")
_SIDE = re.compile(r"\b(right|left)\b(?:-sided)?")
# The side compared with, not the wider one: "than the left", "compared with the right".
_REFERENCE = re.compile(
    r"\b(?:than|compared\s+(?:with|to)|relative\s+to|as|to)\s+(?:that\s+of\s+)?(?:the\s+)?(?:right|left)\b"
    r"(?:\s+(?:one|side|lateral\s+ventricles?|ventricles?))?"
)
_ARROW = re.compile(r"\b(r|right|l|left)\s*([<>])\s*(r|right|l|left)\b")
# "left more than right", "right greater than left"
_MORE_THAN = re.compile(r"\b(right|left)\s+(?:is\s+)?(?:more|greater|larger|bigger|wider)\s+than\s+(?:the\s+)?(right|left)\b")
_BOTH = re.compile(r"\bboth\b|\bbilateral\w*|\bright\s+and\s+left\b|\bleft\s+and\s+right\b|\beither\b")
_OTHER = {"sağ": "sol", "sol": "sağ"}
_SIDE_NAME = {"right": "sağ", "r": "sağ", "left": "sol", "l": "sol"}


def _part_sides(part: str) -> set[str]:
    if _NEGATOR.search(part) or _BOTH.search(part):
        return set()
    sides: set[str] = set()
    for m in _ARROW.finditer(part):
        first, sign, second = _SIDE_NAME[m.group(1)], m.group(2), _SIDE_NAME[m.group(3)]
        if first != second:
            sides.add(first if sign == ">" else second)
    for m in _MORE_THAN.finditer(part):
        if m.group(1) != m.group(2):
            sides.add(_SIDE_NAME[m.group(1)])
    text = _REFERENCE.sub(" ", _ARROW.sub(" ", _MORE_THAN.sub(" ", part)))
    for m in _SIDE.finditer(text):
        side = _SIDE_NAME[m.group(1)]
        # The words after the side, up to the next side: "right lateral ventricle is larger".
        nxt = _SIDE.search(text, m.end())
        after = text[m.end() : nxt.start() if nxt else len(text)]
        window = " ".join(after.split()[:6])
        cut = _OTHER_STRUCTURE.search(window)
        window = window[: cut.start()] if cut else window
        w, n = _WIDER.search(window), _NARROWER.search(window)
        if w or n:
            nearest = min((x for x in (w, n) if x), key=lambda x: x.start())
            sides.add(side if nearest is w else _OTHER[side])
            continue
        # "larger on the right", "dilatation of the right lateral ventricle", "compression of the left …"
        before = " ".join(text[: m.start()].split()[-4:])
        # "compression of the right …", "a mass compresses the right …"
        tail = re.search(r"(\w+(?:\s+\w+)?)\s+(?:on|of|in)(?:\s+the)?\s*$|(\w+)\s+the\s*$", before)
        if tail and not _OTHER_STRUCTURE.match(after.strip()):
            said = tail.group(1) or tail.group(2)
            w = _WIDER.search(said) if tail.group(1) else None  # "dilatation of the", not "dilates the"
            n = _NARROWER.search(said)
            bare = not after.strip(" .") or re.match(r"\s*side\b", after)
            if w and (m.group(0).endswith("sided") or "ventri" in after[:30] or bare):
                sides.add(side)
            elif n and ("ventri" in after[:30] or bare):
                sides.add(_OTHER[side])
    return sides


# --- one clause ------------------------------------------------------------------------------------------------


@dataclass
class ClauseReading:
    symmetry: str | None = None
    size: str | None = None
    midline: str | None = None
    sides: set[str] = field(default_factory=set)


def _one(readings: set[str]) -> str | None:
    """'normal' / 'abnormal' when the parts agree. A denied normal word says neither way, and with
    another reading beside it the clause says both."""
    if "denied-normal" in readings:
        return None
    return readings.pop() if len(readings) == 1 else None


def _without_hedges(clause: str) -> str:
    return ", ".join(p for p in re.split(r"\s*,\s*", clause) if not _is_hedge(p))


_CLAUSE_SPLIT = re.compile(r"\s+(?:but|however|although|whereas|yet)\s+|^(?:however|but)\s*,?\s*")


# --- the words a finding may use --------------------------------------------------------------------------
# A finding is read only when every word in it is one of these. A word the rules were not written
# for ("apart from the right", "off midline", "temporal horns", "so is the right") may turn the
# sentence around, so such a finding gives no reading at all: a conflict may be missed, but the
# sentence is never read for something it did not say. Grow the list only with a sentence in
# eval/reading_rules/sentences_en.txt that shows the word read right.
_KNOWN = frozenset(
    """
    a an the is are was were be being been has have had do does there it its this these of in on at to
    with without by for from as than and or nor neither either both no not none nothing non any only one
    each side sides remains remain appear appears appeared appearance seem seems show shows
    seen noted observed identified evident visible present absent detected demonstrated appreciated
    appreciable demonstrable discernible found lacking lack absence free negative nil yes
    can could may evidence suggest suggests suggestive convincing definite clearly obviously
    lateral ventricle ventricles ventricular ventriculomegaly hydrocephalus midline mid-line falx cerebri
    shift shifted shifting displaced displacement deviated deviation deviate deviates undeviated undisplaced
    structures structure brain mass effect herniation subfalcine
    symmetric symmetrical symmetrically symmetry asymmetric asymmetrical asymmetrically asymmetry unequal
    equal equally similar same size sized normal-sized normal normally unremarkable preserved maintained
    intact central centrally centered centred straight position positioned place
    dilated dilation dilatation enlarged enlargement distended increased non-dilated nondilated
    wide wider larger bigger greater narrower smaller compressed compression compresses collapsed narrowed
    effaced effacement unilateral bilateral bilaterally width dimensions within limits limit range
    expected usual exceed exceeds above beyond times twice double three
    mild mildly moderate moderately marked markedly severe slight slightly minimal subtle significant
    significantly clinically much more less approximately about measures measure measuring mm r l
    right left right-sided left-sided rightward leftward toward towards side-to-side compared relative
    consistent possible possibly probably likely unlikely improbable suspected questionable
    excluded exclude ruled rule out
    but however although though while whereas yet
    image images slice slices plane planes transverse sagittal dorsal weighted flair t mri ct imaging
    sequence sequences recommended recommend follow-up recheck correlation correlate clinical
    between difference differ due variant variation breed configuration shape morphology pronounced
    demonstrate anatomy longer
    """.split()
)
_WORD = re.compile(r"[^\W\d_]+(?:-[^\W\d_]+)*|\?")
_TURKISH_LETTER = re.compile(r"[çğıöşü]")


def _unknown_words(clauses: list[str]) -> set[str]:
    """Words of these clauses that are not in the list; a word with a Turkish letter is the Turkish rules' part."""
    out: set[str] = set()
    for clause in clauses:
        for word in _WORD.findall(_normalise(clause).lower()):
            if word not in _KNOWN and not _TURKISH_LETTER.search(word):
                out.add(word)
    return out


def clause_readings(clauses: list[str]) -> list[ClauseReading]:
    """One reading per English clause (folded text), with the subject carried across clauses.

    A clause that cannot be assessed gives nothing; a hedge drops only its own comma part."""
    out: list[ClauseReading] = []
    nothing = [ClauseReading() for _ in clauses]
    # "The midline is preserved; however, a subtle shift cannot be excluded." A doubt about the same
    # finding in another sentence makes the firm one unsafe too.
    if _unknown_words(clauses) or any(_DOUBT.search(_normalise(c)) for c in clauses):
        return nothing
    topic: set[str] = set()
    # "… is not enlarged; the left lateral ventricle is.": the clause before a bare "the left is" is half a claim.
    elliptic = {i - 1 for i, raw in enumerate(clauses) if _ELLIPSIS.fullmatch(raw.strip(" .;,"))}
    for i, raw in enumerate(clauses):
        reading = ClauseReading()
        out.append(reading)
        if i in elliptic or _UNREADABLE.search(_normalise(raw)) or _UNSURE.search(raw) or _ELLIPSIS.search(raw):
            return nothing  # one unsure or half sentence leaves the whole finding unread
        symmetry: set[str] = set()
        size: set[str] = set()
        midline: set[str] = set()
        subs = [sub for sub in _CLAUSE_SPLIT.split(raw) if sub and sub.strip()]
        half_said = False  # a part about the ventricles or the midline that says nothing readable
        for sub in subs:
            sub_said = False
            text = _normalise(_without_hedges(_normalise(sub)))
            denied_list = False
            parts = _parts(text, topic)
            for i, part in enumerate(parts):
                # "midline shift and herniation are absent": a noun phrase takes the denial of the
                # statement it is joined to.
                # Not across a part about something else: "R > L while mass effect is not seen".
                after = parts[i + 1] if i + 1 < len(parts) else None
                tail = after.text if after and not part.verb and not after.named else ""
                # "no midline shift, asymmetry" / "no hydrocephalus and dilatation": a noun phrase
                # after a denied one may be denied too or not. It gives no reading either way.
                ambiguous = denied_list and not part.verb and not _NEGATOR.search(part.text)
                denied_list = not part.verb and bool(_LIST_DENIAL.match(part.text))
                if ambiguous:
                    continue
                said: set[str] = set()
                if part.ventricle:
                    sym = _part_reading(part.text, _SYMMETRY_NORMAL, _SYMMETRY_ABNORMAL, denied_is_abnormal=True, tail=tail)
                    sides = _part_sides(part.text)
                    reading.sides |= sides
                    if sides and "abnormal" not in sym and "normal" not in sym:
                        sym.add("abnormal")  # a wider side is an asymmetry
                    symmetry |= sym
                    part_size = _part_reading(part.text, _SIZE_NORMAL, _SIZE_ABNORMAL, size=True, tail=tail)
                    size |= part_size
                    said |= sym | part_size | sides
                if part.midline and not part.spine:
                    part_midline = _part_reading(part.text, _MIDLINE_NORMAL, _MIDLINE_ABNORMAL, tail=tail)
                    midline |= part_midline
                    said |= part_midline
                part_said = bool(said)
                sub_said = sub_said or part_said
                # "the left lateral ventricle is prominent", "the midline is not shifted to the right but
                # to the left": a statement whose words give nothing leaves the clause half read.
                if not part_said and part.verb and part.named and (part.ventricle or part.midline and not part.spine):
                    half_said = True
            if len(subs) > 1 and not sub_said:
                half_said = True
        if half_said:
            return nothing
        reading.symmetry = _one(symmetry)
        reading.size = _one(size)
        reading.midline = _one(midline)
    return out
