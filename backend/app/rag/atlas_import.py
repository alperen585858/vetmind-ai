"""Turn the "Atlas of Small Animal CT and MRI" (Wisner & Zwingenberger, Wiley 2015) PDF
into knowledge-base sources.

The book is too long for one source (50,000 character cap) and mixes body text, figure
plates and reference lists, so it is cut along its own structure:

* **Text topics.** Each chapter (1.1 ... 6.5) is split at its outline subsections
  ("Neoplasia", "Inflammatory disorders" ...) and then at the topic headings inside them
  ("Cauda equina and lumbosacral disorders"). One topic = one source.
* **Figure cases.** Figure captions are short case descriptions ("10y FS Poodle with
  peracute tetraparesis ... Hydrated Disk Extrusion (Canine) MR"). Each is its own source
  with the figure's species, so the species filter works on them.
* **Left out.** Front matter, section title pages, references, index and licence pages.

Region tags come from the book's sections, not from keyword rules (manual cards), so a
source is never hidden by a wrong guess. The book text is copyrighted: this module reads
the user's own copy at import time; nothing from it is stored in the repository.

The parsing works on plain page text (``pypdf``) and is pure, so tests use small strings.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Iterable, Sequence

BOOK_CITATION = "Wisner ER, Zwingenberger AL. Atlas of Small Animal CT and MRI. Wiley-Blackwell, 2015."
SOURCE_PREFIX = "atlas-ctmri-"
TITLE_PREFIX = "CT/MRI Atlas"
MAX_SOURCE_CHARS = 48_000  # API cap is 50,000; leave room
MIN_TOPIC_CHARS = 250  # shorter topics are merged into the next one
MIN_SOURCE_CHARS = 150  # anything shorter after merging is debris

# ---------------------------------------------------------------- regions per chapter

# Section -> region tag. Only BRAIN / SKULL / SPINE* / THORAX reach region-filtered cases;
# HEAD_NECK / ABDOMEN / MSK are drawn only by "other / unknown" cases (no region filter).
_SECTION_REGIONS: dict[str, tuple[str, ...]] = {
    "1": ("HEAD_NECK",),
    "2": ("BRAIN",),
    "3": ("SPINE",),
    "4": ("THORAX",),
    "5": ("ABDOMEN",),
    "6": ("MSK",),
}
_CHAPTER_REGIONS: dict[str, tuple[str, ...]] = {"1.4": ("SKULL",)}

# Spine topics that name one level only get that level, so a neck topic does not reach
# thoracolumbar cases (SPINE is drawn by both).
_CERVICAL_TOPIC = re.compile(r"cervical|atlanto|wobbler|occipit|dens\b|axis\b", re.I)
_TL_TOPIC = re.compile(r"lumbosacral|cauda equina|thoracolumbar|lumbar|sacr", re.I)
_CERVICAL_LEVEL = re.compile(r"\bC[1-7](?:\s*[–-]\s*C?[1-7])?\b|\b(?:atlas|axis)\b")
_TL_LEVEL = re.compile(r"\b(?:T(?:1[0-3]|[3-9])|L[1-7])(?:\s*[–-]\s*[TL]?\d{1,2})?\b")


def chapter_regions(chapter_no: str, topic: str = "", text: str = "") -> tuple[str, ...]:
    """Region tags from the book section; spine topics / figure cases that name one level
    only (title words first, then written levels like "C3–4" or "T12–13") get that level."""
    if chapter_no in _CHAPTER_REGIONS:
        return _CHAPTER_REGIONS[chapter_no]
    regions = _SECTION_REGIONS.get(chapter_no.split(".", 1)[0], ())
    if regions != ("SPINE",):
        return regions
    for cervical, tl in (
        (bool(_CERVICAL_TOPIC.search(topic)), bool(_TL_TOPIC.search(topic))),
        (bool(_CERVICAL_LEVEL.search(text)), bool(_TL_LEVEL.search(text))),
    ):
        if cervical and not tl:
            return ("CERVICAL",)
        if tl and not cervical:
            return ("SPINE_TL",)
        if cervical and tl:
            break
    return regions


# ---------------------------------------------------------------- outline


@dataclass(frozen=True)
class OutlineEntry:
    depth: int
    title: str
    page: int  # 0-based


@dataclass
class Chapter:
    number: str  # "3.5"
    title: str  # "Intervertebral disk disease and other degenerative disorders"
    first_page: int  # 0-based, inclusive
    last_page: int  # 0-based, inclusive
    subsections: list[str] = field(default_factory=list)


_CHAPTER_TITLE = re.compile(r"^Chapter\s+(\d+\.\d+)\s+(.+)$")
_SECTION_TITLE = re.compile(r"^Section\s+\d+\s*:")


def chapters_from_outline(entries: Sequence[OutlineEntry], page_count: int) -> list[Chapter]:
    """Chapters with their page ranges; a chapter ends where the next chapter, section or
    back-matter entry (Index, EULA) starts."""
    chapters: list[Chapter] = []
    current: Chapter | None = None
    for e in entries:
        m = _CHAPTER_TITLE.match(e.title.strip())
        if m:
            if current:
                current.last_page = max(current.first_page, e.page - 1)
            current = Chapter(m.group(1), m.group(2).strip(), e.page, page_count - 1)
            chapters.append(current)
            continue
        if current is None:
            continue
        if e.depth <= 1 or _SECTION_TITLE.match(e.title):
            # Next section page or back matter: the chapter is over.
            current.last_page = max(current.first_page, e.page - 1)
            current = None
            continue
        current.subsections.append(e.title.strip())
    return chapters


# ---------------------------------------------------------------- page cleaning

_RUNNING_BOOK = "Atlas of Small Animal CT and MRI"
_EDITION_LINE = re.compile(r"^Atlas of Small Animal CT and MRI,\s*First Edition")
_COPYRIGHT_LINE = re.compile(r"^©\s*\d{4}")
_DIGITS = re.compile(r"^\d{1,4}$")
_CHAPTER_NO_LINE = re.compile(r"^\d\.\d{1,2}$")
_FIGURE_TITLE = re.compile(r"^Figure\s+(\d+\.\d+\.\d+)\s+(.+)$")
# "(a) T1, DP (b) T1+C, DP": panel labels of a figure plate.
_PANEL_LINE = re.compile(r"^(?:\s*\([a-z]\)[^()]{0,28})+\s*$")
_FRAGMENT_LINE = re.compile(r"^\s*(?:•\s*)?[a-z]{1,4}\s*$")
_BOOK_HEADER = re.compile(r"^\d{1,4}\s+Atlas of Small Animal CT and MRI$")
_TITLE_PAGE_NO = re.compile(r"^(.+?)\s+\d{1,4}$")
# Line ends after which the next line continues the same word / range without a space.
_GLUE_ENDS = ("\u2010", "\u2011", "–", "/")


def _norm(text: str) -> str:
    return " ".join(text.lower().split())


def clean_page_lines(text: str, chapter_title: str) -> list[str]:
    """Page text -> lines without running header, page number, chapter number or footer.
    Trailing spaces are kept: in this PDF a prose line ends with a space, a heading does not."""
    lines = [ln.replace("\xa0", " ") for ln in (text or "").split("\n")]
    numbers = {ln.strip() for ln in lines[:4] if _DIGITS.match(ln.strip())}
    chapter_key = _norm(chapter_title)
    out: list[str] = []
    for i, line in enumerate(lines):
        s = line.strip()
        if not s:
            continue
        # Running headers can sit anywhere on a figure plate page.
        if _BOOK_HEADER.match(s):
            continue
        title_no = _TITLE_PAGE_NO.match(s)
        if title_no and _norm(title_no.group(1)) == chapter_key:
            continue
        if i < 6:
            if _DIGITS.match(s) or _EDITION_LINE.match(s) or _COPYRIGHT_LINE.match(s) or _CHAPTER_NO_LINE.match(s):
                continue
            head = s.split(" ", 1)
            tail = s.rsplit(" ", 1)
            # "4 Atlas of Small Animal CT and MRI" / "Nasal Cavity and Paranasal Sinuses 5"
            if (len(head) == 2 and head[0] in numbers and head[1].startswith(_RUNNING_BOOK)) or (
                len(tail) == 2 and tail[1] in numbers
            ):
                continue
        out.append(line)
    # Odd pages end with the chapter title as a footer.
    while out and _norm(out[-1]) == chapter_key:
        out.pop()
    return out


def is_figure_page(lines: Iterable[str]) -> bool:
    return any(_FIGURE_TITLE.match(ln.strip()) for ln in lines)


# ---------------------------------------------------------------- prose -> paragraphs

_CITATION = re.compile(r"(?<=[.,;:)])\s?\d{1,3}(?:\s?[–,\-]\s?\d{1,3})*(?=\s+[A-Z(]|\s*$)")
_FIGURE_REF = re.compile(r"\s?\((?:see\s+)?(?:Figures?|Table)\s[^()]*\)", re.I)
_SPACES = re.compile(r"[ \t]+")


def _join_lines(lines: Sequence[str]) -> str:
    """Join wrapped lines, undoing hyphenation and the one-to-four-letter fragments that the
    PDF splits off words (" r" + "ostrally")."""
    out = ""
    pending_fragment = False
    for raw in lines:
        s = raw.strip()
        out = out.rstrip(" ") if out.rstrip(" ").endswith("\xad") else out
        if not s:
            continue
        if pending_fragment:
            out += s
            pending_fragment = False
        elif out.endswith("\xad") or (out.endswith("-") and s[:1].islower()):
            out = out[:-1].rstrip() + s
        elif out.endswith(_GLUE_ENDS):
            out += s
        elif out:
            out += " " + s
        else:
            out = s
        if _FRAGMENT_LINE.match(raw):
            pending_fragment = True
    return out


def tidy(text: str) -> str:
    """Inline clean-up: soft hyphens, typographic hyphens, citation numbers, figure refs."""
    text = text.replace("\xad", "").replace("‐", "-").replace("‑", "-").replace("\xa0", " ")
    text = _FIGURE_REF.sub("", text)
    text = _CITATION.sub("", text)
    text = re.sub(r"\(\s+", "(", text)
    text = re.sub(r"\s+([,.;:)])", r"\1", text)
    return _SPACES.sub(" ", text).strip()


def is_heading(line: str, next_line: str | None) -> bool:
    """A topic heading: short, capitalised, no trailing space and no closing punctuation."""
    if next_line is None or line != line.rstrip():
        return False
    s = line.strip()
    if not (3 <= len(s) <= 80) or not s[0].isupper() or len(s.split()) > 8:
        return False
    if s[-1] in ".,;:)-\xad\u2010\u2011–/" or _FIGURE_TITLE.match(s) or any(c.isdigit() for c in s):
        return False
    if not any(len(w) >= 3 and w.isalpha() for w in re.findall(r"[^\W\d_]+", s)):
        return False  # "C S", drop-cap debris
    return bool(next_line.strip())


@dataclass
class Topic:
    subsection: str
    heading: str  # "" = the subsection's own lead text
    paragraphs: list[str] = field(default_factory=list)

    @property
    def text(self) -> str:
        return "\n\n".join(self.paragraphs)


def split_topics(lines: Sequence[str], subsections: Sequence[str]) -> list[Topic]:
    """Prose lines of one chapter -> topics. Outline subsection titles open a subsection;
    other heading lines open a topic. Paragraph ends: a line with no trailing space that
    ends a sentence."""
    remaining = [_norm(s) for s in subsections if _norm(s) != "references"]
    topics: list[Topic] = [Topic(subsection="", heading="")]
    buf: list[str] = []

    def flush() -> None:
        if buf:
            para = tidy(_join_lines(buf))
            if para:
                topics[-1].paragraphs.append(para)
            buf.clear()

    for i, line in enumerate(lines):
        s = line.strip()
        if not s:
            continue
        key = _norm(s)
        if key == "references":
            break
        nxt = lines[i + 1] if i + 1 < len(lines) else None
        if key in remaining and line == line.rstrip():
            flush()
            # Subsections come in order; skip any the PDF text lost.
            del remaining[: remaining.index(key) + 1]
            topics.append(Topic(subsection=s, heading=""))
            continue
        if is_heading(line, nxt) and not buf:
            flush()
            topics.append(Topic(subsection=topics[-1].subsection, heading=s))
            continue
        if is_heading(line, nxt) and buf and buf[-1] == buf[-1].rstrip():
            # Previous line closed a paragraph (no trailing space): this is a heading.
            flush()
            topics.append(Topic(subsection=topics[-1].subsection, heading=s))
            continue
        buf.append(line)
        if line == line.rstrip() and s[-1] in ".?!:)" and not _FRAGMENT_LINE.match(line):
            flush()
    flush()
    return _merge_short([t for t in topics if t.paragraphs or t.heading])


def _merge_short(topics: list[Topic]) -> list[Topic]:
    """A heading with almost no text ("Inflammatory disorders" directly followed by
    "Foreign body rhinitis") is folded into the next topic of the same subsection."""
    out: list[Topic] = []
    carry: Topic | None = None
    for t in topics:
        if carry is not None and carry.subsection == t.subsection:
            heading = " - ".join(h for h in (carry.heading, t.heading) if h)
            t = Topic(t.subsection, heading, carry.paragraphs + t.paragraphs)
        elif carry is not None and carry.paragraphs:
            out.append(carry)
        carry = None
        if len(t.text) < MIN_TOPIC_CHARS:
            carry = t
            continue
        out.append(t)
    if carry is not None and carry.paragraphs:
        if out and out[-1].subsection == carry.subsection:
            out[-1].paragraphs.extend(carry.paragraphs)
        else:
            out.append(carry)
    return out


# ---------------------------------------------------------------- figure captions


@dataclass(frozen=True)
class FigureCase:
    number: str  # "3.5.12"
    title: str  # "Hydrated Disk Extrusion"
    species: str  # "canine" / "feline" / ""
    modality: str  # "MR", "CT", "CT & MR"
    text: str



_FIG_TAIL = re.compile(r"^(.*?)\s*(?:\((Canine|Feline|Canine and Feline|Feline and Canine)\))?\s*((?:CT|MR|MRI)(?:\s*&\s*(?:CT|MR|MRI))*)?\s*$")
_SIGNALMENT = re.compile(r"^\s*(?:\d+(?:\.\d+)?\s?(?:y|m|mo|w|wk|d)\b|Adult|Juvenile|Young|Mature|Neonatal)", re.I)


def _parse_figure_title(number: str, rest: str) -> tuple[str, str, str]:
    m = _FIG_TAIL.match(rest.strip())
    if not m:
        return rest.strip(), "", ""
    title, sp, mod = m.group(1).strip(), (m.group(2) or "").lower(), (m.group(3) or "").strip()
    species = sp if sp in {"canine", "feline"} else ""
    return title or rest.strip(), species, mod


def figure_cases(lines: Sequence[str]) -> list[FigureCase]:
    """Captions of one figure page. A caption is the signalment-led text plus its
    "Figure n.n.n Title (Species) Modality" line, which can sit above or below it."""
    titles: list[tuple[str, str]] = []
    bodies: list[list[str]] = []
    for line in lines:
        s = line.strip()
        if _norm(s) == "references":
            break
        if not s or _PANEL_LINE.match(s):
            continue
        m = _FIGURE_TITLE.match(s)
        if m:
            titles.append((m.group(1), m.group(2)))
            continue
        if _SIGNALMENT.match(s) or not bodies:
            bodies.append([])
        bodies[-1].append(line)
    if not titles:
        return []
    texts = [tidy(_join_lines(b)) for b in bodies if b]
    if len(texts) != len(titles):
        # Can't pair them safely: one caption per page with every title.
        texts = [" ".join(texts)] + [""] * (len(titles) - 1)
    out = []
    for (number, rest), text in zip(titles, texts):
        title, species, modality = _parse_figure_title(number, rest)
        out.append(FigureCase(number, title, species, modality, text))
    return out


# ---------------------------------------------------------------- sources


@dataclass(frozen=True)
class AtlasSource:
    source_id: str
    title: str
    section: str
    passage: str
    regions: tuple[str, ...]
    species: tuple[str, ...]
    chapter: str
    kind: str  # "text" | "figures"

    def as_row(self) -> dict:
        return {
            "source_id": self.source_id,
            "title": self.title,
            "section": self.section,
            "passage": self.passage,
            "keywords": [],
            "approved": False,
            "regions": list(self.regions),
            "species": list(self.species),
        }


def _split_long(paragraphs: Sequence[str], limit: int = MAX_SOURCE_CHARS) -> list[str]:
    parts: list[str] = []
    cur: list[str] = []
    size = 0
    for p in paragraphs:
        p = p[:limit]
        if cur and size + len(p) + 2 > limit:
            parts.append("\n\n".join(cur))
            cur, size = [], 0
        cur.append(p)
        size += len(p) + 2
    if cur:
        parts.append("\n\n".join(cur))
    return parts


def _short(text: str, limit: int) -> str:
    return text if len(text) <= limit else text[: limit - 1].rstrip() + "…"


def chapter_sources(chapter: Chapter, page_texts: Sequence[str]) -> list[AtlasSource]:
    """Sources for one chapter. ``page_texts`` are the chapter's pages in order."""
    prose: list[str] = []
    figures: list[FigureCase] = []
    for raw in page_texts:
        lines = clean_page_lines(raw, chapter.title)
        if is_figure_page(lines):
            figures.extend(figure_cases(lines))
            if any(_norm(ln) == "references" for ln in lines):
                break
            continue
        if any(_norm(ln) == "references" for ln in lines):
            prose.extend(lines[: [_norm(ln) for ln in lines].index("references")])
            break
        prose.extend(lines)

    chap = f"{chapter.number} {chapter.title}"
    out: list[AtlasSource] = []
    for n, topic in enumerate(split_topics(prose, chapter.subsections), start=1):
        name = topic.heading or topic.subsection or chapter.title
        section = " › ".join(x for x in (chap, topic.subsection) if x)
        regions = chapter_regions(chapter.number, f"{topic.subsection} {topic.heading}")
        if len(topic.text) < MIN_SOURCE_CHARS:
            continue  # stray heading or table debris
        parts = _split_long(topic.paragraphs)
        for k, passage in enumerate(parts, start=1):
            suffix = f" ({k}/{len(parts)})" if len(parts) > 1 else ""
            sid = f"{SOURCE_PREFIX}{chapter.number}-t{n:02d}" + (f"-{k}" if len(parts) > 1 else "")
            out.append(
                AtlasSource(
                    source_id=sid,
                    title=_short(f"{TITLE_PREFIX} {chapter.number} · {name}{suffix}", 200),
                    section=_short(section, 200),
                    passage=passage,
                    regions=regions,
                    species=(),
                    chapter=chapter.number,
                    kind="text",
                )
            )

    # One source per figure: a caption is one case (signalment, findings, outcome), so
    # its embedding stays sharp and its species / spinal level can be tagged.
    seen: set[str] = set()
    for fig in figures:
        if fig.number in seen or len(fig.text) < MIN_SOURCE_CHARS:
            continue
        seen.add(fig.number)
        label = ", ".join(x for x in ({"canine": "Canine", "feline": "Feline"}.get(fig.species, ""), fig.modality) if x)
        out.append(
            AtlasSource(
                source_id=f"{SOURCE_PREFIX}{chapter.number}-fig{fig.number.rsplit('.', 1)[-1]}",
                title=_short(f"{TITLE_PREFIX} · Figure {fig.number} {fig.title}" + (f" ({label})" if label else ""), 200),
                section=_short(f"{chap} › Figures", 200),
                passage=fig.text[:MAX_SOURCE_CHARS],
                regions=chapter_regions(chapter.number, fig.title, fig.text),
                species=(fig.species,) if fig.species else (),
                chapter=chapter.number,
                kind="figures",
            )
        )
    return out


# ---------------------------------------------------------------- PDF entry point


def read_outline(reader) -> list[OutlineEntry]:  # noqa: ANN001 — pypdf.PdfReader
    out: list[OutlineEntry] = []

    def walk(items, depth: int) -> None:  # noqa: ANN001
        for item in items:
            if isinstance(item, list):
                walk(item, depth + 1)
                continue
            try:
                page = reader.get_destination_page_number(item)
            except Exception:  # noqa: BLE001 — a broken bookmark is skipped
                continue
            out.append(OutlineEntry(depth, str(item.title), page))

    walk(reader.outline, 0)
    return out


def atlas_sources_from_pdf(path: str, *, chapters: Iterable[str] | None = None) -> list[AtlasSource]:
    """Read the PDF and build every source (or only the chapters / sections asked for:
    "3" = Section 3, "3.5" = one chapter)."""
    import logging

    from pypdf import PdfReader

    logging.getLogger("pypdf").setLevel(logging.ERROR)  # font warnings on every page
    reader = PdfReader(path)
    wanted = tuple(chapters or ())
    sources: list[AtlasSource] = []
    for chapter in chapters_from_outline(read_outline(reader), len(reader.pages)):
        if wanted and not any(chapter.number == w or chapter.number.startswith(f"{w}.") for w in wanted):
            continue
        texts = [reader.pages[i].extract_text() or "" for i in range(chapter.first_page, chapter.last_page + 1)]
        sources.extend(chapter_sources(chapter, texts))
    return sources
