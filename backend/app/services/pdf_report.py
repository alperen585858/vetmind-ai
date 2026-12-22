"""Server-side PDF generation for immutable approved reports."""

from __future__ import annotations

import hashlib
import logging
import re
import struct
from datetime import datetime, timedelta, timezone
from io import BytesIO
from pathlib import Path
from typing import Any, TypeVar

from reportlab.lib import colors
from reportlab.lib.enums import TA_CENTER, TA_LEFT, TA_RIGHT
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
from reportlab.lib.units import mm
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.pdfgen import canvas as rl_canvas
from reportlab.platypus import (
    Image,
    KeepTogether,
    Paragraph,
    SimpleDocTemplate,
    Spacer,
    Table,
    TableStyle,
)

from app.dicom.classifier import REGION_TR, SPECIES_TR
from app.imaging.display_png import dicom_bytes_to_png, evenly_sample, is_localizer_label
from app.imaging.report_figures import format_dicom_date
from app.llm.clinical_notes import strip_note_stamps
from app.llm.neuro_exam import neuro_exam_text
from app.models.evidence_store import normalize_ref
from app.schemas.case import CaseRecord
from app.schemas.enums import AnatomicalRegion, Species
from app.schemas.report import DraftReport, ReportVersionSnapshot
from app.services.care_alerts import urgent_note_for

_log = logging.getLogger(__name__)

_FONT_REGISTERED = False
_FONT_NAME = "Helvetica"
_MAX_REPORT_IMAGES = 4
_IMAGE_MAX_EDGE_PX = 512
_CITATION_ALIAS_RE = re.compile(r"\b([FS]\d+)\b")
# "[F1]", "[F1, S2]" markers: traceability for the on-screen report, noise in the printed letter.
_CITATION_MARK_RE = re.compile(r"\s*\[\s*[FSP]\d+(?:\s*[,;]\s*[FSP]\d+)*\s*\]")

_T = TypeVar("_T")


_FONT_PAIRS = (
    # (regular, bold) — the bold face is optional; <b> falls back to the regular one.
    ("/System/Library/Fonts/Supplemental/Arial Unicode.ttf", "/System/Library/Fonts/Supplemental/Arial Bold.ttf"),
    ("/Library/Fonts/Arial Unicode.ttf", "/Library/Fonts/Arial Bold.ttf"),
    ("C:/Windows/Fonts/arial.ttf", "C:/Windows/Fonts/arialbd.ttf"),
    ("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"),
    (
        "/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf",
        "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf",
    ),
    (
        str(Path(__file__).resolve().parent.parent / "assets" / "DejaVuSans.ttf"),
        str(Path(__file__).resolve().parent.parent / "assets" / "DejaVuSans-Bold.ttf"),
    ),
)


def _resolve_font() -> str:
    """Register a Unicode (Turkish-safe) font family so ``<b>`` renders a real bold face."""
    global _FONT_REGISTERED, _FONT_NAME
    if _FONT_REGISTERED:
        return _FONT_NAME
    for regular, bold in _FONT_PAIRS:
        if not Path(regular).is_file():
            continue
        try:
            pdfmetrics.registerFont(TTFont("VetMindSans", regular))
            bold_name = "VetMindSans"
            if Path(bold).is_file():
                try:
                    pdfmetrics.registerFont(TTFont("VetMindSans-Bold", bold))
                    bold_name = "VetMindSans-Bold"
                except Exception:
                    _log.warning("_resolve_font: bold face ignored", exc_info=True)
            pdfmetrics.registerFontFamily(
                "VetMindSans", normal="VetMindSans", bold=bold_name, italic="VetMindSans", boldItalic=bold_name
            )
            _FONT_NAME = "VetMindSans"
            _FONT_REGISTERED = True
            return _FONT_NAME
        except Exception:
            _log.warning("_resolve_font: ignored error", exc_info=True)
            continue
    _FONT_REGISTERED = True
    _FONT_NAME = "Helvetica"
    return _FONT_NAME


def _esc(text: str) -> str:
    return (
        (text or "")
        .replace("&", "&amp;")
        .replace("<", "&lt;")
        .replace(">", "&gt;")
    )


def _png_size(data: bytes) -> tuple[int, int] | None:
    if data[:8] != b"\x89PNG\r\n\x1a\n" or len(data) < 24:
        return None
    width, height = struct.unpack(">II", data[16:24])
    if width <= 0 or height <= 0:
        return None
    return int(width), int(height)


def _jpeg_size(data: bytes) -> tuple[int, int] | None:
    if data[:2] != b"\xff\xd8":
        return None
    i = 2
    while i + 9 < len(data):
        if data[i] != 0xFF:
            return None
        marker = data[i + 1]
        if marker in (0xD8, 0xD9):
            i += 2
            continue
        if i + 4 > len(data):
            return None
        seglen = struct.unpack(">H", data[i + 2 : i + 4])[0]
        if marker in (0xC0, 0xC1, 0xC2, 0xC3, 0xC5, 0xC6, 0xC7, 0xC9, 0xCA, 0xCB, 0xCD, 0xCE, 0xCF):
            if i + 9 >= len(data):
                return None
            height, width = struct.unpack(">HH", data[i + 5 : i + 9])
            return int(width), int(height)
        i += 2 + seglen
    return None


def _image_flowable(data: bytes, max_edge_mm: float = 78) -> Image | None:
    """Build a ReportLab Image with explicit display size."""
    size = _png_size(data) or _jpeg_size(data)
    if not size:
        return None
    width_px, height_px = size
    max_pt = max_edge_mm * mm
    scale = min(max_pt / float(width_px), max_pt / float(height_px))
    w, h = width_px * scale, height_px * scale
    img = Image(BytesIO(data), width=w, height=h)
    img.drawWidth = w
    img.drawHeight = h
    img._restrictSize(w, h)
    img.hAlign = "CENTER"
    return img


def _sample_items(items: list[_T], limit: int = _MAX_REPORT_IMAGES) -> list[_T]:
    return evenly_sample(items, limit)


def _is_raster_bytes(data: bytes) -> bool:
    return data[:8] == b"\x89PNG\r\n\x1a\n" or data[:2] == b"\xff\xd8"


# Match ApprovedReport / caseMapper display labels (not classifier lowercase maps).
_SPECIES_UI = {Species.CANINE: "Köpek", Species.FELINE: "Kedi", Species.OTHER: "Diğer"}
_REGION_UI = {
    AnatomicalRegion.BRAIN: "Beyin",
    AnatomicalRegion.CERVICAL: "Servikal",
    AnatomicalRegion.THORAX: "Toraks",
    AnatomicalRegion.THORACOLUMBAR: "Torakolomber",
    AnatomicalRegion.OTHER: "Diğer",
    AnatomicalRegion.UNKNOWN: "Bilinmiyor",
}

# Turkish-only headings, as in an expert (VRM) radiology report.
_SECTION_LABELS = (
    ("technique", "TEKNİK"),
    ("findings", "BULGULAR"),
    # Issue #108: present only when the case has a patient record (``content.comparison``).
    # The TRD guide compares with earlier studies as part of the findings, before the conclusion.
    ("comparison", "ÖNCEKİ TETKİKE GÖRE DEĞİŞİM"),
    ("impression", "SONUÇ / YORUM"),
    ("recommendations", "ÖNERİLER"),
)
_DISCLAIMER_TR = (
    "Bu rapor AI destekli taslak içerir; nihai klinik sorumluluk onaylayan uzmana aittir."
)
_PARTNER_TR = "VRM Görüntüleme ve Veteriner Sağlık Hizmetleri Tic. A.Ş. işbirliğiyle"
# Closing line of every expert report, after the impression.
CLOSING_TR = (
    "Değerlendirme mevcut teknik olanaklar ve tıbbi bilgiler doğrultusunda yapılmıştır. "
    "İncelemenin hastanın klinik, muayene, laboratuvar ve varsa patoloji bulguları ile "
    "değerlendirilmesi önerilir."
)
_REPORT_TYPE_NOTE_TR = (
    "Kesin rapor metni değiştirilmez; onay sonrası gereken düzeltme veya yeni klinik bilgi "
    "ek rapor (yeni sürüm) olarak verilir ve önceki sürümler saklanır."
)


# Report types, as the expert report lists them at the end (our wording).
REPORT_TYPES_TR: tuple[tuple[str, str], ...] = (
    ("Kesin Rapor", "İncelemenin onaylanmış nihai raporudur; metni sonradan değiştirilmez."),
    (
        "Ek Rapor",
        "Kesin rapor iletildikten sonra yeni klinik bilgi veya düzeltme gerektiğinde verilir; önceki "
        "sürüm saklanır.",
    ),
    (
        "Ön / Geçici Rapor",
        "Acil durumlarda kesin rapordan önce verilen bilgilendirmedir; kesin raporun yerine geçmez.",
    ),
    ("Konsültasyon", "Hekimin belirli bir klinik sorusunun yanıtlandığı değerlendirmedir."),
)


def field_of_view_line(content: Any) -> str:
    """"Görüntü alanının sınırları …" from the level map, when the radiologist set both limits."""
    for spec in getattr(content, "figure_specs", None) or []:
        if getattr(spec, "kind", "") != "level_map":
            continue
        cranial = (getattr(spec, "field_cranial", "") or "").strip()
        caudal = (getattr(spec, "field_caudal", "") or "").strip()
        if cranial and caudal:
            return f"Görüntü alanının sınırları kranialde {cranial}, kaudalde {caudal} düzeyidir."
    return ""


def urgent_note_lines(case: CaseRecord, version: int) -> list[str]:
    """What is recorded about an urgent result, for the end of the report (TRD 2018 standard, 1.2.6.6).

    Only recorded facts: when the specialist flagged it and whether reading it was confirmed. Neither a
    delivery nor a reader is claimed: a clinic owner or an administrator can confirm as well.
    """
    cf = urgent_note_for(case, version)
    if cf is None:
        return []
    origin = "" if cf.report_version == version else f" (rapor sürümü {cf.report_version})"
    read = (
        f"Bilginin okunduğu {_fmt_dt(cf.acknowledged_at)} tarihinde onaylandı."
        if cf.acknowledged_at
        else "Bilginin okunduğuna dair onay kayıtlı değil."
    )
    return [cf.note, f"Uzman bu sonucu {_fmt_dt(cf.flagged_at)} tarihinde acil olarak işaretledi{origin}. {read}"] + (
        [f"Bu işaret {_fmt_dt(cf.withdrawn_at)} tarihinde geri çekildi. Gerekçe: {cf.withdrawn_reason}"]
        if cf.withdrawn_at
        else []
    )


def report_type_label(version: int) -> str:
    """First approved version is the final report; every later one is an addendum."""
    return "Kesin Rapor" if int(version) <= 1 else f"Ek Rapor (sürüm {int(version)})"


def _numbered_canvas(header: str, footer: str, font: str, *, watermark: str = "") -> type:
    """Canvas that draws a running header (from page 2) and "Sayfa X / Y" on every page."""

    class _NumberedCanvas(rl_canvas.Canvas):
        def __init__(self, *args: Any, **kwargs: Any) -> None:
            super().__init__(*args, **kwargs)
            self._pages: list[dict] = []

        def showPage(self) -> None:  # noqa: N802 — reportlab API
            self._pages.append(dict(self.__dict__))
            self._startPage()

        def save(self) -> None:
            total = len(self._pages)
            for state in self._pages:
                self.__dict__.update(state)
                self._decorate(total)
                super().showPage()
            super().save()

        def _decorate(self, total: int) -> None:
            width, _height = self._pagesize
            grey = colors.HexColor("#94a3b8")
            self.saveState()
            self.setFont(font, 7.5)
            self.setFillColor(grey)
            self.setStrokeColor(colors.HexColor("#e2e8f0"))
            if self._pageNumber > 1 and header:
                self.drawString(16 * mm, A4[1] - 9 * mm, header)
                self.line(16 * mm, A4[1] - 10.5 * mm, width - 16 * mm, A4[1] - 10.5 * mm)
            self.line(16 * mm, 10.5 * mm, width - 16 * mm, 10.5 * mm)
            if footer:
                self.drawString(16 * mm, 7 * mm, footer)
            self.drawRightString(width - 16 * mm, 7 * mm, f"Sayfa {self._pageNumber} / {total}")
            if watermark:
                self.setFont(font, 54)
                self.setFillColor(colors.HexColor("#0f766e"), alpha=0.08)
                self.translate(width / 2, A4[1] / 2)
                self.rotate(35)
                self.drawCentredString(0, 0, watermark)
            self.restoreState()

    return _NumberedCanvas


def _species_label(case: CaseRecord) -> str:
    raw = case.species
    try:
        sp = raw if isinstance(raw, Species) else Species(str(raw).strip().lower())
        return _SPECIES_UI.get(sp, SPECIES_TR.get(sp, str(getattr(raw, "value", raw))))
    except Exception:
        _log.warning("_species_label: ignored error", exc_info=True)
        return str(getattr(raw, "value", raw))


def _region_label(case: CaseRecord) -> str:
    raw = case.anatomical_region
    try:
        reg = raw if isinstance(raw, AnatomicalRegion) else AnatomicalRegion(str(raw).strip().lower())
        return _REGION_UI.get(reg, REGION_TR.get(reg, str(getattr(raw, "value", raw))))
    except Exception:
        _log.warning("_region_label: ignored error", exc_info=True)
        return str(getattr(raw, "value", raw))


def _patient_line(case: CaseRecord) -> str:
    breed = (case.breed or "").strip()
    if breed:
        return f"{case.patient_name} · {breed}"
    return case.patient_name or "—"


_STUDY_REGION_TR = {
    AnatomicalRegion.BRAIN: "BEYİN",
    AnatomicalRegion.CERVICAL: "SERVİKAL",
    AnatomicalRegion.THORAX: "TORAKS",
    AnatomicalRegion.THORACOLUMBAR: "TORAKAL VE LUMBAL",
}
_MODALITY_TR = {"MR": "MR", "CT": "BT", "XR": "RÖNTGEN"}
_CONTRAST_RE = re.compile(r"(^|[\s_(])(\+\s?C|C\+)(?=$|[\s_)])|\bpost\b|gad|kontrast|contrast", re.IGNORECASE)
_SUBHEAD_RE = re.compile(r"^([^:\d,.][^:,.]{1,38}):\s+(\S.*)$")
_BULLET_RE = re.compile(r"^\s*(?:[-•*]|\d+[.)])\s+(.*)$")


def _tr_upper(text: str) -> str:
    return (text or "").replace("i", "İ").replace("ı", "I").upper()


def _is_contrast_study(case: CaseRecord) -> bool:
    study = case.dicom_study
    if study is None:
        return False
    return any(_CONTRAST_RE.search(s.series_description or "") for s in study.series or [])


def _study_name(case: CaseRecord) -> str:
    """``"KONTRASTLI TORAKAL VE LUMBAL MR"`` — how the expert report names the study."""
    raw_region = case.anatomical_region
    try:
        reg = raw_region if isinstance(raw_region, AnatomicalRegion) else AnatomicalRegion(str(raw_region).upper())
    except ValueError:
        reg = AnatomicalRegion.UNKNOWN
    region = _STUDY_REGION_TR.get(reg, "")
    modality = str(getattr(case.modality, "value", case.modality) or "").upper()
    parts = ["KONTRASTLI" if _is_contrast_study(case) else "", region, _MODALITY_TR.get(modality, modality)]
    return " ".join(p for p in parts if p)


# Turkey keeps UTC+3 all year. Records are stored in UTC; the document shows clinic time.
_REPORT_TZ = timezone(timedelta(hours=3))


def _local(value: datetime) -> datetime:
    aware = value if value.tzinfo is not None else value.replace(tzinfo=timezone.utc)
    return aware.astimezone(_REPORT_TZ)


def _study_date(case: CaseRecord) -> str:
    raw = case.dicom_study.study_date if case.dicom_study is not None else None
    date = format_dicom_date(raw)
    if date:
        return date
    created = getattr(case, "created_at", None)
    return _local(created).strftime("%d.%m.%Y") if created else ""


def _fmt_number(value: float) -> str:
    return f"{value:g}".replace(".", ",")


def _patient_descriptor(case: CaseRecord) -> str:
    """``"KÖPEK MIA 5 YAŞ DİŞİ KISIRLAŞTIRILMAMIŞ CHİHUAHUA IRKI 2,5 KG"`` from what the case records."""
    st = case.clinical_history_structured
    bits = [_species_label(case), case.patient_name or ""]
    if case.patient_age_years:
        bits.append(f"{_fmt_number(round(case.patient_age_years, 1))} yaş")
    if st is not None and (st.sex or "").strip():
        bits.append((st.sex or "").strip())
    if st is not None and st.neutered is not None:
        bits.append("kısırlaştırılmış" if st.neutered else "kısırlaştırılmamış")
    if (case.breed or "").strip():
        bits.append(f"{(case.breed or '').strip()} ırkı")
    if st is not None and st.weight_kg:
        bits.append(f"{_fmt_number(st.weight_kg)} kg")
    return _tr_upper(" ".join(b for b in bits if b))


def _anamnesis_text(case: CaseRecord) -> str:
    """Referring vet's history on one line (free text, then complaint / onset / course)."""
    parts: list[str] = []
    history = strip_note_stamps(case.clinical_history)
    if history:
        parts.append(" ".join(history.split()))
    st = case.clinical_history_structured
    if st is not None:
        for attr in ("complaint", "onset", "course"):
            value = (getattr(st, attr) or "").strip()
            if value and value not in (history or ""):
                parts.append(value)
    text = " ".join(p if p.endswith((".", "!", "?")) else f"{p}." for p in parts)
    return text


def _lower_first(text: str) -> str:
    """Lower-case the first letter for mid-sentence use; keep acronyms ("MR", "IVDD") as written."""
    head = text.split(" ", 1)[0]
    if len(head) > 1 and head[1:2].isupper():
        return text
    first = {"I": "ı", "İ": "i"}.get(text[:1], text[:1].lower())
    return first + text[1:]


def intro_paragraphs(case: CaseRecord) -> list[str]:
    """Letter-style opening of an expert report, built only from recorded case data.

    Missing items are said to be missing (never guessed), like the expert report does for the
    neurological exam.
    """
    date = _study_date(case)
    study = _study_name(case) or "GÖRÜNTÜLEME"
    anamnesis = _anamnesis_text(case)
    lead = f"Merkezimize {date} tarihinde gelen" if date else "Merkezimize gelen"
    # A one-phrase history reads inline ("…, arka bacaklarda güçsüzlük anamnezli KÖPEK …"); a
    # multi-sentence one would break that sentence, so it follows it on its own.
    body = anamnesis.rstrip(".")
    inline = bool(body) and not re.search(r"[.!?]\s", body)
    if inline:
        lead += f", {_lower_first(body)} anamnezli"
    first = f"{lead} {_patient_descriptor(case)} HASTANIZA {study} ÇEKİMİ YAPILMIŞTIR."
    if anamnesis and not inline:
        first += f" Bildirilen anamnez: {anamnesis}"
    st = case.clinical_history_structured
    neuro = neuro_exam_text(st.neuro_exam) if st is not None else ""
    second = (
        f"{neuro.rstrip('.')}."
        if neuro
        else "Nörolojik muayene, derin ağrı algısı ve lokalizasyon bilgisi elimizde bulunmamaktadır."
    )
    return [first, f"{second} Verilen anamnez bilgisi doğrultusunda yapılan radyolojik inceleme raporu aşağıdadır."]


def strip_citation_marks(text: str) -> str:
    """Finished report text without "[F1]" / "[S2]" / "[P1]"; the stored version keeps them."""
    return _CITATION_MARK_RE.sub("", text)


def _section_flowables(text: str, body: ParagraphStyle, bullet: ParagraphStyle) -> list:
    """Report text → paragraphs: ``Başlık:`` lines bold, ``- madde`` lines as bullets."""
    out: list = []
    for raw in (text or "").splitlines():
        line = strip_citation_marks(raw).strip()
        if not line:
            continue
        m = _BULLET_RE.match(line)
        if m:
            out.append(Paragraph(_esc(m.group(1)), bullet, bulletText="•"))
            continue
        if line.endswith(":") and len(line) <= 80:
            out.append(Paragraph(f"<b>{_esc(line)}</b>", body))
            continue
        m = _SUBHEAD_RE.match(line)
        if m and len(m.group(1).split()) <= 5:
            out.append(Paragraph(f"<b>{_esc(m.group(1))}:</b> {_esc(m.group(2))}", body))
            continue
        out.append(Paragraph(_esc(line), body))
    return out


def _is_demo_approver(reviewed_by: str | None, *, clinically_validated: bool) -> bool:
    if clinically_validated:
        return False
    name = (reviewed_by or "").strip().lower()
    if not name:
        return True
    return any(tok in name for tok in ("demo", "seed", "test", "mock", "local"))


def _approver_display(reviewed_by: str | None, *, clinically_validated: bool) -> str:
    name = (reviewed_by or "").strip() or "—"
    if _is_demo_approver(reviewed_by, clinically_validated=clinically_validated):
        return f"{name} (demo / klinik onay değil)"
    return name


def _citation_legend_lines(content: DraftReport | Any) -> list[str]:
    """Human-readable legend for F#/S# markers printed in the PDF body."""
    citation_map = getattr(content, "citation_map", None) or {}
    if not citation_map:
        return []
    sections = [
        getattr(getattr(content, "technique", None), "text", "") or "",
        getattr(getattr(content, "findings", None), "text", "") or "",
        getattr(getattr(content, "impression", None), "text", "") or "",
        getattr(getattr(content, "recommendations", None), "text", "") or "",
    ]
    used = list(dict.fromkeys(_CITATION_ALIAS_RE.findall("\n".join(sections))))
    if not used:
        used = sorted(citation_map.keys(), key=lambda a: (a[0], int(a[1:] or 0)))
    rag = {p.source_id: p for p in (getattr(content, "rag_citations", None) or [])}
    lines: list[str] = []
    for alias in used:
        ref = citation_map.get(alias)
        if not ref:
            continue
        if alias.startswith("F"):
            lines.append(f"{alias} → görüntüleme bulgusu ({ref})")
        else:
            src = rag.get(ref)
            if src is not None:
                lines.append(f"{alias} → {src.title} — {src.section}")
            else:
                lines.append(f"{alias} → kaynak ({ref})")
    return lines


def collect_report_image_pngs(
    case: CaseRecord,
    quarantine: Any | None,
    *,
    max_images: int = _MAX_REPORT_IMAGES,
) -> list[tuple[str, bytes]]:
    """Load representative study / upload images for the clinical PDF."""
    if quarantine is None:
        return []

    non_loc: list[tuple[str, str]] = []
    loc: list[tuple[str, str]] = []
    if case.dicom_study is not None:
        for series_i, series in enumerate(case.dicom_study.series or []):
            series_label = series.series_description or f"Seri {series.series_number or series_i + 1}"
            is_loc = is_localizer_label(series_label)
            for inst in series.instances or []:
                rel = inst.quarantine_relative_path
                if not rel:
                    continue
                if inst.has_pixel_data is False:
                    continue
                label = series_label
                if inst.instance_number is not None:
                    label = f"{series_label} · #{inst.instance_number}"
                bucket = loc if is_loc else non_loc
                bucket.append((label, rel))

    # If the study tree was truncated (e.g. historical colliding-SOP drop), also
    # sample from the linked quarantine ingest so the PDF still shows volume context.
    seen_rels = {rel for _label, rel in non_loc + loc}
    ingest_id = getattr(case, "dicom_ingest_id", None)
    if ingest_id and hasattr(quarantine, "list_files"):
        try:
            refs = quarantine.list_files(str(ingest_id))
        except Exception:
            # The PDF still goes out (images are illustrative), but a damaged manifest is
            # an operator problem, not a quiet "no extra images" (#357).
            _log.error("collect_report_image_pngs: files of ingest %s could not be listed", ingest_id, exc_info=True)
            refs = []
        for ref in refs:
            rel = getattr(ref, "relative_path", None) or ""
            if not rel or rel in seen_rels:
                continue
            name = getattr(ref, "original_filename", None) or Path(rel).name
            lower = name.lower()
            if lower.endswith((".json", ".txt", ".xml")):
                continue
            is_loc = is_localizer_label(None, name)
            bucket = loc if is_loc else non_loc
            bucket.append((name, rel))
            seen_rels.add(rel)

    primary = non_loc or loc
    out: list[tuple[str, bytes]] = []
    for label, rel in _sample_items(primary, max_images):
        try:
            _name, data = quarantine.read_file(rel)
        except Exception:
            _log.warning("collect_report_image_pngs: ignored error", exc_info=True)
            continue
        result = dicom_bytes_to_png(data, max_edge=_IMAGE_MAX_EDGE_PX, as_rgb=False)
        if result:
            out.append((label, result.png_bytes))

    if out:
        return out

    # Fallback: JPG/PNG uploads attached to the case (multimodal path).
    docs = (case.document_context.documents if case.document_context else None) or []
    raster_docs = [
        d
        for d in docs
        if d.quarantine_relative_path
        and str(getattr(d.content_kind, "value", d.content_kind)).lower() in {"jpeg", "jpg", "png"}
    ]
    for doc in _sample_items(raster_docs, max_images):
        try:
            _name, data = quarantine.read_file(doc.quarantine_relative_path)
        except Exception:
            _log.warning("collect_report_image_pngs: ignored error", exc_info=True)
            continue
        if not _is_raster_bytes(data):
            continue
        out.append((doc.filename or "Görüntü", data))
    return out


def _fmt_dt(value: Any) -> str:
    if value is None:
        return "—"
    try:
        return _local(value).strftime("%d.%m.%Y %H:%M")
    except Exception:
        _log.warning("_fmt_dt: ignored error", exc_info=True)
        return str(value)


def _delivery_label(case: CaseRecord) -> str:
    if case.report_viewed_at:
        return f"Görüldü · {_fmt_dt(case.report_viewed_at)}"
    if case.report_delivered_at:
        return f"İletildi · {_fmt_dt(case.report_delivered_at)}"
    if case.report_available_at:
        return "Hazır"
    return "—"


def build_approved_report_pdf(
    case: CaseRecord,
    report: DraftReport | ReportVersionSnapshot,
    *,
    quarantine: Any | None = None,
    evidence_root: Path | None = None,
    preview: bool = False,
    approver_name: str | None = None,
) -> bytes:
    """Build a PDF that mirrors the ApprovedReport page (same sections + rapor görselleri).

    ``approver_name``: the name of the account in ``reviewed_by``; without one the account is printed.

    ``preview``: an unapproved draft shown while editing — watermarked, no approval data.
    """
    # quarantine retained for API compatibility; study mosaic is intentionally omitted
    # so downloaded PDF matches the on-screen approved report.
    _ = quarantine
    font = _resolve_font()
    buf = BytesIO()
    doc = SimpleDocTemplate(
        buf,
        pagesize=A4,
        leftMargin=16 * mm,
        rightMargin=16 * mm,
        topMargin=14 * mm,
        bottomMargin=16 * mm,
        title=f"Radyoloji Raporu — {case.patient_name}",
    )
    styles = getSampleStyleSheet()
    title = ParagraphStyle(
        "T",
        parent=styles["Heading1"],
        fontName=font,
        fontSize=15,
        alignment=TA_CENTER,
        textColor=colors.HexColor("#0f172a"),
        spaceAfter=2,
    )
    sub = ParagraphStyle(
        "Sub",
        parent=styles["Normal"],
        fontName=font,
        fontSize=9,
        alignment=TA_CENTER,
        textColor=colors.HexColor("#64748b"),
        spaceAfter=2,
    )
    h2 = ParagraphStyle(
        "H2",
        parent=styles["Heading2"],
        fontName=font,
        fontSize=10,
        textColor=colors.HexColor("#0f766e"),
        spaceBefore=8,
        spaceAfter=3,
    )
    body = ParagraphStyle(
        "B", parent=styles["Normal"], fontName=font, fontSize=10, leading=14, alignment=TA_LEFT
    )
    caption = ParagraphStyle(
        "Cap",
        parent=styles["Normal"],
        fontName=font,
        fontSize=8,
        alignment=TA_CENTER,
        textColor=colors.HexColor("#64748b"),
    )
    meta_label = ParagraphStyle(
        "MetaLabel",
        parent=styles["Normal"],
        fontName=font,
        fontSize=9,
        textColor=colors.HexColor("#64748b"),
        leading=12,
    )
    meta_value = ParagraphStyle(
        "MetaValue",
        parent=styles["Normal"],
        fontName=font,
        fontSize=9,
        textColor=colors.HexColor("#0f172a"),
        leading=12,
    )
    section_head = ParagraphStyle(
        "SecHead",
        parent=styles["Normal"],
        fontName=font,
        fontSize=10.5,
        leading=14,
        textColor=colors.HexColor("#0f766e"),
        spaceBefore=8,
        spaceAfter=3,
    )
    para = ParagraphStyle("BP", parent=body, spaceAfter=3)
    bullet = ParagraphStyle("BL", parent=para, leftIndent=12, bulletIndent=2)
    salutation = ParagraphStyle("Sal", parent=para, spaceBefore=4)

    approved_at: datetime | None
    if isinstance(report, ReportVersionSnapshot):
        content = report.content
        reviewed_by = report.reviewed_by or content.reviewed_by
        approved_at = report.updated_at or report.created_at
        version = int(report.version)
    else:
        content = report
        reviewed_by = report.reviewed_by
        approved_at = report.updated_at
        version = int(report.version)

    report_no = case.case_id.replace("case-", "VMR-").upper()
    case_no = case.case_id.replace("case-", "VM-").upper()
    # Match screen: plain reviewer name (no demo suffix) in the printable document.
    account = (reviewed_by or "").strip()
    approver = ((approver_name or "").strip() if account else "") or account or "—"
    clinic = case.referring_clinic or case.clinic_id or "—"
    breed = (case.breed or "").strip() or "—"
    species_breed = f"{_species_label(case)} · {breed}"
    review_status = f"Onaylandı · {approver}" if reviewed_by else "Onaylandı"
    if preview:
        review_status, approver, approved_at = "Taslak · onaylanmadı", "—", None

    story: list = [
        Paragraph("Veteriner Radyoloji Değerlendirme Raporu", title),
        Paragraph(_esc(f"Rapor No: {report_no}"), sub),
        Paragraph(_esc(f"Vaka No: {case_no} · {report_type_label(version)}"), sub),
        Spacer(1, 6),
    ]

    info_rows = [
        ["Ad", case.patient_name or "—"],
        ["Tür / Irk", species_breed],
        ["Klinik", clinic],
        ["Modalite", str(getattr(case.modality, "value", case.modality) or "—")],
        ["Bölge", _region_label(case)],
        ["Başvuru", _fmt_dt(case.created_at)],
        ["İnceleme", review_status],
        ["Radyolog", approver],
        ["Onay tarihi", _fmt_dt(approved_at)],
        ["Teslimat", _delivery_label(case)],
    ]
    info = [
        [Paragraph(_esc(label), meta_label), Paragraph(_esc(value), meta_value)]
        for label, value in info_rows
        if label == "Ad" or value.strip() not in ("", "—")  # no rows of bare dashes
    ]
    table = Table(info, colWidths=[38 * mm, 132 * mm])
    table.setStyle(
        TableStyle(
            [
                ("VALIGN", (0, 0), (-1, -1), "TOP"),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 3),
                ("TOPPADDING", (0, 0), (-1, -1), 2),
                ("LINEBELOW", (0, 0), (-1, -2), 0.3, colors.HexColor("#e2e8f0")),
            ]
        )
    )
    story.append(table)
    story.append(Spacer(1, 6))

    # Letter-style opening, like the expert report.
    story.append(Paragraph("KLİNİK BİLGİ", section_head))
    for text in intro_paragraphs(case):
        story.append(Paragraph(_esc(text), para))
    story.append(Paragraph("<b>SAYIN MESLEKTAŞIM,</b>", salutation))
    story.append(Paragraph(f"<b>{_esc(_study_name(case) or 'GÖRÜNTÜLEME')} İNCELEMESİNDE:</b>", para))

    figures = list(getattr(content, "evidence_figures", None) or [])
    # Radiologist-composed level map / panel go right after the findings, like the expert report;
    # AI evidence crops stay in "Rapor görselleri" at the end.
    composed = [f for f in figures if f.evidence_id.startswith("fig-")]
    evidence = [f for f in figures if not f.evidence_id.startswith("fig-")]
    root = evidence_root

    def figure_block(fig: Any, fig_no: int | None) -> list:
        bits: list = []
        png: bytes | None = None
        if root is not None and fig.overlay_ref:
            try:
                path = (Path(root) / normalize_ref(fig.overlay_ref)).resolve()
                path.relative_to(Path(root).resolve())
                if path.is_file():
                    png = path.read_bytes()
            except (ValueError, OSError):
                png = None
        if png and fig.overlay_content_sha256 and hashlib.sha256(png).hexdigest() != fig.overlay_content_sha256:
            png = None
            bits.append(Paragraph(_esc("Kanıt görseli bütünlük kontrolünden geçmedi; gösterilmiyor."), caption))
        if png:
            img = _image_flowable(png, max_edge_mm=170) if fig_no is not None else _image_flowable(png)
            if img is not None:
                bits.append(img)
        label = f"Şekil {fig_no}. " if fig_no is not None else ""
        bits.append(Paragraph(_esc(label + (fig.caption or fig.evidence_id)), caption))
        if fig.disclaimer:
            bits.append(Paragraph(_esc(fig.disclaimer), caption))
        bits.append(Spacer(1, 4))
        return [KeepTogether(bits)]

    figures_placed = False
    rendered_any = False
    for attr, label in _SECTION_LABELS:
        section = getattr(content, attr, None)
        text = (getattr(section, "text", None) or "").strip()
        if not text:
            continue
        rendered_any = True
        parts = _section_flowables(text, para, bullet)
        heading = Paragraph(_esc(label), section_head)
        # Keep the heading with its first paragraph so it never ends a page alone.
        story.append(KeepTogether([heading, *parts[:1]]))
        story.extend(parts[1:])
        if attr == "findings" and composed:
            for no, fig in enumerate(composed, 1):
                story.extend(figure_block(fig, no))
            figures_placed = True
    if not rendered_any:
        story.append(Paragraph(_esc("Rapor gövdesi boş."), body))
    else:
        story.append(Paragraph(_esc(CLOSING_TR), ParagraphStyle("Close", parent=para, spaceBefore=6)))
        fov = field_of_view_line(content)
        if fov:
            story.append(Paragraph(_esc(fov), para))
    if composed and not figures_placed:  # no findings text: still show them, before the rest
        for no, fig in enumerate(composed, 1):
            story.extend(figure_block(fig, no))

    # No accepted figures: no heading either, an empty block means nothing to the reader.
    if evidence:
        story.append(Paragraph("Rapor görselleri", h2))
    for fig in evidence:
        story.extend(figure_block(fig, None))

    story.append(Spacer(1, 8))
    sign = Table(
        [
            [
                Paragraph(f"<b>Onaylayan uzman</b><br/>{_esc(approver)}", body),
                Paragraph(
                    f"<b>Onay tarihi</b><br/>{_esc(_fmt_dt(approved_at))}",
                    ParagraphStyle("Right", parent=body, alignment=TA_RIGHT),
                ),
            ]
        ],
        colWidths=[90 * mm, 80 * mm],
    )
    sign.setStyle(
        TableStyle(
            [
                ("VALIGN", (0, 0), (-1, -1), "TOP"),
                ("LINEABOVE", (0, 0), (-1, 0), 1, colors.HexColor("#0f766e")),
                ("TOPPADDING", (0, 0), (-1, -1), 8),
            ]
        )
    )
    story.append(sign)
    urgent = [] if preview else urgent_note_lines(case, version)
    if urgent:
        story.append(Spacer(1, 6))
        story.append(Paragraph("<b>Acil bildirim</b><br/>" + "<br/>".join(_esc(ln) for ln in urgent), body))

    footer = ParagraphStyle(
        "Footer",
        parent=styles["Normal"],
        fontName=font,
        fontSize=7.5,
        alignment=TA_LEFT,
        textColor=colors.HexColor("#64748b"),
        spaceBefore=2,
    )
    story.append(Spacer(1, 6))
    story.append(Paragraph(_esc(_DISCLAIMER_TR), footer))
    story.append(Paragraph(_esc(f"Bu belge: {report_type_label(version)}. {_REPORT_TYPE_NOTE_TR}"), footer))
    story.append(Spacer(1, 4))
    for name, text in REPORT_TYPES_TR:
        story.append(Paragraph(f"<b>{_esc(name)}:</b> {_esc(text)}", footer))

    header = " · ".join(
        bit for bit in (case.patient_name or "", _study_name(case) or "", f"Rapor No: {report_no}") if bit
    )
    doc.build(
        story,
        canvasmaker=_numbered_canvas(header, _PARTNER_TR, font, watermark="TASLAK ÖNİZLEME" if preview else ""),
    )
    return buf.getvalue()


_OWNER_TITLE = {"tr": "Hayvan Sahibi İçin Bilgilendirme", "en": "Information for the Pet Owner"}
_OWNER_LABELS = {
    "tr": ("Hasta", "Tetkik", "Tarih", "Onaylayan veteriner"),
    "en": ("Patient", "Study", "Date", "Approved by"),
}


def build_owner_summary_pdf(case: CaseRecord, summary: Any, disclaimer: str) -> bytes:
    """Issue #113: plain-language owner note. Large type, short sections, the disclaimer last.

    The note text names nobody ("your pet"); only this header shows the animal's name,
    since the owner is the reader.
    """
    lang = "en" if getattr(summary, "language", "tr") == "en" else "tr"
    font = _resolve_font()
    buf = BytesIO()
    doc = SimpleDocTemplate(
        buf,
        pagesize=A4,
        leftMargin=20 * mm,
        rightMargin=20 * mm,
        topMargin=18 * mm,
        bottomMargin=18 * mm,
        title=f"{_OWNER_TITLE[lang]} — {case.patient_name}",
    )
    styles = getSampleStyleSheet()
    title = ParagraphStyle("OT", parent=styles["Heading1"], fontName=font, fontSize=18, leading=22,
                           textColor=colors.HexColor("#0f172a"), spaceAfter=4)
    meta = ParagraphStyle("OM", parent=styles["Normal"], fontName=font, fontSize=10.5, leading=14,
                          textColor=colors.HexColor("#475569"))
    head = ParagraphStyle("OH", parent=styles["Heading2"], fontName=font, fontSize=13.5, leading=17,
                          textColor=colors.HexColor("#0f766e"), spaceBefore=10, spaceAfter=3)
    body = ParagraphStyle("OB", parent=styles["Normal"], fontName=font, fontSize=12, leading=17,
                          textColor=colors.HexColor("#0f172a"))
    note = ParagraphStyle("ON", parent=styles["Normal"], fontName=font, fontSize=9.5, leading=13,
                          textColor=colors.HexColor("#64748b"), spaceBefore=14)

    l_patient, l_study, l_date, l_by = _OWNER_LABELS[lang]
    approved_at = getattr(summary, "approved_at", None)
    story: list[Any] = [
        Paragraph(_esc(_OWNER_TITLE[lang]), title),
        Paragraph(_esc(f"{l_patient}: {_patient_line(case)}"), meta),
        Paragraph(_esc(f"{l_study}: {_region_label(case)} · {case.modality.value}"), meta),
        Paragraph(_esc(f"{l_date}: {_fmt_dt(approved_at)}"), meta),
    ]
    if getattr(summary, "approved_by", None):
        story.append(Paragraph(_esc(f"{l_by}: {summary.approved_by}"), meta))
    story.append(Spacer(1, 6))

    # The note is "Heading\nparagraph" blocks separated by blank lines.
    for block in [b.strip() for b in str(summary.text).split("\n\n") if b.strip()]:
        lines = block.split("\n")
        # A short first line followed by text is a section heading ("Ne görüldü?").
        if len(lines) > 1 and len(lines[0].strip()) <= 60:
            story.append(Paragraph(_esc(lines[0].strip()), head))
            story.append(Paragraph(_esc(" ".join(line.strip() for line in lines[1:])), body))
        else:
            story.append(Paragraph(_esc(" ".join(line.strip() for line in lines)), body))
    story.append(Paragraph(_esc(disclaimer), note))
    doc.build(story)
    return buf.getvalue()
