"""English equivalents of the Turkish clinical terms in a retrieval query.

Case queries are Turkish; English sources (the CT/MRI atlas) are found more reliably when the
query also carries their words. Terms come from the team's Turkish-English search dictionary
(``app/llm/data/VetMind_AI_Search_Dictionary.json``, 1,179 terms): every Turkish term found in
the query adds its English term. Matching is on folded tokens with suffix tolerance
("omurilikte" matches "omurilik"), longest term first, so "lomber omurilik" wins over
"omurilik". Deterministic, no model call.

The dictionary is anatomy- and imaging-heavy, so a short list of clinical signs and body
regions that case histories use ("kusma", "felç", "baş eğikliği") is added below.
"""

from __future__ import annotations

import json
import re
from functools import lru_cache
from pathlib import Path

_DICTIONARY = Path(__file__).resolve().parents[1] / "llm" / "data" / "VetMind_AI_Search_Dictionary.json"
_FOLD = str.maketrans("çğıöşüâîû", "cgiosuaiu")
_TOKEN = re.compile(r"[a-z0-9]+")
_MIN_STEM = 4  # shorter term tokens must match a whole query token

# Clinical signs / regions missing from the dictionary (Turkish -> English).
_EXTRA_TERMS: tuple[tuple[str, str], ...] = (
    ("toraks", "thorax"), ("göğüs", "chest"), ("torakolomber", "thoracolumbar spine"),
    ("lomber", "lumbar"), ("lumbosakral", "lumbosacral"), ("omurga", "vertebral column"),
    ("boyun ağrısı", "neck pain"), ("sırt ağrısı", "back pain"), ("ağrı", "pain"),
    ("karın", "abdomen"), ("kusma", "vomiting"), ("ishal", "diarrhea"), ("iştahsızlık", "anorexia"),
    ("kilo kaybı", "weight loss"), ("yabancı cisim", "foreign body"), ("bağırsak", "intestine"),
    ("felç", "paralysis"), ("paralizi", "paralysis"), ("parezi", "paresis"), ("paraparezi", "paraparesis"),
    ("parapleji", "paraplegia"), ("tetrapleji", "tetraplegia"), ("ataksi", "ataxia"),
    ("güçsüzlük", "weakness"), ("arka bacak", "pelvic limb"), ("ön bacak", "thoracic limb"),
    ("öksürük", "cough"), ("dispne", "dyspnea"), ("zorlu solunum", "dyspnea"),
    ("solunum güçlüğü", "respiratory distress"), ("hırıltı", "wheezing"), ("astım", "asthma"),
    ("bronş", "bronchus"), ("bronşit", "bronchitis"), ("kollaps", "collapse"),
    ("kardiyomegali", "cardiomegaly"), ("travma", "trauma"), ("trafik kazası", "vehicular trauma"),
    ("tümör", "neoplasia"), ("herniasyon", "disk herniation"), ("ekstrüzyon", "disk extrusion"),
    ("protrüzyon", "disk protrusion"), ("baş eğikliği", "head tilt"), ("nistagmus", "nystagmus"),
    ("istemsiz göz hareketi", "nystagmus"), ("denge kaybı", "vestibular ataxia"),
    ("epilepsi", "epilepsy"), ("davranış değişikliği", "behavior change"), ("dönme", "circling"),
    ("körlük", "blindness"), ("kafatası", "skull"), ("sütür", "suture"), ("bıngıldak", "fontanelle"),
    ("brakisefal", "brachycephalic"), ("kondrodistrofik", "chondrodystrophic"),
    ("köpek", "dog"), ("kedi", "cat"), ("servikal", "cervical"), ("röntgen", "radiograph"),
    ("bt", "CT"), ("beyin", "brain"),
    # Everyday words vets write in histories (#186): disk hernia, stones, signs.
    ("disk hernisi", "intervertebral disk herniation"), ("disk fıtığı", "intervertebral disk herniation"),
    ("disk herniasyonu", "intervertebral disk herniation"), ("fıtık", "hernia"), ("fıtığı", "hernia"),
    ("herni", "hernia"), ("diyafram hernisi", "diaphragmatic hernia"), ("perineal herni", "perineal hernia"),
    ("taş", "calculi"), ("mesane taşı", "urinary calculi"), ("idrar kesesi taşı", "urinary calculi"),
    ("üriner taş", "urolithiasis"), ("idrar taşı", "urolithiasis"), ("ürolit", "urolith"),
    ("böbrek taşı", "nephrolithiasis"), ("üreter taşı", "ureterolithiasis"), ("safra taşı", "cholelithiasis"),
    ("havale", "seizure"), ("kasılma", "muscle spasm"), ("titreme", "tremor"),
    ("çıkık", "luxation"), ("çıkığı", "luxation"), ("çapraz bağ", "cranial cruciate ligament"),
    ("diz bağı", "cranial cruciate ligament"), ("bağ kopması", "ligament rupture"),
    ("idrar yapamıyor", "urinary retention"), ("idrar yapamama", "urinary retention"),
    ("kanlı idrar", "hematuria"), ("karında sıvı", "peritoneal effusion"), ("assit", "peritoneal effusion"),
    ("zatürre", "pneumonia"), ("kalp büyümesi", "cardiomegaly"), ("yürüyemiyor", "non-ambulatory"),
    ("şişlik", "swelling"), ("iltihap", "inflammation"), ("enfeksiyon", "infection"), ("ateş", "fever"),
    ("tiroid", "thyroid"), ("kulak iltihabı", "otitis"), ("orta kulak", "middle ear"),
    ("burun akıntısı", "nasal discharge"), ("diş", "tooth"), ("göz", "eye"),
    ("spondiloz", "spondylosis"), ("yutma güçlüğü", "dysphagia"),
    ("mide dönmesi", "gastric dilatation-volvulus"), ("bağırsak tıkanması", "intestinal obstruction"),
    ("tıkanma", "obstruction"),
)


# Hedging / filler terms that carry no topic for retrieval.
_SKIP_ENGLISH = frozenset({"suspected", "compatible with", "consistent with", "possible", "probable", "level", "region"})


def fold_tokens(text: str) -> list[str]:
    """Lower-case, accent-folded word tokens ("İdrar Kesesi" -> ["idrar", "kesesi"])."""
    return _tokens(text)


def _tokens(text: str) -> list[str]:
    lowered = (text or "").replace("İ", "i").replace("I", "ı").lower()
    return _TOKEN.findall(lowered.translate(_FOLD))


@lru_cache(maxsize=2)
def _index(path: Path = _DICTIONARY) -> dict[str, list[tuple[tuple[str, ...], str]]]:
    """First token -> [(Turkish term tokens, English term)], longest terms first."""
    data = json.loads(path.read_text(encoding="utf-8"))
    index: dict[str, list[tuple[tuple[str, ...], str]]] = {}
    extra = [{"Turkish_Term": tr, "English_Term": en} for tr, en in _EXTRA_TERMS]
    for term in [*data.get("terms", []), *extra]:
        english = " ".join(str(term.get("English_Term") or "").split())
        if not english or english.lower() in _SKIP_ENGLISH:
            continue
        labels = [term.get("Turkish_Term") or ""]
        labels += [a.get("text", "") for a in term.get("Aliases", []) if a.get("language") == "tr"]
        for label in labels:
            toks = tuple(_tokens(label))
            if not toks or " ".join(toks) == " ".join(_tokens(english)):
                continue  # same word in both languages: adds nothing
            index.setdefault(toks[0][:_MIN_STEM], []).append((toks, english))
    for entries in index.values():
        entries.sort(key=lambda e: -len(e[0]))
    return index


def _match_at(query: list[str], start: int, term: tuple[str, ...]) -> bool:
    if start + len(term) > len(query):
        return False
    for q, t in zip(query[start:], term):
        if not (q.startswith(t) if len(t) >= _MIN_STEM else q == t):
            return False
    return True


def english_terms(text: str, *, limit: int = 24) -> list[str]:
    """English terms for the Turkish dictionary terms in ``text`` (in query order, unique)."""
    query = _tokens(text)
    index = _index()
    covered: set[int] = set()
    found: list[tuple[int, str]] = []
    # Longest matches claim their tokens first; a shorter term inside them is skipped.
    candidates: list[tuple[int, int, str]] = []
    for i, tok in enumerate(query):
        for term, english in index.get(tok[:_MIN_STEM], ()):
            if _match_at(query, i, term):
                candidates.append((len(term), i, english))
    for length, i, english in sorted(candidates, key=lambda c: (-c[0], c[1])):
        span = set(range(i, i + length))
        if span <= covered:
            continue
        covered |= span
        found.append((i, english))
    out: list[str] = []
    for _, english in sorted(found):
        if english.lower() not in (e.lower() for e in out):
            out.append(english)
    return out[:limit]
