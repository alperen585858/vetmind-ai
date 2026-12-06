"""The DICOM classifier learns from the clinic's own corrections (ISS-CLS-03)."""

from __future__ import annotations

from types import SimpleNamespace

from fastapi.testclient import TestClient

from app.dicom.clinic_corrections import apply_learned, header_key, learn_from_corrections
from app.schemas.dicom import ClassificationSuggestion, DicomSeriesMeta, DicomStudyMeta
from app.schemas.enums import AnatomicalRegion, ClassificationConfidence, Modality


def _study(study_desc: str | None = "BEYIN MR", series_desc: str | None = "T2 SAG", patient: str | None = None) -> DicomStudyMeta:
    return DicomStudyMeta.model_construct(
        study_description=study_desc,
        patient_name_from_dicom=patient,
        series=[DicomSeriesMeta.model_construct(modality=Modality.MR, series_description=series_desc, body_part_examined=None)],
    )


def _event(key: str | None, modality: str = "MR", region: str = "CERVICAL") -> SimpleNamespace:
    return SimpleNamespace(
        event_kind="classification_correction",
        header_key=key,
        confirmed_modality=modality,
        confirmed_anatomical_region=region,
    )


def test_header_key_ignores_patient_and_order_needs_descriptive_text() -> None:
    assert header_key(_study(patient="Pax")) == header_key(_study(patient="Boncuk"))
    assert header_key(_study()) != header_key(_study(series_desc="T1 TRA"))
    assert header_key(_study(study_desc=None, series_desc=None)) is None  # "MR" alone matches everything
    assert header_key(None) is None


def test_needs_two_agreeing_corrections_and_a_clear_majority() -> None:
    key = "k1"
    assert learn_from_corrections([_event(key)], key=key) is None
    learned = learn_from_corrections([_event(key), _event(key), _event("other", region="BRAIN")], key=key)
    assert learned is not None and (learned.region, learned.agreeing, learned.total) == (AnatomicalRegion.CERVICAL, 2, 2)
    # Experts disagree (2 vs 2): nothing is learned.
    split = [_event(key), _event(key), _event(key, region="BRAIN"), _event(key, region="BRAIN")]
    assert learn_from_corrections(split, key=key) is None
    assert learn_from_corrections([_event(None), _event(None)], key=None) is None


def test_apply_learned_keeps_confirmation_and_explains() -> None:
    base = ClassificationSuggestion(
        suggested_modality=Modality.MR,
        suggested_anatomical_region=AnatomicalRegion.BRAIN,
        confidence=ClassificationConfidence.HIGH,
        needs_confirmation=False,
    )
    learned = learn_from_corrections([_event("k"), _event("k")], key="k")
    out = apply_learned(base, learned)
    assert out.suggested_anatomical_region == AnatomicalRegion.CERVICAL
    assert out.needs_confirmation is True
    assert out.confidence == ClassificationConfidence.MEDIUM
    assert "2 kez" in out.rationale[-1]
    assert out.signals[-1].name == "clinic_corrections"
    assert apply_learned(base, None) is base


def _upload(client: TestClient) -> dict:
    res = client.post("/api/v1/dicom/demo/brain_mri", data={"patient_name": "Pax", "species": "canine"})
    assert res.status_code == 201, res.text
    return res.json()


def _confirm_as_cervical(client: TestClient, ingest_id: str) -> None:
    res = client.post(
        f"/api/v1/dicom/ingestions/{ingest_id}/confirm",
        json={
            "accept_suggestion": False,
            "owner_name": "Demo Owner",
            "owner_email": "owner@demo.local",
            "owner_email_consent": True,
            "modality": "MR",
            "anatomical_region": "CERVICAL",
        },
    )
    assert res.status_code == 200, res.text


def test_two_corrections_change_the_next_suggestion(client: TestClient) -> None:
    first = _upload(client)
    assert first["classification"]["suggested_anatomical_region"] == "BRAIN"
    _confirm_as_cervical(client, first["ingest_id"])

    second = _upload(client)
    assert second["classification"]["suggested_anatomical_region"] == "BRAIN"  # one correction is not enough
    _confirm_as_cervical(client, second["ingest_id"])

    third = _upload(client)
    cls = third["classification"]
    assert cls["suggested_anatomical_region"] == "CERVICAL"
    assert cls["needs_confirmation"] is True
    assert any("daha önce 2 kez" in r for r in cls["rationale"])

    events = client.app.state.container.feedback.list_events(limit=50)
    keys = {e.header_key for e in events if getattr(e, "event_kind", "") == "classification_correction"}
    assert len(keys) == 1 and None not in keys
