"""English equivalents of Turkish query terms (for English reference-book sources)."""

from __future__ import annotations

from app.rag.query_terms import english_terms


def test_dictionary_terms_with_turkish_suffixes() -> None:
    terms = english_terms("C2–C3 seviyesinde ekstradural omurilik basısı")
    assert "spinal cord" in terms and "compression" in terms and "extradural" in terms


def test_clinical_signs_from_the_supplement() -> None:
    assert english_terms("köpek kusma ve karın ağrısı") == ["dog", "vomiting", "abdomen", "pain"]
    assert "head tilt" in english_terms("ani başlayan baş eğikliği")


def test_longest_term_wins_and_results_are_unique() -> None:
    terms = english_terms("servikal omurilik ve servikal omurilikte bası")
    assert terms.count("cervical spinal cord") == 1
    assert "spinal cord" not in terms  # covered by the longer term


def test_hedging_words_and_empty_input_add_nothing() -> None:
    assert "suspected" not in english_terms("şüpheli kitle")
    assert english_terms("") == []


def test_how_vets_write_disc_disease_finds_the_disc_terms() -> None:
    # #186: "disk hernisi" / "disk fıtığı" added no disc term, so book passages came from other chapters.
    assert "intervertebral disk herniation" in english_terms("köpek omurilik disk hernisi")
    assert english_terms("disk fıtığı") == ["intervertebral disk herniation"]
    assert english_terms("bel fıtığı") == ["thoracolumbar intervertebral disk herniation"]


def test_final_consonant_softening_still_matches() -> None:
    # fıtık -> fıtığı, kontrast tutulum -> tutulumu; softening needs a suffix after it.
    assert english_terms("fıtığı") == ["hernia"]
    assert english_terms("fıtık") == ["hernia"]


def test_brain_herniation_and_intracranial_pressure_are_not_disc_or_cord_terms() -> None:
    assert english_terms("serebellar herniasyon") == ["cerebellar herniation"]
    assert english_terms("kafa içi basınç artışı") == ["intracranial pressure"]
    assert english_terms("diyafram hernisi") == ["diaphragmatic hernia"]


def test_longer_spelling_wins_over_a_word_it_starts_with() -> None:
    assert english_terms("beyincik") == ["cerebellum"]  # not "brain"
    assert english_terms("hematomiyeli") == ["hematomyelia"]  # not "hematoma"


def test_stones_keep_both_organ_and_stone() -> None:
    assert english_terms("idrar kesesi taşı") == ["urinary calculi"]
    assert english_terms("böbrek taşı") == ["renal calculi"]  # the atlas's own words


def test_terms_spelled_the_same_in_both_languages_are_kept() -> None:
    # The book query is English only: dropping these lost the topic entirely.
    assert english_terms("otitis media") == ["otitis media"]
    assert "intervertebral disk" in english_terms("intervertebral disk dejenerasyonu")


def test_adrenal_gland_is_not_the_kidney() -> None:
    assert english_terms("böbrek üstü bezi tümörü") == ["adrenal gland", "neoplasia"]
    assert english_terms("sol böbrek üstü bezinde büyüme")[0] == "adrenal gland"
    assert english_terms("böbreküstü bezi") == ["adrenal gland"]


def test_atlas_topics_that_had_no_term() -> None:
    for turkish, english in (
        ("tükürük bezi mukoseli", "salivary gland"),
        ("portosistemik şant", "portosystemic shunt"),
        ("perikard efüzyonu", "pericardial effusion"),
        ("çene eklemi çıkığı", "temporomandibular joint"),
        ("larinkste kalınlaşma", "larynx"),
        ("hipofiz bölgesinde kitle", "pituitary gland"),
        ("diskospondilit", "discospondylitis"),
    ):
        assert english in english_terms(turkish), turkish


def test_a_short_word_inside_a_longer_term_may_carry_a_suffix() -> None:
    assert english_terms("çapraz bağda kopma")[0] == "cranial cruciate ligament"
    assert english_terms("bağımsız") == []  # alone, a short word is still matched whole


def test_words_that_only_start_like_a_term_are_not_that_term() -> None:
    assert english_terms("3 santimetrelik kitle") == ["mass"]
    assert english_terms("santrifüj sonrası") == []
    assert "polyp" not in english_terms("polipne ve halsizlik")
    assert "adrenal gland" not in english_terms("adrenalin uygulandı")
    assert english_terms("şantın kapatılması")[0] == "shunt"


def test_a_term_is_not_a_diagnosis_it_does_not_mean() -> None:
    assert english_terms("böbrekte kireçlenme") == ["kidney", "mineralization"]
    assert english_terms("eklem kireçlenmesi") == ["osteoarthritis"]
    assert english_terms("bağırsak düğümlenmesi") == ["intestinal volvulus"]
    assert english_terms("arka bacak bileği") == ["tarsus"]


def test_payment_is_not_edema() -> None:
    for text in (
        "ödeme", "fatura ödeme abonelik iptali", "ödeme yöntemi", "ödeme yolu", "kredi kartı ödemesi",
        "köpek ameliyatı ödeme taksit", "ödeme sistemi", "ödemeler gecikti", "ödemeyi iptal et", "ödemenin tarihi",
    ):
        assert "edema" not in " ".join(english_terms(text)), text


def test_edema_keeps_its_dative_and_other_suffixes() -> None:
    # "ödeme" is also "to the edema"; it is payment only in clear payment wording.
    for text in (
        "ödem", "ödemi", "ödemde artış", "ödemli doku", "ödeme bağlı kalınlaşma", "ödeme sekonder değişiklik",
        "ödeme eşlik eden", "ödeme yol açan", "beyinde ödeme", "akciğerde ödeme dönüşen opasite",
        "ödeme bağlanabilir", "ödeme bağlanan sinyal", "ödeme uyan görünüm", "ödeme uygun görünüm",
        "ödeme sebep olan durum", "ödeme yönelik tedavi", "ödeme karşı tedavi", "ödeme dair bulgu",
        "ödeme rastlandı", "dokuda ödeme", "ödeme sistemik neden",
        "havale sonrası beyinde ödeme", "ödeme bağlı havale", "kan bankası ödeme bağlı",
    ):
        assert "edema" in " ".join(english_terms(text)), text


def test_syringomyelia_uses_the_word_of_the_atlas() -> None:
    for text in ("siringomiyeli", "syringomyelia cavalier king charles", "sirinks", "syrinx"):
        assert english_terms(text) == ["syringohydromyelia"], text
