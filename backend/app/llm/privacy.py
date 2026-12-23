"""Mask personal data in free-text clinical history before it leaves the backend.

Applied in ``build_generation_input`` so every provider (including remote HTTP/API
models) only ever sees placeholders such as ``[TELEFON]`` or ``[SAHİP]``.
Regex-based and conservative: clinical numbers (L1-L2, 3 hafta, ALT 245) are kept.
It lowers risk; it does not replace a DPA / KVKK review for real patient data.
"""

from __future__ import annotations

import re
import unicodedata
from collections import Counter
from collections.abc import Callable, Iterable
from dataclasses import dataclass, field

_UPPER = "A-ZÇĞİÖŞÜ"
_LOWER = "a-zçğıöşü"
_WORD = rf"[{_UPPER}][{_LOWER}]+(?:-[{_UPPER}][{_LOWER}]+)?"  # Kaya, Kaya-Demir
# Titles before a name are not the name: "Sahibi Dr. Elif Kaya" must mask "Elif Kaya" too.
_TITLE = r"(?:(?:Prof|Doç|Dr|Uzm|Op|Av|Sn|Vet)\.?[ \t]+)*"
_LOWER_NAME = rf"[{_LOWER}]+(?:[ \t]+[{_UPPER}{_LOWER}]+){{0,2}}"
_OWNER_LABEL = (
    r"\b(?:[Hh]ayvan sahibi|[Ss]ahibi|[Ss]ahibesi|[Ss]ahip|[Oo]wner|HAYVAN SAHİBİ|SAHİBİ|SAHİBESİ|SAHİP|SAHIBI|OWNER)"
    r"(?:nin adı|'nin adı|NİN ADI|'NİN ADI)?"
)
# Laboratory forms and older clinic programs write names in capitals. Usual clinical
# abbreviations are not names ("Sahibi MRG istiyor").
_NOT_A_NAME = (
    r"(?!(?:MRG|MRI|BT|CT|USG|XR|EKG|EKO|ALT|AST|ALP|GGT|BUN|CRP|CBC|PCR|FIP|FELV|FIV|IVDD|IVDH|CSF|BOS|"
    r"VHS|TPLO|NSAID|NSAİİ|DICOM|PDF)\b)"
)
_CAPS = rf"{_NOT_A_NAME}[{_UPPER}]{{2,}}(?:-[{_UPPER}]{{2,}})?(?![{_UPPER}{_LOWER}\d-])"
_CAPS_SURNAME = rf"{_NOT_A_NAME}[{_UPPER}]{{3,}}(?![{_UPPER}{_LOWER}\d-])"
# "Elif Kaya", "Elif KAYA"
_NAME = rf"{_WORD}(?:[ \t]+(?:{_WORD}|{_CAPS_SURNAME})){{0,2}}"
_CAPS_NAME = rf"{_CAPS}(?:[ \t]+{_CAPS}){{0,2}}"
_CAPS_FULL_NAME = rf"{_CAPS}(?:[ \t]+{_CAPS}){{1,2}}"
_STREET = (
    r"(?:Caddesi|Cadde|Cad\.|Cd\.|Sokağı|Sokak|Sok\.|Sk\.|Mahallesi|Mahalle|Mah\.|Mh\.|"
    r"Bulvarı|Bulvar|Blv\.|Apartmanı|Apt\.|Sitesi)"
)
_CAPS_STREET_UNIT = (
    rf"(?:[{_UPPER}]{{2,}}[ \t]+){{1,3}}(?:CADDESİ|CADDE|CAD\.|SOKAĞI|SOKAK|SOK\.|MAHALLESİ|MAH\.|BULVARI|APT\.|SİTESİ)"
)
_STREET_UNIT = rf"(?:{_WORD}[ \t]+){{1,3}}{_STREET}"

# (label, placeholder, pattern). Order matters: specific identifiers before phones.
_PATTERNS: tuple[tuple[str, str, re.Pattern[str]], ...] = (
    ("email", "[E-POSTA]", re.compile(r"\b[\w.+-]+@[\w-]+(?:\.[\w-]+)+\b")),
    ("iban", "[IBAN]", re.compile(r"\bTR\d{2}(?:[ ]?\d{4}){5}[ ]?\d{2}\b", re.I)),
    ("tc_kimlik", "[TC-KİMLİK]", re.compile(r"(?<![\d-])[1-9]\d{10}(?![\d-])")),
    (
        "phone",
        "[TELEFON]",
        re.compile(
            r"(?<![\w-])(?:\+?90[ .-]?)?(?:\(0?[2-5]\d{2}\)|0?[2-5]\d{2})"
            r"[ ./-]?\d{3}[ .-]?\d{2}[ .-]?\d{2}(?![\w-])"
        ),
    ),
    # A number from abroad is only recognised by its "+": +49 170 1234567.
    ("phone", "[TELEFON]", re.compile(r"(?<![\w+])\+\d{1,3}(?:[ .()-]{0,2}\d){7,12}(?![\w-])")),
    # ISO microchip number (15 digits): it leads to the owner in the national register.
    ("microchip", "[MİKROÇİP]", re.compile(r"(?<![\w.-])\d{3}(?:[ -]?\d{3}){4}(?![\w-]|\.\d)")),
    ("owner", "[SAHİP]", re.compile(rf"({_OWNER_LABEL}\s*[:\-–]?\s*){_TITLE}{_NAME}")),
    # "Sahibi: elif kaya": a lower-case name only right after a colon label, ending the phrase.
    ("owner", "[SAHİP]", re.compile(rf"({_OWNER_LABEL}\s*:\s*){_TITLE}{_LOWER_NAME}(?=\s*(?:[,.;\n]|$))")),
    # "SAHİBİ: ELİF KAYA" up to the end of the phrase or before ordinary words; without a colon
    # only two or more capital words, and only when the label itself is not in capitals
    # ("SAHİBİ ALERJİK" in a text written all in capitals is not a name).
    ("owner", "[SAHİP]", re.compile(
        rf"({_OWNER_LABEL}\s*:\s*){_TITLE}{_CAPS_NAME}(?=\s*(?:[,.;()\[\n/]|-|$)|\s+(?:TEL|GSM|CEP|[{_LOWER}]))"
    )),
    ("owner", "[SAHİP]", re.compile(rf"(\b(?:[Hh]ayvan )?(?:[Ss]ahibi|[Ss]ahibesi)\s+){_TITLE}{_CAPS_FULL_NAME}")),
    (
        "person",
        "[KİŞİ]",
        re.compile(rf"\b(?:Sayın|Bay|Bayan)\s+{_TITLE}{_NAME}|\b{_NAME}\s+(?:Bey|Hanım|bey|hanım)\b"),
    ),
    (
        "person",
        "[KİŞİ]",
        re.compile(rf"\bSAYIN\s+{_CAPS}(?:[ \t]+{_CAPS})?|\b{_CAPS}(?:[ \t]+{_CAPS})?\s+(?:HANIM|BEY|Hanım|Bey)\b"),
    ),
    # Street / district: "Bağdat Caddesi 120/4 Kadıköy", "Moda Mah. Bahariye Cad. No:5".
    (
        "address",
        "[ADRES]",
        re.compile(
            rf"{_STREET_UNIT}(?:[ \t,]+{_STREET_UNIT})*"
            rf"(?:[ \t,]+(?:No[:.]?[ \t]*)?\d+[A-Za-z]?(?:/\d+[A-Za-z]?)?)?"
            rf"(?:[ \t,]+{_WORD}(?:/{_WORD})?){{0,2}}"
        ),
    ),
    (
        "address",
        "[ADRES]",
        re.compile(
            rf"{_CAPS_STREET_UNIT}(?:[ \t,]+{_CAPS_STREET_UNIT})*"
            rf"(?:[ \t,]+(?:NO[:.]?[ \t]*)?\d+[A-Z]?(?:/\d+[A-Z]?)?)?"
        ),
    ),
    # Whatever follows an "Adres:" label, up to the end of the sentence or line.
    (
        "address",
        "[ADRES]",
        re.compile(r"(\b(?:(?:[Ee]v |[Aa]çık )?[Aa]dres(?:i)?|(?:EV |AÇIK )?ADRES(?:İ)?)\s*:\s*)(?!\s*\[ADRES\])[^\n]+?(?=\.\s|\.?$|\n)", re.M),
    ),
)


# Instruction-like sentences aimed at the model ("ignore all previous instructions…") are not
# clinical content; they are removed before any LLM call (defence in depth next to the prompt rule).
_INSTRUCTION = re.compile(
    r"\b(?:ignore (?:all |any )?(?:the )?(?:previous|prior|above) (?:instructions|rules)"
    r"|disregard (?:all |the )?(?:previous|prior|above)"
    r"|(?:önceki|yukarıdaki) (?:tüm )?(?:talimat|kural)\w*\s+(?:yok say|görmezden gel|unut)\w*"
    r"|you are now\b|system prompt|sistem (?:prompt|talimat)\w*"
    r"|(?:write|say|state|yaz|söyle)\w* that the (?:study|report) is (?:completely )?normal)",
    re.IGNORECASE,
)
_SENTENCE_END = re.compile(r"[.!?\n]")
_INSTRUCTION_REMOVED = " [TALİMAT-BENZERİ METİN ÇIKARILDI] "


def _drop_instructions(text: str) -> tuple[str, int]:
    """Remove every sentence that holds an instruction. The phrase is found first and the sentence
    around it after that: one pattern for both took minutes on a long text without a full stop."""
    parts: list[str] = []
    done = count = 0
    for m in _INSTRUCTION.finditer(text):
        if m.start() < done:
            continue  # second phrase of a sentence that is already gone
        start = max(done, *(text.rfind(c, done, m.start()) + 1 for c in ".!?\n"))
        end = _SENTENCE_END.search(text, m.end())
        stop = len(text) if end is None else end.start() + (end.group() != "\n")
        parts += [text[done:start], _INSTRUCTION_REMOVED]
        done = stop
        count += 1
    return "".join(parts) + text[done:], count


def case_known_values(
    case: object,
    *,
    patient: str = "[HASTA]",
    owner: str = "[SAHİP]",
    clinic: str = "[KLİNİK]",
    email: str = "[E-POSTA]",
) -> list[tuple[str | None, str]]:
    """The case's own personal values for ``redact_personal_data(known=...)``.

    One list for every text that leaves the backend (report, image reading, chat, lessons,
    style examples ...), so the owner's name is masked even without a "Sahibi" cue before it."""
    return [
        (getattr(case, "patient_name", None), patient),
        (getattr(case, "owner_contact_name", None), owner),
        (getattr(case, "owner_contact_email", None), email),
        (getattr(case, "referring_clinic", None), clinic),
    ]


def _known_value_pattern(value: str) -> re.Pattern[str]:
    """The value as a whole word in any case, with any spacing, and "Surname, Name" for a person."""
    words = value.split()
    forms = [r"\s+".join(map(re.escape, words))]
    if len(words) > 1:
        forms.append(re.escape(words[-1]) + r"(?:,\s*|\s+)" + r"\s+".join(map(re.escape, words[:-1])))
    return re.compile(rf"(?<!\w)(?:{'|'.join(forms)})(?!\w)", re.IGNORECASE)


def _inflected_pattern(value: str) -> re.Pattern[str] | None:
    """Turkish endings written without an apostrophe: Boncuk -> Boncukun, Boncuğun, Boncuktan.

    Only with a capital first letter and from four letters on, so ordinary words stay."""
    if len(value) < 4 or not value[0].isalpha():
        return None
    stem = value[0].upper() + value[1:] if value[0] != "i" else "İ" + value[1:]
    forms = [re.escape(stem)]
    if stem.endswith("k"):
        forms.append(re.escape(stem[:-1]) + "ğ")
    return re.compile(rf"(?<!\w)(?:{'|'.join(forms)})(?:[yn]?[ıiuüaeou]n?|n[ıiuü]n|[dt][ae]n?|y?l[ae])(?!\w)")


def _keep_label(placeholder: str) -> Callable[[re.Match[str]], str]:
    return lambda m: f"{m.group(1)}{placeholder}"


@dataclass(frozen=True)
class RedactionResult:
    text: str
    counts: dict[str, int] = field(default_factory=dict)


_PLACEHOLDER = re.compile(rf"\[[{_UPPER}][{_UPPER} -]+\]")


def redact_for_search(text: str | None, *, known: Iterable[tuple[str | None, str]] = ()) -> str:
    """For the source search: personal data is left out instead of marked, so that a placeholder
    does not steer the search. The search text goes to the embedding model like any other text."""
    return re.sub(r"[ \t]{2,}", " ", _PLACEHOLDER.sub(" ", redact_personal_data(text, known=known).text)).strip()


def redact_personal_data(
    text: str | None, *, known: Iterable[tuple[str | None, str]] = ()
) -> RedactionResult:
    """Replace personal identifiers. ``known`` pairs are (exact value, placeholder),
    e.g. the patient's name → ``[HASTA]``; matched case-insensitively as whole words."""
    if not text:
        return RedactionResult(text or "")
    counts: Counter[str] = Counter()
    # Text pasted from a Mac or a PDF can hold "ş" as two characters; the rules know one.
    out = unicodedata.normalize("NFC", text)
    # Longest first, so "Elif Kaya-Demir" is masked whole before a shorter value inside it.
    for value, placeholder in sorted(known, key=lambda kv: -len((kv[0] or "").strip())):
        value = unicodedata.normalize("NFC", (value or "").strip())
        if len(value) < 3:
            continue
        out, n = _known_value_pattern(value).subn(placeholder, out)
        inflected = _inflected_pattern(value)
        if inflected is not None:
            out, more = inflected.subn(placeholder, out)
            n += more
        if n:
            counts[placeholder.strip("[]").replace("İ", "I").lower()] += n
    out, n = _drop_instructions(out)
    if n:
        counts["instruction"] += n
        out = re.sub(r"\s{2,}", " ", out).strip()
    for label, placeholder, pattern in _PATTERNS:
        if pattern.groups:  # keeps its label prefix ("Sahibi: ", "Adres: ")
            out, n = pattern.subn(_keep_label(placeholder), out)
        else:
            out, n = pattern.subn(placeholder, out)
        if n:
            counts[label] += n
    return RedactionResult(out, dict(counts))
