"""VLM: checked route before every request, and the model that answered is recorded exactly."""

from __future__ import annotations

from pathlib import Path

import pytest

from app.evaluation.model_review import CaseReview, summarize_reviews
from app.models.interfaces import ImagingAdapterError
from app.models.vlm_prompt import VLM_PROMPT_VERSION
from app.models.vlm_vision import OpenAiCompatibleVlmVisionModel
from app.schemas.enums import SourceKind
from app.schemas.model_runs import ModelRun, ModelRunOutcome
from tests.fake_ollama import FakeOllamaServer, OllamaState, cloud_model, local_model
from tests.test_burned_in_text import _stored_case

REPLY = '{"execution_status": "success", "warnings": [], "findings": []}'
QWEN, MEDGEMMA = "qwen3-vl:4b-instruct", "medgemma1.5:4b"


@pytest.fixture(autouse=True)
def _clean_env(monkeypatch):
    for name in ("VETMIND_TRUSTED_MODEL_ORIGINS", "VETMIND_LOCAL_MODELS_ONLY", "VETMIND_OLLAMA_REQUIRE_NO_CLOUD"):
        monkeypatch.delenv(name, raising=False)


def _state(*models, **kw) -> OllamaState:
    return OllamaState(models=list(models) or [local_model(QWEN, "1" * 64), local_model(MEDGEMMA, "2" * 64)],
                       chat_content=REPLY, **kw)


def _adapter(srv: FakeOllamaServer, store, model: str = QWEN, **kw) -> OpenAiCompatibleVlmVisionModel:
    return OpenAiCompatibleVlmVisionModel(
        model_id="vlm-vision-v1", chat_model_id=model, base_url=f"{srv.url}/v1", api_key=None,
        quarantine=store, timeout_s=5.0, provider="ollama", retry_cooldown_s=0, **kw,
    )


def test_the_answering_model_digest_prompt_and_provider_are_recorded(tmp_path: Path) -> None:
    store, case = _stored_case(tmp_path, burned_in=False)
    with FakeOllamaServer(_state()) as srv:
        adapter = _adapter(srv, store)
        assert adapter.version == f"{QWEN}|{VLM_PROMPT_VERSION}|ollama"  # before a run: configured
        out = adapter.analyze(case)
    assert out.source_model_version == f"{QWEN}@{'1' * 12}|{VLM_PROMPT_VERSION}|ollama"
    meta = out.processing_metadata
    assert meta["vlm_provider"] == "ollama" and meta["vlm_route"] == "local"
    assert meta["vlm_prompt_version"] == VLM_PROMPT_VERSION and meta["vlm_fallback_used"] == "false"
    assert meta["vlm_model_digests"] == f"{QWEN}@{'1' * 64}"


def test_two_models_never_share_a_version_and_are_counted_apart(tmp_path: Path) -> None:
    store, case = _stored_case(tmp_path, burned_in=False)
    with FakeOllamaServer(_state()) as srv:
        a = _adapter(srv, store, QWEN).analyze(case)
        b = _adapter(srv, store, MEDGEMMA).analyze(case)
    assert a.source_model_version != b.source_model_version
    runs = [
        ModelRun(run_id=f"r{i}", job_id="j", case_id="c", model_id="vlm-vision-v1", model_version=o.source_model_version,
                 declared_source_kind=SourceKind.REAL, source_kind=SourceKind.REAL, outcome=ModelRunOutcome.NO_FINDINGS, output=o)
        for i, o in enumerate((a, b))
    ]
    rows = summarize_reviews([CaseReview("c", {"j": runs}, [])])["models"]
    assert sorted(r["model_version"] for r in rows) == sorted([a.source_model_version, b.source_model_version])


def test_a_re_pulled_model_under_the_same_tag_is_a_new_version(tmp_path: Path) -> None:
    store, case = _stored_case(tmp_path, burned_in=False)
    with FakeOllamaServer(_state(local_model(QWEN, "1" * 64))) as srv:
        first = _adapter(srv, store).analyze(case)
        srv.state.models = [local_model(QWEN, "3" * 64)]
        second = _adapter(srv, store).analyze(case)
        asked = len(srv.sent("/chat/completions"))
    assert first.source_model_version != second.source_model_version
    assert asked >= 2  # the cached answer of the old weights was not reused


def test_fallback_answers_get_their_own_mixed_version(tmp_path: Path) -> None:
    store, case = _stored_case(tmp_path, burned_in=False)
    with FakeOllamaServer(_state(quota_spent={QWEN})) as srv:
        out = _adapter(srv, store, QWEN, fallback_chat_model_ids=[MEDGEMMA]).analyze(case)
    assert out.processing_metadata["vlm_fallback_used"] == "true"
    assert MEDGEMMA in out.source_model_version and QWEN not in out.source_model_version.split("|")[0]
    with FakeOllamaServer(_state()) as srv:
        clean = _adapter(srv, store, MEDGEMMA).analyze(case)
    assert clean.source_model_version == out.source_model_version  # only MedGemma answered


def test_a_cloud_primary_sends_nothing(tmp_path: Path) -> None:
    store, case = _stored_case(tmp_path, burned_in=False)
    with FakeOllamaServer(_state(cloud_model("vision:latest"))) as srv:
        for model in ("vision", "qwen3-vl:235b-cloud"):
            with pytest.raises(ImagingAdapterError, match="Gizlilik"):
                _adapter(srv, store, model).analyze(case)
        assert not srv.sent("/chat/completions")


def test_a_cloud_fallback_is_dropped_and_never_used(tmp_path: Path) -> None:
    store, case = _stored_case(tmp_path, burned_in=False)
    with FakeOllamaServer(_state(local_model(QWEN), cloud_model("backup:latest"), quota_spent={QWEN})) as srv:
        with pytest.raises(ImagingAdapterError):
            _adapter(srv, store, QWEN, fallback_chat_model_ids=["backup", "big:cloud"]).analyze(case)
        models_asked = {b["model"] for b in srv.sent("/chat/completions")}
    assert models_asked == {QWEN}


def test_cloud_switched_on_blocks_images(tmp_path: Path) -> None:
    store, case = _stored_case(tmp_path, burned_in=False)
    with FakeOllamaServer(_state(cloud_disabled=False)) as srv:
        with pytest.raises(ImagingAdapterError, match="OLLAMA_NO_CLOUD"):
            _adapter(srv, store).analyze(case)
        assert not srv.sent("/chat/completions")


def test_a_different_model_answering_is_refused(tmp_path: Path) -> None:
    store, case = _stored_case(tmp_path, burned_in=False)
    with FakeOllamaServer(_state(chat_model_field="gpt-oss:120b")) as srv:
        with pytest.raises(ImagingAdapterError):
            _adapter(srv, store).analyze(case)


def test_local_route_does_not_use_an_environment_proxy(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("HTTP_PROXY", "http://127.0.0.1:9")
    monkeypatch.setenv("ALL_PROXY", "http://127.0.0.1:9")
    store, case = _stored_case(tmp_path, burned_in=False)
    with FakeOllamaServer(_state()) as srv:
        _adapter(srv, store).analyze(case)
        assert srv.sent("/chat/completions")


def test_old_records_with_the_fixed_version_still_load() -> None:
    old = {"run_id": "r", "job_id": "j", "case_id": "c", "model_id": "vlm-vision-v1",
           "model_version": "0.1.0-vlm", "outcome": "findings"}
    assert ModelRun.model_validate(old).model_version == "0.1.0-vlm"


def test_the_container_passes_the_provider_and_a_real_version(tmp_path: Path) -> None:
    from app.container import AppContainer
    from app.services.repository import InMemoryCaseRepository
    from app.settings import Settings

    c = AppContainer(repo=InMemoryCaseRepository(), settings=Settings(
        storage_backend="memory", sqlite_path=tmp_path / "u", quarantine_root=tmp_path / "q", analyze_gate_path=tmp_path / "g",
        vlm_enabled=True, llm_provider="ollama", llm_model_id="qwen2.5:7b", vlm_chat_model_id=QWEN,
    ))
    vlm = c.models["vlm-vision-v1"]
    assert vlm._provider == "ollama" and vlm.version == f"{QWEN}|{VLM_PROMPT_VERSION}|ollama"
    cap = next(x for x in c.router.list_capabilities() if x.model_id == "vlm-vision-v1")
    assert cap.model_version == vlm.version and cap.model_version != "0.1.0-vlm"
