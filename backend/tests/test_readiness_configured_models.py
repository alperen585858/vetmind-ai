"""Readiness must not call a value missing when it is configured, and must when it is not."""

from __future__ import annotations

from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.container import AppContainer
from app.main import create_app
from app.models.registry import ModelRegistry
from app.routing.capabilities import INPUT_PIXELS_3D, ModelCapability
from app.schemas.enums import AnatomicalRegion, Modality, SourceKind
from app.services.repository import InMemoryCaseRepository
from app.settings import Settings

ENDPOINT = "https://vision.example.test/private-route"
API_KEY = "test-vision-key"
# Any entrypoint that is not a tiny contract model; readiness never loads it.
TRAINED = "app.models.entrypoint:LocalTorchEntrypoint"


def _readiness(tmp_path: Path, **overrides) -> tuple[dict, str]:
    settings = Settings(
        storage_backend="memory",
        sqlite_path=tmp_path / "unused.sqlite3",
        quarantine_root=tmp_path / "q",
        rag_backend="lexical",
        auth_enabled=False,
        **overrides,
    )
    client = TestClient(create_app(AppContainer(repo=InMemoryCaseRepository(), settings=settings)))
    res = client.get("/api/v1/models/readiness")
    assert res.status_code == 200, res.text
    row = next(m for m in res.json()["models"] if m["model_id"] == "vet-model-v1")
    return row, res.text


def _local(tmp_path: Path, modality: str = "MR", **overrides) -> dict:
    weights = tmp_path / "private-weights.pt"
    weights.write_bytes(b"not-a-real-checkpoint")
    return {
        "local_torch_model_id": "vet-model-v1",
        "local_torch_entrypoint": TRAINED,
        "local_torch_weights_path": str(weights),
        "local_torch_modalities": (modality,),
        "local_torch_regions": ("BRAIN",),
        **overrides,
    }


def test_configured_local_torch_model_has_no_blockers(tmp_path: Path) -> None:
    row, text = _readiness(tmp_path, **_local(tmp_path))
    assert row["blockers"] == []
    assert "private-weights" not in text
    assert str(tmp_path) not in text


@pytest.mark.parametrize("path", [None, "missing.pt"])
def test_local_torch_without_a_weights_file_still_reports_it(tmp_path: Path, path: str | None) -> None:
    weights = str(tmp_path / path) if path else None
    row, _ = _readiness(tmp_path, **_local(tmp_path, local_torch_weights_path=weights))
    assert "weights_path_missing" in row["blockers"]
    assert "not_configured" in row["blockers"]


def test_configured_http_model_has_no_blockers(tmp_path: Path) -> None:
    row, text = _readiness(
        tmp_path,
        vision_endpoint=ENDPOINT,
        vision_api_key=API_KEY,
        vision_model_id="vet-model-v1",
        vision_modalities=("MR",),
        vision_regions=("BRAIN",),
    )
    assert row["adapter_kind"] == "http"
    assert row["blockers"] == []
    assert "vision.example.test" not in text
    assert API_KEY not in text


def test_http_model_without_an_adapter_still_reports_the_endpoint() -> None:
    cap = ModelCapability(
        model_id="vet-model-v1",
        modalities=frozenset({Modality.MR}),
        regions=frozenset({AnatomicalRegion.BRAIN}),
        source_kind=SourceKind.REAL,
        adapter_kind="http",
    )
    assert "endpoint_url_missing" in ModelRegistry([cap], {}).entries()[0].blockers()


def test_configured_ct_model_has_no_blockers(tmp_path: Path) -> None:
    row, _ = _readiness(
        tmp_path,
        # A centre of 0 HU is a set value, not a missing one.
        **_local(tmp_path, "CT", local_torch_window_center=0.0, local_torch_window_width=80.0),
    )
    assert row["input_requirements"] == [INPUT_PIXELS_3D]
    assert row["blockers"] == []


@pytest.mark.parametrize(("center", "width"), [(None, None), (40.0, None), (None, 80.0)])
def test_ct_model_without_a_full_window_still_reports_it(
    tmp_path: Path, center: float | None, width: float | None
) -> None:
    row, _ = _readiness(
        tmp_path,
        **_local(tmp_path, "CT", local_torch_window_center=center, local_torch_window_width=width),
    )
    assert row["blockers"] == ["ct_window_unset"]
