"""Synthetic finding sentences built from parts with known answers, joined the ways reports join them.

Audits 1-7 of the reading-rules batch kept finding sentences one word or one joint longer than the
sentence set. Here every combination of two or three parts is read and a reading that contradicts
the parts' answers fails the test; a missed reading does not. "?" marks a part whose answer is open.
Synthetic text only.
"""

from __future__ import annotations

import random

from app.models.reading_consistency import ASPECTS, finding_reading, wider_side
from app.schemas.enums import FindingStatus
from app.schemas.findings import EvidenceReference, Finding

N, A, Q = "normal", "abnormal", "?"
# part: (symmetry, size, midline, wider side); None = says nothing about it
F = {
    "Lateral ventriküller simetrik": (N, None, None, None),
    "Lateral ventriküller asimetrik": (A, None, None, Q),
    "sağ lateral ventrikül daha geniş": (A, Q, None, "sağ"),
    "sol ventrikül dilate": (Q, A, None, Q),
    "ventrikül sistemi dilate": (None, A, None, None),
    "boyutlar normal": (None, N, None, None),
    "orta hat düz": (None, None, N, None),
    "orta hat sağa kaymış": (None, None, A, None),
    "şift izlenmiyor": (None, None, N, None),
    "kitle etkisi yok": (None, None, None, None),
    "kitle etkisi izlenmedi": (None, None, None, None),
    "asimetri izlenmedi": (N, None, None, None),
    "simetri korunmuş": (N, None, None, None),
    "hidrosefali yok": (None, N, None, None),
    "sol taraf daha dar": (A, None, None, "sağ"),
    "sağ taraf geniş": (Q, Q, None, "sağ"),
    "belirgin genişleme yok": (None, N, None, None),
    "lezyon izlenmiyor": (None, None, None, None),
    "sağ daha geniş değil": (Q, Q, None, None),
    "genişliği artmış": (None, A, None, None),
    "sol ventrikülde daralma": (A, None, None, "sağ"),
    "kontrol önerilir": (None, None, None, None),
    "takip edilmeli": (None, None, None, None),
    "klinik korelasyon önerilir": (None, None, None, None),
    "ventrikül boyutu normal sınırların üzerinde": (None, A, None, None),
    "ventrikül genişliği normal": (None, N, None, None),
    "sola şift mevcut": (None, None, A, None),
    "ventriküller sağdan geniş": (Q, Q, None, Q),
    "ventriküller simetrik olmayıp sağ geniş": (A, Q, None, "sağ"),
    "sağ lateral ventrikül sola göre geniş değil": (Q, Q, None, None),
    "sol ventrikül genişlemiştir": (Q, A, None, "sol"),
    "orta hat kaymamıştır": (None, None, N, None),
    "genişlik açısından normal": (None, N, None, None),
    "orta hat sola kaymış": (None, None, A, None),
    "lateral ventriküller genişlemiş": (None, A, None, None),
    "kitle etkisi olmayıp": (None, None, None, None),
    "orta hat yerinde olmayıp sağa kaymış": (None, None, A, None),
    "lateral ventriküller simetrik olmayıp sağ daha geniş": (A, Q, None, "sağ"),
    "lateral ventriküller normal sınırların hafif üzerinde": (None, A, None, None),
    "sağ lateral ventrikül soldan daha geniş izlenmemektedir": (Q, Q, None, None),
    "lateral ventriküller asimetrik, kitle etkisi izlenmedi": (A, None, None, Q),
    "lateral ventriküller genişlemiş olup orta hat kayması yok": (None, A, N, None),
    # audit round 13: main's side rule where the parts name none; advice after a finding
    "lateral ventriküller asimetrik, sol daha belirgin": (A, None, None, "sol"),
    "lateral ventriküller geniş, sol tarafta daha belirgin görülmektedir": (None, A, None, "sol"),
    "ventriküller geniş, sağ ventrikül sola göre belirgin": (None, A, None, "sağ"),
    "orta hat sola kaymış olması nedeniyle kontrol önerilir": (None, None, A, None),
    "orta hat kayması açısından kontrol önerilir": (None, None, Q, None),
    # audit round 12: a hedge joined by "ve" / "olup", and a side of something else
    "orta hat sola kaymıştır ve kontrol önerilir": (None, None, A, None),
    "lateral ventriküller asimetrik olup takip önerilir": (A, None, None, None),
    "lateral ventriküller dilate, sağ maksiller sinüste mukozal kalınlaşma": (None, A, None, Q),
    "lateral ventriküller dilate, sol tarafta daha az belirgin": (None, A, None, Q),
    # audit round 11: two sides after the enlargement, and the horns
    "lateral ventriküller geniş, sol tarafta hafif, sağ tarafta belirgin": (None, A, None, Q),
    "ventriküller geniş, sol tarafta 12 mm, sağ tarafta 15 mm": (None, A, None, Q),
    "lateral ventriküller geniş, sağ temporal horn belirgin": (None, A, None, "sağ"),
    # audit round 10: the same without "daha"
    "lateral ventriküller geniş, sağ tarafta belirgin": (None, A, None, "sağ"),
    "lateral ventriküller geniş olup sol tarafta belirgindir": (None, A, None, "sol"),
    "lateral ventriküller geniş, sağ frontal kitle mevcut": (None, A, None, Q),
    # audit round 9: the side said after the enlargement
    "lateral ventriküller geniş, sol daha belirgin": (None, A, None, "sol"),
    "lateral ventriküller genişlemiş, özellikle sağda": (None, A, None, "sağ"),
    "lateral ventriküller genişlememiş, sol daha belirgin": (None, N, None, None),
    # audit round 8
    "ventrikül boyutları normaldir": (None, N, None, None),
    "lateral ventriküller normalin üst sınırında": (None, N, None, None),
    "ventrikül boyutu normal değerlerden fazladır": (None, A, None, None),
    "sol lateral ventrikül sağ lateral ventrikülün aksine geniştir": (A, Q, None, "sol"),
    "sağ lateral ventrikül sol lateral ventrikül kadar geniş": (N, None, None, None),
    "sol lateral ventrikül sağ lateral ventrikül kadar geniş değil": (Q, None, None, Q),
    "sola kıyasla sağ lateral ventrikül daha geniştir": (A, Q, None, "sağ"),
    "sağ lateral ventrikül sol lateral ventrikülden 3 mm daha geniştir": (A, Q, None, "sağ"),
    "orta hat kaymadan korunmuştur": (None, None, N, None),
    "orta hat yer değiştirmemiştir": (None, None, N, None),
}
SEPARATORS = (", ", " ve ", "; ", " ancak ", " olup ", ". ")


def _finding(text: str) -> Finding:
    return Finding(
        finding_id="x",
        finding_code="VENTRICLE",
        description=text,
        anatomical_location="Beyin",
        finding_status=FindingStatus.UNCERTAIN,
        source_model="vlm-vision-v1",
        evidence_references=[EvidenceReference(evidence_id="e-x", description="kesit", series_instance_uid="s-x")],
    )


def _answer(values: list[str | None]) -> str | None:
    if Q in values:
        return Q
    given = {v for v in values if v is not None}
    return given.pop() if len(given) == 1 else (Q if given else None)


def _sentences(count: int, seed: int):
    rng = random.Random(seed)
    for _ in range(count):
        keys = rng.sample(list(F), rng.choice([2, 3]))
        text, used = keys[0][0].upper() + keys[0][1:], []
        for key in keys[1:]:
            sep = rng.choice(SEPARATORS)
            used.append(sep)
            text += sep + key
        # "sol ventrikülde daralma ve hidrosefali yok" is a denied list in Turkish: open.
        open_ = {keys[i] for i, sep in enumerate(used) if sep == " ve " and keys[i].endswith("daralma")}
        yield text + ".", keys, open_


def test_no_combination_of_known_parts_is_read_the_wrong_way() -> None:
    wrong: list[tuple[str, str, str | None, str]] = []
    for text, keys, open_ in _sentences(4000, seed=5):
        finding = _finding(text)
        for i, aspect in enumerate(ASPECTS):
            answer = _answer([Q if (k in open_ and F[k][i] is not None) else F[k][i] for k in keys])
            got = finding_reading(finding, aspect)
            if answer not in (Q, None) and got is not None and got != answer:
                wrong.append((aspect.key, answer, got, text))
        sides = [Q if (k in open_ and F[k][3]) else F[k][3] for k in keys]
        if Q not in sides:
            named = {s for s in sides if s}
            answer = named.pop() if len(named) == 1 else ("none" if not named else None)
            got = wider_side(finding)
            if answer is not None and got is not None and got != answer:
                wrong.append(("wider_side", answer, got, text))
    assert wrong[:10] == []
