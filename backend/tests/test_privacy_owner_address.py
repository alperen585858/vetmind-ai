"""#185: the owner's name and address must not leave the backend unmasked."""

from __future__ import annotations

import pytest

from app.llm.case_chat import _redactor
from app.llm.gateway import build_generation_input
from app.llm.privacy import case_known_values, redact_personal_data
from app.models.mock_vision import MockBrainMriModel
from app.schemas.case import CaseRecord
from app.schemas.enums import AnatomicalRegion, MockScenario, Modality, Species

HISTORY = (
    "Elif Kaya hanım dün akşam Karamel in nöbet geçirdiğini söyledi. "
    "Adres: Bağdat Caddesi 120/4 Kadıköy. 3 haftadır nöbet, L1-L2 ağrı, ALT 245 U/L."
)


def _case(**kw: object) -> CaseRecord:
    base = dict(
        case_id="c-185",
        patient_name="Karamel",
        species=Species.FELINE,
        modality=Modality.MR,
        anatomical_region=AnatomicalRegion.BRAIN,
        scenario=MockScenario.BRAIN_MRI_SUSPECTED,
        clinical_history=HISTORY,
        owner_contact_name="Elif Kaya",
        owner_contact_email="elif@example.com",
        referring_clinic="Pati Veteriner Kliniği",
    )
    base.update(kw)
    return CaseRecord(**base)


def test_report_input_masks_owner_name_and_address() -> None:
    gen = build_generation_input(_case(), MockBrainMriModel().analyze(_case()))
    text = gen.clinical_history
    for secret in ("Elif", "Kaya", "Bağdat", "120/4", "Kadıköy", "Karamel"):
        assert secret not in text, secret
    assert "[SAHİP]" in text and "[ADRES]" in text and "[HASTA]" in text
    for kept in ("3 haftadır", "L1-L2", "ALT 245 U/L"):
        assert kept in text


def test_owner_name_without_any_cue_is_masked_everywhere_the_helper_is_used() -> None:
    text = "Kaya ailesinden Elif Kaya aradı; e-posta elif@example.com."
    out = _redactor(_case())(text)  # case chat uses the same list as the report prompt
    assert "Elif Kaya" not in out and "elif@example.com" not in out
    assert [v for v, _ in case_known_values(_case())] == ["Karamel", "Elif Kaya", "elif@example.com", "Pati Veteriner Kliniği"]


@pytest.mark.parametrize(
    ("text", "secret"),
    [
        ("Sahibi Dr. Elif Kaya aradı.", "Elif"),
        ("Sahip: Prof. Dr. Ali Can", "Ali Can"),
        ("Sahibi Sn. Ayşe Kara", "Ayşe"),
        ("Sahibi Elif Kaya-Demir", "Demir"),
        ("Sahibi: elif kaya", "elif kaya"),
        ("Sayın Dr. Mehmet Öz geldi.", "Mehmet"),
        ("Elif Kaya hanım aradı.", "Elif"),
    ],
)
def test_titles_hyphens_and_lower_case_names_are_masked(text: str, secret: str) -> None:
    out = redact_personal_data(text).text
    assert secret not in out, out
    assert "[SAHİP]" in out or "[KİŞİ]" in out


@pytest.mark.parametrize(
    "text",
    [
        "Ev adresi: Bağdat Caddesi 120/4 Kadıköy",
        "Moda Mah. Bahariye Cad. No:5 Kadıköy/İstanbul adresinde oturuyor.",
        "Adres: Kemeraltı Sokak 7 daire 3, İzmir.",
        "Atatürk Bulvarı 45 üzerinde kaza.",
    ],
)
def test_address_lines_are_masked(text: str) -> None:
    out = redact_personal_data(text).text
    assert "[ADRES]" in out, out
    for secret in ("Bağdat", "120/4", "Bahariye", "No:5", "Kemeraltı", "Atatürk Bulvarı"):
        assert secret not in out, out


@pytest.mark.parametrize(
    "text",
    [
        "Sahibi belirtti ki sola dönüyor.",
        "Sokak kedisi, 2 yaşında; T13-L1 disk ekstrüzyonu.",
        "Sahibi: belirtilmedi ama nöbetler 3 haftadır sürüyor.",
        "Kontrast sonrası L1-L3 arası omurilik içi kontrastlanma.",
    ],
)
def test_clinical_text_is_left_alone(text: str) -> None:
    assert redact_personal_data(text).text == text
