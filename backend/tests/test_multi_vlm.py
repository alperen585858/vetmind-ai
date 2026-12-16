"""Several VLMs read the same case one after another, each with its own settings and privacy check,
and each result is stored apart. The single-model settings keep working."""

from __future__ import annotations

import json
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.container import AppContainer
from app.dicom.fixtures import brain_mri_study_files
from app.main import create_app
from app.models.vlm_registry import MAX_VLM_MODELS, VlmConfigError, parse_vlm_models
from app.services.repository import InMemoryCaseRepository
from app.settings import Settings
from tests.fake_ollama import FakeOllamaServer, OllamaState, cloud_model, local_model

QWEN, MEDGEMMA = "qwen3-vl:4b-instruct", "medgemma1.5:4b"
FINDING = {"finding_code": "MASS-SUSPECT", "description": "Şüpheli lezyon.", "anatomical_location": "beyin",
           "finding_status": "suspected", "source_image_index": 1}
REPLY = json.dumps({"execution_status": "success", "warnings": [], "findings": [FINDING]})


@pytest.fixture(autouse=True)
def _clean_env(monkeypatch):
    for name in ("VETMIND_TRUSTED_MODEL_ORIGINS", "VETMIND_LOCAL_MODELS_ONLY", "VETMIND_OLLAMA_REQUIRE_NO_CLOUD"):
        monkeypatch.delenv(name, raising=False)


def _entry(model_id: str, model: str, **kw) -> dict:
    return {"id": model_id, "provider": "ollama", "model": model, **kw}


def test_a_valid_list_is_read_with_its_own_settings() -> None:
    raw = json.dumps([
        _entry("vlm-qwen", QWEN, endpoint="http://127.0.0.1:11434/v1", timeout_s=90, max_images=99, fallbacks=["x"]),
        {"id": "vlm-gemini", "provider": "gemini", "model": "gemini-2.5-flash", "api_key_env": "GEMINI_KEY", "priority": 5},
    ])
    qwen, gemini = parse_vlm_models(raw)
    assert (qwen.id, qwen.timeout_s, qwen.max_images, qwen.fallbacks) == ("vlm-qwen", 90.0, 12, ("x",))
    assert (gemini.provider, gemini.api_key_env, gemini.priority) == ("gemini", "GEMINI_KEY", 5)
    assert parse_vlm_models("") == () and parse_vlm_models(None) == ()


@pytest.mark.parametrize("raw", [
    "{not json", "{}", "[]", '["x"]',
    json.dumps([_entry("A_bad", QWEN)]),
    json.dumps([_entry("vlm-a", QWEN), _entry("vlm-a", MEDGEMMA)]),
    json.dumps([_entry("mock-brain-mri-v1", QWEN)]),  # taken by a registered model
    json.dumps([{"id": "vlm-a", "provider": "mock", "model": QWEN}]),
    json.dumps([{"id": "vlm-a", "provider": "ollama"}]),
    json.dumps([_entry("vlm-a", QWEN, api_key="sk-secret")]),  # keys never in this setting
    json.dumps([_entry("vlm-a", QWEN, api_key_env="lower-case")]),
    json.dumps([_entry("vlm-a", QWEN, temperature=0.1)]),
    json.dumps([_entry("vlm-a", QWEN, endpoint="ftp://x")]),
    json.dumps([_entry("vlm-a", QWEN, timeout_s="fast")]),
    json.dumps([_entry("vlm-a", QWEN, fallbacks="x")]),
    json.dumps([_entry(f"vlm-{i}", QWEN) for i in range(MAX_VLM_MODELS + 1)]),
])
def test_a_bad_list_stops_start_up(raw) -> None:
    with pytest.raises(VlmConfigError):
        parse_vlm_models(raw, reserved_ids={"mock-brain-mri-v1"})


def _container(tmp_path: Path, **kw) -> AppContainer:
    return AppContainer(repo=InMemoryCaseRepository(), settings=Settings(
        storage_backend="memory", sqlite_path=tmp_path / "u", quarantine_root=tmp_path / "q",
        analyze_gate_path=tmp_path / "g", async_analyze_delay_ms=0, vlm_enabled=True, **kw,
    ))


def test_each_entry_is_its_own_real_model_and_keys_come_from_the_environment(tmp_path, monkeypatch) -> None:
    monkeypatch.setenv("GEMINI_KEY", "test-key-from-env")
    c = _container(tmp_path, vlm_models_json=json.dumps([
        _entry("vlm-qwen", QWEN, priority=2),
        {"id": "vlm-gemini", "provider": "gemini", "model": "gemini-2.5-flash", "api_key_env": "GEMINI_KEY"},
    ]))
    assert {"vlm-qwen", "vlm-gemini"} <= set(c.models) and "vlm-vision-v1" not in c.models
    caps = {x.model_id: x for x in c.router.list_capabilities() if x.adapter_kind == "vlm"}
    assert set(caps) == {"vlm-qwen", "vlm-gemini"} and all(x.source_kind.value == "real" for x in caps.values())
    assert caps["vlm-qwen"].priority == 2 and QWEN in caps["vlm-qwen"].model_version
    assert c.models["vlm-gemini"]._api_key == "test-key-from-env" and c.models["vlm-qwen"]._api_key is None


def test_the_single_model_settings_still_build_one_vlm(tmp_path) -> None:
    c = _container(tmp_path, llm_provider="ollama", llm_model_id="qwen2.5:7b", vlm_chat_model_id=QWEN)
    assert [m for m in c.models if m.startswith("vlm")] == ["vlm-vision-v1"]


def test_a_bad_list_refuses_to_start(tmp_path) -> None:
    with pytest.raises(VlmConfigError):
        _container(tmp_path, vlm_models_json='[{"id": "vlm-a", "provider": "ollama"}]')


def _analyzed(tmp_path: Path, url: str, models: list[dict]) -> tuple[TestClient, str, dict]:
    client = TestClient(create_app(_container(tmp_path, vlm_models_json=json.dumps(models))))
    files = brain_mri_study_files(3)
    up = client.post("/api/v1/dicom/upload", data={"patient_name": "Sentetik", "species": "canine"},
                     files=[("files", (n, d, "application/dicom")) for n, d in files])
    assert up.status_code == 201, up.text
    conf = client.post(f"/api/v1/dicom/ingestions/{up.json()['ingest_id']}/confirm", json={
        "accept_suggestion": True, "imaging_source_permission_verified": True, "imaging_analysis_consent_verified": True})
    case_id = conf.json()["case_id"]
    body = client.post(f"/api/v1/cases/{case_id}/analyze").json()
    return client, case_id, body


def test_two_vlms_read_the_same_case_and_are_stored_apart(tmp_path) -> None:
    state = OllamaState(models=[local_model(QWEN, "1" * 64), local_model(MEDGEMMA, "2" * 64)], chat_content=REPLY)
    with FakeOllamaServer(state) as srv:
        url = f"{srv.url}/v1"
        client, case_id, body = _analyzed(tmp_path, url, [
            _entry("vlm-qwen", QWEN, endpoint=url, timeout_s=60),
            _entry("vlm-medgemma", MEDGEMMA, endpoint=url, timeout_s=90),
        ])
        asked = [b["model"] for b in srv.sent("/chat/completions")]
    assert body["outcome"] in {"success", "partial"}, body
    assert set(asked) == {QWEN, MEDGEMMA}  # each model got its own requests
    runs = {r["model_id"]: r for r in client.get(f"/api/v1/cases/{case_id}/model-runs").json()[0]["runs"]}
    assert {"vlm-qwen", "vlm-medgemma"} <= set(runs)
    qwen, med = runs["vlm-qwen"], runs["vlm-medgemma"]
    assert qwen["outcome"] == med["outcome"] == "findings"
    assert qwen["model_version"].startswith(f"{QWEN}@111111111111|") and med["model_version"].startswith(f"{MEDGEMMA}@222222222222|")
    assert qwen["declared_source_kind"] == med["declared_source_kind"] == "real"
    assert {f["source_model"] for f in qwen["output"]["findings"]} == {"vlm-qwen"}
    fused = {f["source_model"] for f in body["findings"]["findings"]}
    assert {"vlm-qwen", "vlm-medgemma"} <= fused


def test_one_vlm_failing_its_privacy_check_leaves_the_other(tmp_path) -> None:
    state = OllamaState(models=[local_model(QWEN, "1" * 64), cloud_model("vision-big:latest")], chat_content=REPLY)
    with FakeOllamaServer(state) as srv:
        url = f"{srv.url}/v1"
        client, case_id, body = _analyzed(tmp_path, url, [
            _entry("vlm-qwen", QWEN, endpoint=url),
            _entry("vlm-big", "vision-big", endpoint=url),
        ])
        asked = {b["model"] for b in srv.sent("/chat/completions")}
    assert asked == {QWEN}  # nothing went to the cloud model
    runs = {r["model_id"]: r for r in client.get(f"/api/v1/cases/{case_id}/model-runs").json()[0]["runs"]}
    assert runs["vlm-big"]["outcome"] == "failed" and runs["vlm-big"]["error"]["code"] == "adapter_error"
    assert runs["vlm-qwen"]["outcome"] == "findings"
    assert body["outcome"] == "partial"


def test_each_vlm_has_its_own_endpoint_and_check(tmp_path) -> None:
    """Two servers: one with cloud on (images refused), one with it off."""
    off = OllamaState(models=[local_model(QWEN, "1" * 64)], chat_content=REPLY)
    on = OllamaState(models=[local_model(MEDGEMMA, "2" * 64)], chat_content=REPLY, cloud_disabled=False)
    with FakeOllamaServer(off) as a, FakeOllamaServer(on) as b:
        client, case_id, _ = _analyzed(tmp_path, a.url, [
            _entry("vlm-qwen", QWEN, endpoint=f"{a.url}/v1"),
            _entry("vlm-medgemma", MEDGEMMA, endpoint=f"{b.url}/v1"),
        ])
        assert a.sent("/chat/completions") and not b.sent("/chat/completions")
    runs = {r["model_id"]: r for r in client.get(f"/api/v1/cases/{case_id}/model-runs").json()[0]["runs"]}
    assert runs["vlm-medgemma"]["outcome"] == "failed" and runs["vlm-qwen"]["outcome"] == "findings"
