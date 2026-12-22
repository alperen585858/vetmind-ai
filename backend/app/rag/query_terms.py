"""English equivalents of the Turkish clinical terms in a retrieval query.

Case queries are Turkish; English sources (the CT/MRI atlas) are found more reliably when the
query also carries their words. Terms come from the team's Turkish-English search dictionary
(``app/llm/data/VetMind_AI_Search_Dictionary.json``, 1,179 terms): every Turkish term found in
the query adds its English term. Matching is on folded tokens with suffix tolerance
("omurilikte" matches "omurilik", and a final k/t/p/ç may soften before a vowel: "fıtığı"
matches "fıtık"). The term with the most words wins, then the longest word, so "lomber
omurilik" wins over "omurilik" and "beyincik" over "beyin". Terms spelled the same in both
languages ("intervertebral disk", "otitis media") are kept: the book query is English only.
Deterministic, no model call.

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
    # #186: how vets write disc disease, and hernias that are not discs. "herniasyon" alone
    # stays "disk herniation" (spine reports), but brain herniations must not become discs.
    ("disk hernisi", "intervertebral disk herniation"), ("disk fıtığı", "intervertebral disk herniation"),
    ("disk herniasyonu", "intervertebral disk herniation"), ("disk ekstrüzyonu", "intervertebral disk extrusion"),
    ("disk protrüzyonu", "intervertebral disk protrusion"), ("disk materyali", "intervertebral disk material"),
    ("disk dejenerasyonu", "intervertebral disk degeneration"), ("disk aralığı", "intervertebral disk space"),
    ("bel fıtığı", "thoracolumbar intervertebral disk herniation"),
    ("boyun fıtığı", "cervical intervertebral disk herniation"), ("fıtık", "hernia"), ("herni", "hernia"),
    ("diyafram hernisi", "diaphragmatic hernia"), ("diyafragma hernisi", "diaphragmatic hernia"),
    ("perineal herni", "perineal hernia"), ("inguinal herni", "inguinal hernia"),
    ("umbilikal herni", "umbilical hernia"), ("serebellar herniasyon", "cerebellar herniation"),
    ("beyin herniasyonu", "brain herniation"), ("transtentoryal herniasyon", "transtentorial herniation"),
    ("kafa içi basınç", "intracranial pressure"), ("basınç", "pressure"),
    # Stones: "taş" is too short for prefix matching; "taşı" alone would match "taşınmış" (moved).
    ("taş", "calculi"), ("taşları", "calculi"), ("üriner taş", "urolithiasis"),
    ("idrar taşı", "urolithiasis"), ("mesane taşı", "urinary calculi"), ("idrar kesesi taşı", "urinary calculi"),
    ("böbrek taşı", "renal calculi"), ("üreter taşı", "ureteral calculi"), ("üretra taşı", "urethral calculi"),
    # Spine and neuro terms the case histories and reports use.
    ("fibrokartilaj emboli", "fibrocartilaginous embolism"),
    ("fibrokartilajinöz emboli", "fibrocartilaginous embolism"), ("fke", "fibrocartilaginous embolism"),
    ("atlantoaksiyel instabilite", "atlantoaxial instability"), ("atlantoaksiyel", "atlantoaxial"),
    ("kontrast tutulumu", "contrast enhancement"), ("kontrast tutulum", "contrast enhancement"),
    ("sinyal artışı", "signal increase hyperintensity"), ("çıkık", "luxation"),
    ("inme", "stroke infarction"), ("spondiloz", "spondylosis deformans"), ("spondilit", "spondylitis"),
    ("kauda ekina", "cauda equina"), ("kauda ekina sendromu", "cauda equina syndrome"),
    ("sinir kökü", "nerve root"), ("sinir kökleri", "nerve roots"), ("epidural yağ", "epidural fat"),
    ("subaraknoid boşluk", "subarachnoid space"), ("omur kırığı", "vertebral fracture"),
    ("kompresyon kırığı", "compression fracture"), ("beyincik", "cerebellum"),
    ("hematomiyeli", "hematomyelia"), ("miyelomalazi", "myelomalacia"), ("miyelopati", "myelopathy"),
    ("radikülopati", "radiculopathy"), ("kist", "cyst"), ("araknoid kist", "arachnoid diverticulum"),
    ("araknoid divertikül", "arachnoid diverticulum"), ("nekrotizan ensefalit", "necrotizing encephalitis"),
    ("kardiyomiyopati", "cardiomyopathy"), ("lenf nodu", "lymph node"), ("lenf nodları", "lymph nodes"),
    ("burun akıntısı", "nasal discharge"), ("difüzyon kısıtlılığı", "restricted diffusion"),
    ("difüzyon kısıtlanması", "restricted diffusion"),
    # Possessive forms that drop a vowel ("karın" -> "karnı") escape prefix matching.
    ("karnı", "abdomen"), ("burun", "nose nasal"), ("burnu", "nose nasal"), ("ağız", "oral cavity"),
    ("ağzı", "oral cavity"), ("boynu", "neck"), ("göğsü", "chest"),
    # Everyday words vets write in histories (#186, merged from main): signs, joints, abdomen.
    ("fıtığı", "hernia"), ("ürolit", "urolith"), ("safra taşı", "cholelithiasis"), ("havale", "seizure"),
    ("kasılma", "muscle spasm"), ("titreme", "tremor"), ("çıkığı", "luxation"),
    ("çapraz bağ", "cranial cruciate ligament"), ("diz bağı", "cranial cruciate ligament"),
    ("bağ kopması", "ligament rupture"), ("idrar yapamıyor", "urinary retention"),
    ("idrar yapamama", "urinary retention"), ("kanlı idrar", "hematuria"),
    ("karında sıvı", "peritoneal effusion"), ("assit", "peritoneal effusion"), ("zatürre", "pneumonia"),
    ("kalp büyümesi", "cardiomegaly"), ("yürüyemiyor", "non-ambulatory"), ("şişlik", "swelling"),
    ("iltihap", "inflammation"), ("enfeksiyon", "infection"), ("ateş", "fever"), ("tiroid", "thyroid"),
    ("kulak iltihabı", "otitis"), ("orta kulak", "middle ear"), ("diş", "tooth"), ("göz", "eye"),
    ("yutma güçlüğü", "dysphagia"), ("mide dönmesi", "gastric dilatation-volvulus"),
    ("bağırsak tıkanması", "intestinal obstruction"), ("tıkanma", "obstruction"),
    # Topics of the CT/MRI atlas that had no term, in the words the atlas uses. Without them a search
    # came back empty ("tükürük bezi") or went to another organ ("böbrek üstü bezi" -> "kidney").
    # Head and neck
    ("tükürük bezi", "salivary gland"), ("tükürük kisti", "sialocele"), ("sialosel", "sialocele"),
    ("mukosel", "mucocele"), ("çene eklemi", "temporomandibular joint"), ("çene", "mandible"),
    ("üst çene", "maxilla"), ("göz arkası", "retrobulbar"), ("göz çukuru", "orbit"),
    ("retrobulber", "retrobulbar"), ("retina dekolmanı", "retinal detachment"), ("katarakt", "cataract"),
    ("lens luksasyonu", "lens luxation"), ("diş kökü", "tooth root"), ("larinks", "larynx"),
    ("gırtlak", "larynx"), ("yutak", "pharynx"), ("bademcik", "tonsil"), ("paratiroid", "parathyroid"),
    ("guatr", "thyroid enlargement"), ("burun kanaması", "nasal epistaxis"), ("burun tümörü", "nasal neoplasia"),
    ("polip", "polyp"),
    # Brain and nerves
    ("hipofiz", "pituitary gland"), ("hipofiz tümörü", "pituitary neoplasia"), ("cushing", "hyperadrenocorticism"),
    ("trigeminal", "trigeminal nerve"), ("yüz siniri", "facial nerve"), ("fasiyal sinir", "facial nerve"),
    ("gliom", "glioma"), ("beyin kanaması", "intracranial hemorrhage"), ("siyatik sinir", "sciatic nerve"),
    ("sinir kılıfı tümörü", "nerve sheath neoplasia"),
    # Spine
    ("hemivertebra", "hemivertebra"), ("kama omur", "hemivertebra"), ("son plak", "vertebral endplate"),
    ("wobbler", "cervical spondylomyelopathy"), ("diskospondilit", "discospondylitis"),
    # The atlas nearly always writes "syringohydromyelia", and the embedding model does not link the two words.
    ("siringomiyeli", "syringohydromyelia"), ("syringomyelia", "syringohydromyelia"),
    ("sirinks", "syringohydromyelia"), ("syrinx", "syringohydromyelia"),
    # Thorax
    ("diyafram fıtığı", "diaphragmatic hernia"), ("diyafram yırtığı", "diaphragmatic hernia"), ("kaburga", "rib"),
    ("perikard", "pericardium"), ("kalp zarı", "pericardium"), ("perikard efüzyonu", "pericardial effusion"),
    ("perikardiyal efüzyon", "pericardial effusion"), ("mediasten", "mediastinum"), ("yemek borusu", "esophagus"),
    ("soluk borusu", "trachea"), ("pulmoner emboli", "pulmonary thromboembolism"),
    ("bronşektazi", "bronchiectasis"), ("akciğer lobu torsiyonu", "lung lobe torsion"),
    ("akciğer lobu dönmesi", "lung lobe torsion"),
    # Abdomen
    ("portosistemik şant", "portosystemic shunt"), ("karaciğer şantı", "portosystemic shunt"), ("şant", "shunt"),
    ("safra yolu", "bile duct"), ("safra kesesi taşı", "cholelithiasis"), ("invajinasyon", "intussusception"),
    ("bağırsak düğümlenmesi", "intestinal volvulus"), ("insülinom", "insulinoma"),
    ("böbrek üstü bezi", "adrenal gland"), ("böbreküstü bezi", "adrenal gland"), ("böbrek üstü", "adrenal gland"),
    ("böbreküstü", "adrenal gland"), ("adrenal", "adrenal gland"), ("idrar kaçırma", "urinary incontinence"),
    ("rahim", "uterus"), ("piyometra", "pyometra uterus"), ("yumurtalık", "ovary"), ("testis", "testis"),
    # Limbs
    ("dirsek", "elbow"), ("koronoid", "coronoid process"), ("kalça", "hip"), ("diz eklemi", "stifle joint"),
    ("dizde", "stifle"), ("diz kapağı", "patella"), ("diz kapağı çıkığı", "patellar luxation"),
    ("menisküs", "meniscus"), ("omuz", "shoulder"), ("ayak bileği", "tarsus"),
    ("arka bacak bileği", "tarsus"), ("ön bacak bileği", "carpus"), ("el bileği", "carpus"),
    ("kemik iltihabı", "osteomyelitis"), ("kemik yıkımı", "osteolysis"), ("kemik tümörü", "bone neoplasia"),
    ("kemik kisti", "bone cyst"), ("eklem iltihabı", "arthritis"), ("eklem kireçlenmesi", "osteoarthritis"),
    # On its own the word means calcium in any tissue ("böbrekte kireçlenme").
    ("kireçlenme", "mineralization"),
    ("periost reaksiyonu", "periosteal reaction"),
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
    # Extra terms first: on the same Turkish label they win over the dictionary entry.
    for term in [*extra, *data.get("terms", [])]:
        english = " ".join(str(term.get("English_Term") or "").split())
        if not english or english.lower() in _SKIP_ENGLISH:
            continue
        labels = [term.get("Turkish_Term") or ""]
        labels += [a.get("text", "") for a in term.get("Aliases", []) if a.get("language") == "tr"]
        for label in labels:
            toks = tuple(_tokens(label))
            if not toks:
                continue
            index.setdefault(toks[0][:_MIN_STEM], []).append((toks, english))
    for entries in index.values():
        entries.sort(key=lambda e: (-len(e[0]), -sum(map(len, e[0]))))
    return index


# Final consonants that soften before a vowel suffix (folded): fıtık -> fıtığı, kanat -> kanadı.
_SOFTENED = {"k": "g", "t": "d", "p": "b", "c": "c"}


# Words that only start like a term (folded): "santimetre" is not "şant", "polipne" is not "polip".
_LOOKALIKES = ("santim", "santiy", "santri", "santral", "polipne", "adrenalin")

# "ödeme" is "payment" and also "to the edema"; with any further suffix it is only "payment".
# Only clear payment wording counts: a missed one costs a wrong source, a wrong one hides edema.
_PAYMENT = "odeme"
# Not "havale" (also a seizure) or "banka" ("kan bankası").
_BILLING = ("fatura", "abonelik", "kredi", "taksit", "ucret", "borc", "makbuz", "nakit", "fiyat")
_AFTER_PAYMENT = ("yontem", "secene", "iptal", "sayfa", "tarihi", "islem", "makbuz")
_AFTER_PAYMENT_WHOLE = frozenset({"yap", "yapmak", "yolu", "yollari", "plani", "sistemi", "al", "almak"})


def _is_payment(query: list[str], i: int) -> bool:
    """Whether the word at ``i`` is "ödeme" in the sense of payment."""
    if query[i] != _PAYMENT:
        return False
    following = query[i + 1] if i + 1 < len(query) else ""
    return (
        len(query) == 1
        or following in _AFTER_PAYMENT_WHOLE
        or following.startswith(_AFTER_PAYMENT)
        or any(w.startswith(_BILLING) for w in query)
    )


def _token_matches(q: str, t: str) -> bool:
    if len(t) < _MIN_STEM:
        return q == t
    if any(q.startswith(w) and not t.startswith(w) for w in _LOOKALIKES):
        return False
    if q.startswith(_PAYMENT) and len(q) > len(_PAYMENT):
        return False
    if q.startswith(t):
        return True
    soft = _SOFTENED.get(t[-1])
    return soft is not None and len(q) > len(t) and q.startswith(t[:-1] + soft)


def _match_at(query: list[str], start: int, term: tuple[str, ...]) -> bool:
    if start + len(term) > len(query):
        return False
    return all(
        _token_matches(q, t) or (len(term) > 1 and _short_with_suffix(q, t)) for q, t in zip(query[start:], term)
    )


def _short_with_suffix(q: str, t: str) -> bool:
    """"bağda" for "bağ". Only inside a longer term: the other words make sure it is the right one."""
    return len(t) == _MIN_STEM - 1 and q.startswith(t) and len(q) - len(t) <= 3


def english_terms(text: str, *, limit: int = 24) -> list[str]:
    """English terms for the Turkish dictionary terms in ``text`` (in query order, unique)."""
    query = _tokens(text)
    index = _index()
    covered: set[int] = set()
    found: list[tuple[int, str]] = []
    # Longest matches claim their tokens first; a shorter term inside them is skipped.
    candidates: list[tuple[int, int, int, str]] = []
    for i, tok in enumerate(query):
        for term, english in index.get(tok[:_MIN_STEM], ()):
            if _match_at(query, i, term) and not (len(term) == 1 and _is_payment(query, i)):
                candidates.append((len(term), sum(map(len, term)), i, english))
    # Most words first, then the longest spelling ("beyincik" over "beyin"), then query order.
    for length, _, i, english in sorted(candidates, key=lambda c: (-c[0], -c[1], c[2])):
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

