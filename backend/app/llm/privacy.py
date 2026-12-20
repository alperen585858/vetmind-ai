"""Mask personal data in free-text clinical history before it leaves the backend.

Applied in ``build_generation_input`` so every provider (including remote HTTP/API
models) only ever sees placeholders such as ``[TELEFON]`` or ``[SAHİP]``.
Regex-based and conservative: clinical numbers (L1-L2, 3 hafta, ALT 245) are kept.
It lowers risk; it does not replace a DPA / KVKK review for real patient data.
"""

from __future__ import annotations

import re
from collections import Counter
from collections.abc import Callable, Iterable
from dataclasses import dataclass, field

_UPPER = "A-ZÇĞİÖŞÜ"
_LOWER = "a-zçğıöşü"
_WORD = rf"[{_UPPER}][{_LOWER}]+(?:-[{_UPPER}][{_LOWER}]+)?"  # Kaya, Kaya-Demir
_NAME = rf"{_WORD}(?:[ \t]+{_WORD}){{0,2}}"
# Titles before a name are not the name: "Sahibi Dr. Elif Kaya" must mask "Elif Kaya" too.
_TITLE = r"(?:(?:Prof|Doç|Dr|Uzm|Op|Av|Sn|Vet)\.?[ \t]+)*"
_LOWER_NAME = rf"[{_LOWER}]+(?:[ \t]+[{_LOWER}]+){{0,2}}"
_OWNER_LABEL = r"\b(?:[Hh]ayvan sahibi|[Ss]ahibi|[Ss]ahip|[Oo]wner)(?:nin adı|'nin adı)?"
_STREET = (
    r"(?:Caddesi|Cadde|Cad\.|Cd\.|Sokağı|Sokak|Sok\.|Sk\.|Mahallesi|Mahalle|Mah\.|Mh\.|"
    r"Bulvarı|Bulvar|Blv\.|Apartmanı|Apt\.|Sitesi)"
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
            r"[ .-]?\d{3}[ .-]?\d{2}[ .-]?\d{2}(?![\w-])"
        ),
    ),
    ("owner", "[SAHİP]", re.compile(rf"({_OWNER_LABEL}\s*[:\-–]?\s*){_TITLE}{_NAME}")),
    # "Sahibi: elif kaya": a lower-case name only right after a colon label, ending the phrase.
    ("owner", "[SAHİP]", re.compile(rf"({_OWNER_LABEL}\s*:\s*){_TITLE}{_LOWER_NAME}(?=\s*(?:[,.;\n]|$))")),
    (
        "person",
        "[KİŞİ]",
        re.compile(rf"\b(?:Sayın|Bay|Bayan)\s+{_TITLE}{_NAME}|\b{_NAME}\s+(?:Bey|Hanım|bey|hanım)\b"),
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
    # Whatever follows an "Adres:" label, up to the end of the sentence or line.
    (
        "address",
        "[ADRES]",
        re.compile(r"(\b(?:[Ee]v |[Aa]çık )?[Aa]dres(?:i)?\s*:\s*)(?!\[ADRES\])[^\n]+?(?=\.\s|\.?$|\n)", re.M),
    ),
)


# Instruction-like sentences aimed at the model ("ignore all previous instructions…") are not
# clinical content; they are removed before any LLM call (defence in depth next to the prompt rule).
_INSTRUCTION = re.compile(
    r"[^.!?\n]*\b(?:ignore (?:all |any )?(?:the )?(?:previous|prior|above) (?:instructions|rules)"
    r"|disregard (?:all |the )?(?:previous|prior|above)"
    r"|(?:önceki|yukarıdaki) (?:tüm )?(?:talimat|kural)\w*\s+(?:yok say|görmezden gel|unut)\w*"
    r"|you are now\b|system prompt|sistem (?:prompt|talimat)\w*"
    r"|(?:write|say|state|yaz|söyle)\w* that the (?:study|report) is (?:completely )?normal)"
    r"[^.!?\n]*[.!?]?",
    re.IGNORECASE,
)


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


def _keep_label(placeholder: str) -> Callable[[re.Match[str]], str]:
    return lambda m: f"{m.group(1)}{placeholder}"


@dataclass(frozen=True)
class RedactionResult:
    text: str
    counts: dict[str, int] = field(default_factory=dict)


def redact_personal_data(
    text: str | None, *, known: Iterable[tuple[str | None, str]] = ()
) -> RedactionResult:
    """Replace personal identifiers. ``known`` pairs are (exact value, placeholder),
    e.g. the patient's name → ``[HASTA]``; matched case-insensitively as whole words."""
    if not text:
        return RedactionResult(text or "")
    counts: Counter[str] = Counter()
    out = text
    # Longest first, so "Elif Kaya-Demir" is masked whole before a shorter value inside it.
    for value, placeholder in sorted(known, key=lambda kv: -len((kv[0] or "").strip())):
        value = (value or "").strip()
        if len(value) < 3:
            continue
        pattern = re.compile(rf"(?<!\w){re.escape(value)}(?!\w)", re.IGNORECASE)
        out, n = pattern.subn(placeholder, out)
        if n:
            counts[placeholder.strip("[]").replace("İ", "I").lower()] += n
    out, n = _INSTRUCTION.subn(" [TALİMAT-BENZERİ METİN ÇIKARILDI] ", out)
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
