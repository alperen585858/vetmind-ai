"""Admin live architecture diagram: every box reflects the running configuration."""

from __future__ import annotations

import ast
import re
from dataclasses import replace
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.container import AppContainer
from app.orchestration.progress import PIPELINE_STAGES
from app.routing.capabilities import default_capabilities
from app.routing.execution_policy import VisionExecutionMode
from app.schemas.enums import AnatomicalRegion, Modality, SourceKind
from app.services import architecture_english, architecture_status
from app.services.architecture_status import KNOWN_STAGES, build_architecture, models_for_modality
from tests.conftest import make_payload

ADMIN = {"X-VetMind-Demo-Role": "admin"}


def test_admin_only(client: TestClient) -> None:
    assert client.get("/api/v1/admin/architecture", headers={"X-VetMind-Demo-Role": "vet"}).status_code == 403
    res = client.get("/api/v1/admin/architecture", headers=ADMIN)
    assert res.status_code == 200
    body = res.json()
    # Every id in the layout has a node, and the four router branches are one row.
    ids = [i for row in body["rows"] for i in row]
    assert set(ids) == set(body["nodes"])
    assert any(set(row) == {"xray", "ct", "mri", "document"} for row in body["rows"])
    assert body["side_nodes"] == ["rag"]


def test_default_setup_is_mock(container: AppContainer) -> None:
    nodes = build_architecture(container)["nodes"]
    for branch in ("xray", "ct", "mri"):
        assert nodes[branch]["status"] == "mock"
        assert nodes[branch]["branch_label"]
    assert nodes["llm"]["status"] == "mock"
    # Tests run with hash embeddings, as requested → not a fallback.
    assert nodes["rag"]["status"] == "active"
    assert nodes["classifier"]["detail"] == "Yalnızca kurallar"


def test_real_model_replaces_mocks_only_in_exclusive_mode() -> None:
    caps = default_capabilities()
    real_xr = replace(
        next(c for c in caps if c.model_id == "mock-xr-vision-v1"),
        model_id="vet-xr-thorax-v1",
        source_kind=SourceKind.REAL,
        regions=frozenset({AnatomicalRegion.THORAX}),
        priority=0,
    )
    caps.append(real_xr)
    exclusive = [c.model_id for c in models_for_modality(caps, Modality.XR, VisionExecutionMode.EXCLUSIVE_REAL)]
    # THORAX goes to the real model; regions the real model does not cover keep the mock.
    assert exclusive[0] == "vet-xr-thorax-v1"
    assert "mock-xr-vision-v1" in exclusive
    mixed = [c.model_id for c in models_for_modality(caps, Modality.XR, VisionExecutionMode.MIXED)]
    assert set(mixed) == {"vet-xr-thorax-v1", "mock-xr-vision-v1"}
    # Disabled models never show up.
    assert models_for_modality([replace(real_xr, enabled=False)], Modality.XR, VisionExecutionMode.MIXED) == []


def test_recent_analysis_is_counted(client: TestClient) -> None:
    case_id = client.post("/api/v1/cases", json=make_payload().model_dump(mode="json")).json()["case_id"]
    assert client.post(f"/api/v1/cases/{case_id}/analyze").status_code == 200
    nodes = client.get("/api/v1/admin/architecture", headers=ADMIN).json()["nodes"]
    assert nodes["mri"]["recent_uses"] == 1
    assert nodes["xray"]["recent_uses"] == 0
    assert nodes["review"]["detail"].startswith("1 ")
    assert nodes["llm"]["info"]["Son taslak"] != "henüz yok"


# --- The diagram must follow the code (single source of truth) ---------------

REPO = Path(__file__).resolve().parents[2]


def test_every_pipeline_stage_has_a_box() -> None:
    missing = [s for s in PIPELINE_STAGES if s not in KNOWN_STAGES]
    assert not missing, (
        f"New pipeline stage(s) {missing} in orchestration/progress.py. They already appear as a "
        "generic box; give them a proper one in services/architecture_status.py (_stage_rows + "
        "KNOWN_STAGES), then run: python scripts/generate_architecture_doc.py"
    )


def test_unknown_stage_still_shows_up(container: AppContainer, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(architecture_status, "PIPELINE_STAGES", (*PIPELINE_STAGES[:-1], "ocr_check", "finalize"))
    arch = build_architecture(container)
    assert ["stage_ocr_check"] in arch["rows"]
    assert arch["rows"].index(["stage_ocr_check"]) < arch["rows"].index(["review"])


def test_every_modality_is_a_branch(container: AppContainer) -> None:
    nodes = build_architecture(container)["nodes"]
    branches = {n["branch_label"] for n in nodes.values() if n.get("branch_label")}
    assert len(branches) == len(Modality)


def test_code_paths_exist(container: AppContainer) -> None:
    for node in build_architecture(container)["nodes"].values():
        assert node["code"], f"{node['id']} lists no code"
        for rel in node["code"]:
            assert (REPO / rel).is_file(), f"{node['id']}: {rel} does not exist (moved or renamed?)"



_TURKISH = re.compile("[çğışöüÇĞİŞÖÜ]")


def test_the_diagram_has_an_english_version(client: TestClient) -> None:
    case_id = client.post("/api/v1/cases", json=make_payload().model_dump(mode="json")).json()["case_id"]
    client.post(f"/api/v1/cases/{case_id}/analyze")
    turkish = client.get("/api/v1/admin/architecture", headers=ADMIN).json()
    english = client.get("/api/v1/admin/architecture?lang=en", headers=ADMIN).json()
    assert turkish["nodes"]["upload"]["label"] == "Dosya Yükleme"
    assert english["nodes"]["upload"]["label"] == "File upload"
    assert english["rows"] == turkish["rows"]
    assert len(english["nodes"]["llm"]["info"]) == len(turkish["nodes"]["llm"]["info"])
    shown = [t for n in english["nodes"].values() for t in (n["label"], n["detail"], *n["info"], *map(str, n["info"].values()))]
    assert [t for t in shown if _TURKISH.search(t)] == []


def test_every_fixed_text_of_the_diagram_has_an_english_entry() -> None:
    tree = ast.parse(Path(architecture_status.__file__).read_text(encoding="utf-8"))
    skip = {id(p) for f in ast.walk(tree) if isinstance(f, ast.JoinedStr) for p in ast.walk(f)}
    for d in ast.walk(tree):
        if isinstance(d, (ast.Module, ast.FunctionDef)) and ast.get_docstring(d):
            skip.update(id(n) for n in ast.walk(d.body[0]))
    texts = {
        n.value for n in ast.walk(tree)
        if isinstance(n, ast.Constant) and isinstance(n.value, str) and id(n) not in skip and _TURKISH.search(n.value)
    }
    # Beginnings of a longer text; the whole text is checked in the test above or has its own rule.
    pieces = {"SHA256 + manifest · virüs taraması ", "gerçek"}
    assert texts - pieces - set(architecture_english._TEXTS) == set()


def test_a_real_model_line_is_english_too() -> None:
    line = "gerçek · v2.1 · son kullanım 21.12.2026 14:05"
    assert architecture_english._text(line) == "real · v2.1 · last used 21.12.2026 14:05"
