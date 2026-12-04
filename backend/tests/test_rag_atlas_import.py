"""CT/MRI atlas import: page cleaning, topic / figure splitting, region tags, store removal.

The page strings mimic pypdf output of the real book: prose lines end with a space,
headings do not; running headers, soft hyphens and word fragments are left in.
"""

from __future__ import annotations

from app.rag import atlas_import
from app.rag.atlas_import import (
    SOURCE_PREFIX,
    Chapter,
    OutlineEntry,
    chapter_regions,
    chapter_sources,
    chapters_from_outline,
    clean_page_lines,
    figure_cases,
    is_heading,
    split_topics,
    tidy,
)
from app.rag.embedding_retriever import EmbeddingRagRetriever
from app.rag.relevance import RagFilter
from app.rag.source_cards import SourceCardTagger, manual_card, rule_card
from app.rag.vector_store import JsonVectorStore

CHAPTER = Chapter("3.5", "Intervertebral disk disease and other degenerative disorders", 0, 2,
                  ["Intervertebral disk disease", "References"])

FIRST_PAGE = (
    "Atlas of Small Animal CT and MRI, First Edition. Erik R. Wisner and Allison L. Zwingenberger. \n"
    "© 2015 John Wiley & Sons, Inc. Published 2015 by John Wiley & Sons, Inc.\n"
    "355\n"
    "3.5\n"
    "Intervertebral disk disease\n"
    "Intervertebral disk extrusion\n"
    "Disk extrusion is the most common cause of acute myelo\xad\n"
    "pathy in chondrodystrophic dogs. Extruded material is \n"
    "usually mineralized and lies in the ventral extradural \n"
    " s\n"
    "pace.12,13\n"
    "Cauda equina and lumbosacral disorders\n"
    "Static and dynamic lumbosacral abnormalities cause \n"
    "cauda equina syndrome. German Shepherd Dogs are over\xad\n"
    "represented.20–22 The L7–\n"
    "S1 foraminal area is smaller on extended limb images \n"
    "(Figure\xa03.5.12). Positional studies can help with dynamic \n"
    "foraminal entrapment and are often acute‐\n"
    "onset presentations.\n"
    "Intervertebral disk disease and other degenerative disorders\n"
)

FIGURE_PAGE = (
    "356 Atlas of Small Animal CT and MRI\n"
    "356\n"
    "(a) T2, SP (b) T1, SP (c) T1+C, SP\n"
    "10y FS Poodle with peracute tetraparesis. There is T2 hyperintense material in the ventral \n"
    "vertebral canal at C3–4 that compresses the spinal cord ( a,b: arrowhead).\n"
    "Figure 3.5.12 Hydrated Disk Extrusion (Canine) MR\n"
    "Figure 3.5.13 Disk Extrusion (Feline) CT\n"
    "(a) CT, TP\n"
    "12y MC Domestic Shorthair cat with acute paraparesis. Mineralized material lies \n"
    "in the vertebral canal at T12–13 and compresses the spinal cord from the left side; \n"
    "a hemilaminectomy removed the material.\n"
)

REFERENCES_PAGE = (
    "Intervertebral Disk Disease and Other Degenerative Disorders 357\n"
    "357\n"
    "References\n"
    "1. Author A. A study of disks. Vet Radiol Ultrasound. 2003;44:409–413.\n"
)


# --- cleaning ------------------------------------------------------------------------


def test_clean_page_lines_drops_running_header_page_number_and_footer() -> None:
    lines = clean_page_lines(FIRST_PAGE, CHAPTER.title)
    text = "\n".join(lines)
    assert "First Edition" not in text and "©" not in text
    assert "355" not in text and "3.5\n" not in text
    assert lines[-1].strip() != CHAPTER.title  # footer gone
    assert lines[0] == "Intervertebral disk disease"


def test_clean_page_lines_drops_book_header_without_number_line() -> None:
    lines = clean_page_lines("360 Atlas of Small Animal CT and MRI\n(a) CT, TP\n9y M Basset Hound.\n", CHAPTER.title)
    assert lines == ["(a) CT, TP", "9y M Basset Hound."]


def test_tidy_removes_citations_figure_refs_and_soft_hyphens() -> None:
    out = tidy("Dogs are over\xadrepresented.20–22 The area (Figures\xa03.5.1, 3.5.2) is small.25 CT helps.")
    assert out == "Dogs are overrepresented. The area is small. CT helps."


def test_tidy_keeps_vertebral_levels() -> None:
    assert tidy("Compression at T13–L1 and C6–7 was seen.") == "Compression at T13–L1 and C6–7 was seen."


def test_heading_needs_no_trailing_space_and_no_sentence_end() -> None:
    assert is_heading("Cauda equina and lumbosacral disorders", "Static and dynamic")
    assert not is_heading("Static and dynamic lumbosacral abnormalities cause ", "cauda")
    assert not is_heading("onset presentations.", "Next")
    assert not is_heading("In earlier phases of aspergillosis, cross‐", "sectional")
    assert not is_heading("C S", "Text")
    assert not is_heading("Series Phase Start End Direction Collimation Algorithm Contrast medium", "x")


# --- topics --------------------------------------------------------------------------


def test_split_topics_by_subsection_and_heading_and_rejoins_words(monkeypatch) -> None:  # noqa: ANN001
    monkeypatch.setattr(atlas_import, "MIN_TOPIC_CHARS", 0)
    lines = clean_page_lines(FIRST_PAGE, CHAPTER.title)
    topics = split_topics(lines, CHAPTER.subsections)
    by_heading = {t.heading: t for t in topics}
    assert set(by_heading) >= {"Intervertebral disk extrusion", "Cauda equina and lumbosacral disorders"}
    disk = by_heading["Intervertebral disk extrusion"]
    assert disk.subsection == "Intervertebral disk disease"
    assert "myelopathy" in disk.text and "space." in disk.text and "s pace" not in disk.text
    cauda = by_heading["Cauda equina and lumbosacral disorders"].text
    assert "overrepresented. The L7–S1 foraminal" in cauda
    assert "acute-onset" in cauda
    assert "Figure" not in cauda and "20–22" not in cauda


def test_short_topics_merge_into_the_next_one() -> None:
    topics = split_topics(clean_page_lines(FIRST_PAGE, CHAPTER.title), CHAPTER.subsections)
    assert [t.heading for t in topics] == ["Intervertebral disk extrusion - Cauda equina and lumbosacral disorders"]


def test_split_topics_stops_at_references() -> None:
    lines = ["Neoplasia", "Tumors are rare in this region and are hard to see. ", "References", "1. A. B."]
    topics = split_topics(lines, ["Neoplasia", "References"])
    assert all("A. B." not in t.text for t in topics)


# --- figures -------------------------------------------------------------------------


def test_figure_cases_pair_captions_with_titles_and_species() -> None:
    figs = figure_cases(clean_page_lines(FIGURE_PAGE, CHAPTER.title))
    assert [(f.number, f.title, f.species, f.modality) for f in figs] == [
        ("3.5.12", "Hydrated Disk Extrusion", "canine", "MR"),
        ("3.5.13", "Disk Extrusion", "feline", "CT"),
    ]
    assert figs[0].text.startswith("10y FS Poodle") and "(a) T2" not in figs[0].text
    assert figs[1].text.startswith("12y MC Domestic Shorthair")


# --- sources -------------------------------------------------------------------------


def test_chapter_sources_text_and_figure_groups() -> None:
    sources = chapter_sources(CHAPTER, [FIRST_PAGE, FIGURE_PAGE, REFERENCES_PAGE])
    ids = {s.source_id: s for s in sources}
    assert all(sid.startswith(SOURCE_PREFIX) for sid in ids)
    texts = [s for s in sources if s.kind == "text"]
    assert any("Cauda equina" in s.title and s.regions == ("SPINE_TL",) for s in texts)
    assert all("Vet Radiol Ultrasound" not in s.passage for s in sources)
    canine = ids["atlas-ctmri-3.5-fig12"]
    feline = ids["atlas-ctmri-3.5-fig13"]
    assert canine.title == "CT/MRI Atlas · Figure 3.5.12 Hydrated Disk Extrusion (Canine, MR)"
    assert canine.species == ("canine",) and feline.species == ("feline",)
    # Written levels: C3–4 -> cervical, T12–13 -> thoracolumbar.
    assert canine.regions == ("CERVICAL",) and feline.regions == ("SPINE_TL",)
    row = canine.as_row()
    assert row["approved"] is False and row["regions"] == ["CERVICAL"]


def test_chapters_from_outline_ranges_and_subsections() -> None:
    entries = [
        OutlineEntry(0, "Section 3: Vertebral Column & Spinal Cord", 288),
        OutlineEntry(1, "Chapter 3.5 Intervertebral disk disease", 364),
        OutlineEntry(2, "Intervertebral disk disease", 364),
        OutlineEntry(2, "References", 380),
        OutlineEntry(1, "Chapter 3.6 Brachial and lumbosacral plexus", 385),
        OutlineEntry(0, "Section 4: Thorax", 396),
        OutlineEntry(0, "Index", 690),
    ]
    chapters = chapters_from_outline(entries, 704)
    assert [(c.number, c.first_page, c.last_page) for c in chapters] == [("3.5", 364, 384), ("3.6", 385, 395)]
    assert chapters[0].subsections == ["Intervertebral disk disease", "References"]


def test_chapter_regions() -> None:
    assert chapter_regions("2.8") == ("BRAIN",)
    assert chapter_regions("1.4") == ("SKULL",)
    assert chapter_regions("1.2") == ("HEAD_NECK",)
    assert chapter_regions("4.2") == ("THORAX",)
    assert chapter_regions("5.4") == ("ABDOMEN",)
    assert chapter_regions("6.2") == ("MSK",)
    assert chapter_regions("3.1", "Cervical spondylomyelopathy") == ("CERVICAL",)
    assert chapter_regions("3.2", "Thoracolumbar fracture/luxation") == ("SPINE_TL",)
    assert chapter_regions("3.4", "Meningioma") == ("SPINE",)
    assert chapter_regions("3.4", "Meningioma", "A mass at C2 and at L4.") == ("SPINE",)
    assert chapter_regions("3.4", "Meningioma", "A dural mass at L4–5.") == ("SPINE_TL",)


# --- new region tags in the knowledge base ----------------------------------------


def test_new_region_tags_are_kept_on_manual_cards_but_never_set_by_rules() -> None:
    assert manual_card("text", ["ABDOMEN", "bogus"], []).regions == ("ABDOMEN",)
    card = rule_card("Liver and spleen", "Abdomen", "The liver and spleen are enlarged in the abdomen.")
    assert not set(card.regions) & {"ABDOMEN", "HEAD_NECK", "MSK"}


def _store_with_abdomen_source() -> JsonVectorStore:
    store = JsonVectorStore(path=None)
    store.reindex_seed(persist=False)
    store.add_documents_bulk(
        [
            {
                "source_id": f"{SOURCE_PREFIX}5.4-t01",
                "title": "CT/MRI Atlas 5.4 · Gastric foreign body",
                "section": "5.4 Gastrointestinal tract",
                "passage": "Gastric foreign bodies cause vomiting and abdominal pain; the stomach is distended. " * 3,
                "regions": ["ABDOMEN"],
                "species": [],
            }
        ],
        tagger=SourceCardTagger(),
    )
    return store


QUERY = "köpek kusma karın ağrısı mide yabancı cisim gastric foreign body vomiting abdominal pain stomach"


def test_abdomen_source_hidden_from_brain_cases() -> None:
    retriever = EmbeddingRagRetriever(store=_store_with_abdomen_source(), supplementary_min_cosine=0.0)
    brain = retriever.retrieve(QUERY, top_k=8, filters=RagFilter(region="BRAIN", species="canine", modality="CT"))
    assert all(not h.source_id.startswith(SOURCE_PREFIX) for h in brain)


def test_book_passages_are_added_after_the_main_ranking_never_instead() -> None:
    store = _store_with_abdomen_source()
    flt = RagFilter(region="THORAX", species="canine", modality="XR")
    thorax_query = "köpek röntgen toraks öksürük akciğer bronş patern"
    without = EmbeddingRagRetriever(store=store, supplementary_top_k=0).retrieve(thorax_query, top_k=4, filters=flt)
    store.add_documents_bulk(
        [{"source_id": f"{SOURCE_PREFIX}4.5-t01", "title": "CT/MRI Atlas 4.5 · Bronchitis",
          "section": "4.5 Airways", "passage": "Chronic bronchitis thickens the bronchial walls; cough. " * 4,
          "regions": ["THORAX"], "species": []}],
        tagger=SourceCardTagger(),
    )
    with_book = EmbeddingRagRetriever(store=store, supplementary_min_cosine=0.0).retrieve(
        thorax_query, top_k=4, filters=flt
    )
    main = [h.source_id for h in with_book if not h.source_id.startswith(SOURCE_PREFIX)]
    book = [h.source_id for h in with_book if h.source_id.startswith(SOURCE_PREFIX)]
    assert main == [h.source_id for h in without]  # curated ranking untouched
    assert 1 <= len(book) <= EmbeddingRagRetriever.SUPPLEMENTARY_TOP_K
    assert [h.source_id for h in with_book][: len(main)] == main  # book passages come last


def test_other_case_can_get_book_passages_when_nothing_curated_fits() -> None:
    retriever = EmbeddingRagRetriever(store=_store_with_abdomen_source(), supplementary_min_cosine=0.0)
    other = retriever.retrieve(QUERY, top_k=4, filters=RagFilter(region="OTHER", species="canine", modality="CT"))
    assert any(h.source_id.startswith(SOURCE_PREFIX) for h in other)


def test_hash_backend_adds_no_book_passages_by_default() -> None:
    # Hash vectors can't match Turkish queries to English text: book passages stay off.
    retriever = EmbeddingRagRetriever(store=_store_with_abdomen_source())
    other = retriever.retrieve(QUERY, top_k=4, filters=RagFilter(region="OTHER", species="canine", modality="CT"))
    assert all(not h.source_id.startswith(SOURCE_PREFIX) for h in other)


def test_free_search_ranks_every_source_together() -> None:
    retriever = EmbeddingRagRetriever(store=_store_with_abdomen_source())
    hits = retriever.retrieve("gastric foreign body vomiting stomach", top_k=3)
    assert hits and hits[0].source_id.startswith(SOURCE_PREFIX)


def test_remove_sources_by_prefix_keeps_seed() -> None:
    store = _store_with_abdomen_source()
    before = len(store)
    assert store.remove_sources(SOURCE_PREFIX) == 1
    assert len(store) == before - 1
    assert store.remove_sources(SOURCE_PREFIX) == 0
    assert any(d.source_id.startswith("kb-") for d in store.documents)


def _store_with_disc_chapter():  # noqa: ANN202
    store = JsonVectorStore(path=None)
    store.reindex_seed(persist=False)
    store.add_documents_bulk(
        [{"source_id": f"{SOURCE_PREFIX}3.5-t02", "title": "CT/MRI Atlas 3.5 · Intervertebral disk herniation",
          "section": "3.5 Degenerative disease",
          "passage": "Intervertebral disk herniation: extrusion and protrusion of the intervertebral disk. " * 3,
          "regions": ["SPINE"], "species": []}],
        tagger=SourceCardTagger(),
    )
    return store


def test_free_search_also_searches_the_english_terms_of_a_turkish_query() -> None:
    # #187: "bel fıtığı" shares no word with the English chapter; its English terms do.
    store = _store_with_disc_chapter()
    expanded = EmbeddingRagRetriever(store=store).retrieve("bel fıtığı", top_k=5)
    plain = EmbeddingRagRetriever(store=store, free_search_expand=False).retrieve("bel fıtığı", top_k=5)
    assert expanded and expanded[0].source_id == f"{SOURCE_PREFIX}3.5-t02"
    assert f"{SOURCE_PREFIX}3.5-t02" not in [h.source_id for h in plain]


def test_free_search_drops_weak_matches_instead_of_padding() -> None:
    # Before #187 the free search kept anything above cosine 0.05, so any query filled the list.
    retriever = EmbeddingRagRetriever(store=_store_with_disc_chapter())
    assert retriever.retrieve("yarın hava nasıl olacak", top_k=5) == []
    legacy = EmbeddingRagRetriever(
        store=_store_with_disc_chapter(), min_cosine=EmbeddingRagRetriever.LEGACY_MIN_COSINE, relative_floor=0.0
    )
    assert len(legacy.retrieve("köpek omurilik", top_k=5)) >= len(retriever.retrieve("köpek omurilik", top_k=5))
