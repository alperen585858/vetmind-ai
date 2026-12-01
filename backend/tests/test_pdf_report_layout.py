"""Expert (VRM) style text layout of the approved-report PDF."""

from __future__ import annotations

from reportlab.lib.styles import getSampleStyleSheet

from app.schemas.case import CaseRecord, StructuredClinicalHistory
from app.schemas.dicom import DicomSeriesMeta, DicomStudyMeta
from app.schemas.enums import AnatomicalRegion, Modality, Species
from app.services.pdf_report import (
    _section_flowables,
    _study_name,
    _tr_upper,
    intro_paragraphs,
)


def _case(**kw) -> CaseRecord:
    base = dict(
        case_id="case-lay-1",
        patient_name="Mia",
        species=Species.CANINE,
        modality=Modality.MR,
        anatomical_region=AnatomicalRegion.THORACOLUMBAR,
        breed="Chihuahua",
    )
    base.update(kw)
    return CaseRecord(**base)


def _study(*descs: str) -> DicomStudyMeta:
    return DicomStudyMeta(
        study_instance_uid="1.2.3",
        study_date="20261128",
        series=[DicomSeriesMeta(series_instance_uid=f"1.2.3.{i}", series_description=d) for i, d in enumerate(descs)],
    )


def test_tr_upper_handles_dotted_i() -> None:
    assert _tr_upper("Mia kısırlaştırılmış") == "MİA KISIRLAŞTIRILMIŞ"


def test_study_name_detects_contrast_from_series() -> None:
    assert _study_name(_case(dicom_study=_study("Torakal t2_tse_sag", "+C Torakal t1_tse_tra"))) == (
        "KONTRASTLI TORAKAL VE LUMBAL MR"
    )
    assert _study_name(_case(dicom_study=_study("Torakal t2_tse_sag"))) == "TORAKAL VE LUMBAL MR"
    assert _study_name(_case(anatomical_region=AnatomicalRegion.BRAIN)) == "BEYİN MR"


def test_intro_uses_recorded_data_and_says_what_is_missing() -> None:
    case = _case(
        dicom_study=_study("+C Torakal t1_tse_sag"),
        patient_age_years=5,
        clinical_history="Arka bacaklarda güçsüzlük",
        clinical_history_structured=StructuredClinicalHistory(sex="Dişi", neutered=False, weight_kg=2.5),
    )
    first, second = intro_paragraphs(case)
    assert first.startswith("Merkezimize 28.11.2026 tarihinde gelen, Arka bacaklarda güçsüzlük anamnezli")
    assert "KÖPEK MİA 5 YAŞ DİŞİ KISIRLAŞTIRILMAMIŞ CHİHUAHUA IRKI 2,5 KG HASTANIZA" in first
    assert first.endswith("KONTRASTLI TORAKAL VE LUMBAL MR ÇEKİMİ YAPILMIŞTIR.")
    assert second.startswith("Nörolojik muayene, derin ağrı algısı ve lokalizasyon bilgisi elimizde bulunmamaktadır.")


def test_intro_skips_unknown_items() -> None:
    first, _ = intro_paragraphs(_case())
    assert "YAŞ" not in first and " KG" not in first
    assert "KÖPEK MİA CHİHUAHUA IRKI HASTANIZA TORAKAL VE LUMBAL MR" in first


def test_section_body_bolds_subheads_and_makes_bullets() -> None:
    style = getSampleStyleSheet()["Normal"]
    parts = _section_flowables(
        "Omurilik:\nT2 hiperintensite.\nGüvenlik uyarısı: kilo uyuşmuyor.\n- L1-L2 disk ekstrüzyonu\n\nSerbest metin, virgül: var",
        style,
        style,
    )
    texts = [p.text for p in parts]
    assert texts[0] == "<b>Omurilik:</b>"
    assert texts[1] == "T2 hiperintensite."
    assert texts[2] == "<b>Güvenlik uyarısı:</b> kilo uyuşmuyor."
    assert texts[3] == "L1-L2 disk ekstrüzyonu" and parts[3].bulletText == "•"
    assert texts[4] == "Serbest metin, virgül: var"
