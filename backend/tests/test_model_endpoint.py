"""Clinical data goes only to a model whose route is confirmed. Includes attempts to get around it."""

from __future__ import annotations

import pytest

from app.security.model_endpoint import (
    ModelEndpointBlocked,
    check_model_endpoint,
    check_service_endpoint,
    is_cloud_name,
    is_inside,
)
from tests.fake_ollama import LOCAL_DIGEST, FakeOllamaServer, OllamaState, cloud_model, local_model

M = "qwen3-vl:4b-instruct"


@pytest.fixture(autouse=True)
def _clean_env(monkeypatch):
    for name in ("VETMIND_TRUSTED_MODEL_ORIGINS", "VETMIND_LOCAL_MODELS_ONLY", "VETMIND_OLLAMA_REQUIRE_NO_CLOUD"):
        monkeypatch.delenv(name, raising=False)


def _blocked(code: str, url: str, model: str = M, **kw) -> None:
    with pytest.raises(ModelEndpointBlocked) as err:
        check_model_endpoint(url, model, **kw)
    assert err.value.code == code, str(err.value)


def test_a_confirmed_local_model_passes_with_its_digest() -> None:
    with FakeOllamaServer() as srv:
        route = check_model_endpoint(f"{srv.url}/v1", M, provider="ollama", images=True)
    assert (route.kind, route.digest, route.server_version) == ("local", LOCAL_DIGEST, "0.13.0")
    assert route.stays_inside
    assert not srv.sent("/chat/completions")  # the check never sends case data


@pytest.mark.parametrize("name", ["gemma4:cloud", "gpt-oss:120b-cloud", "GEMMA4:CLOUD", "qwen3-vl:235b-cloud", "x-cloud"])
def test_cloud_names_are_refused_before_any_request(name) -> None:
    assert is_cloud_name(name)
    with FakeOllamaServer() as srv:
        _blocked("cloud_model", f"{srv.url}/v1", name, provider="ollama")
        assert srv.state.requests == []


def test_a_cloud_model_under_an_innocent_name_is_found() -> None:
    """`ollama cp gpt-oss:120b-cloud my-model`: the tags entry still says remote."""
    with FakeOllamaServer(OllamaState(models=[cloud_model("my-model:latest")])) as srv:
        _blocked("cloud_model", srv.url, "my-model", provider="ollama")


def test_show_saying_remote_is_enough_to_refuse() -> None:
    with FakeOllamaServer(OllamaState(show_remote=True)) as srv:
        _blocked("cloud_model", srv.url, provider="ollama")


@pytest.mark.parametrize(("models", "code"), [
    ([], "not_installed"),  # a name Ollama would quietly route to its cloud
    ([local_model(M, size=384)], "unverified_model"),  # a stub, not weights
    ([local_model(M, digest="nope")], "unverified_model"),
    ([{"name": M}], "unverified_model"),
])
def test_a_model_without_proof_of_local_weights_is_refused(models, code) -> None:
    with FakeOllamaServer(OllamaState(models=models)) as srv:
        _blocked(code, srv.url, provider="ollama")


@pytest.mark.parametrize("disabled", [False, None])  # cloud on; an older Ollama that cannot say
def test_images_need_ollama_cloud_switched_off(disabled, monkeypatch) -> None:
    with FakeOllamaServer(OllamaState(cloud_disabled=disabled)) as srv:
        _blocked("cloud_enabled", srv.url, provider="ollama", images=True)
        assert check_model_endpoint(srv.url, M, provider="ollama").kind == "local"  # text: model checked
        monkeypatch.setenv("VETMIND_OLLAMA_REQUIRE_NO_CLOUD", "all")
        _blocked("cloud_enabled", srv.url, provider="ollama")
        monkeypatch.setenv("VETMIND_OLLAMA_REQUIRE_NO_CLOUD", "off")  # not a value that loosens it
        _blocked("cloud_enabled", srv.url, provider="ollama", images=True)


def test_a_local_server_that_is_not_ollama_needs_an_explicit_trust(monkeypatch) -> None:
    """A LiteLLM-style proxy on localhost may forward anywhere."""
    with FakeOllamaServer(OllamaState(version=None)) as srv:
        for provider in ("ollama", "openai-compatible", "vllm"):
            _blocked("unverified_server", f"{srv.url}/v1", provider=provider)
        monkeypatch.setenv("VETMIND_TRUSTED_MODEL_ORIGINS", f"{srv.url}/, https://bad url")
        assert check_model_endpoint(f"{srv.url}/v1", M, provider="vllm").kind == "trusted"
        _blocked("unverified_server", f"{srv.url}/v1", provider="ollama")  # still not proof of Ollama


def test_a_redirecting_server_is_not_followed() -> None:
    with FakeOllamaServer(OllamaState(redirect_to="https://ollama.com/api/version")) as srv:
        _blocked("unverified_server", srv.url, provider="ollama")
        assert [p for _, p, _ in srv.state.requests] == ["/api/version"]  # nothing after the redirect


def test_an_environment_proxy_is_not_used_for_the_check(monkeypatch) -> None:
    monkeypatch.setenv("HTTP_PROXY", "http://127.0.0.1:9")
    monkeypatch.setenv("ALL_PROXY", "http://127.0.0.1:9")
    with FakeOllamaServer() as srv:
        assert check_model_endpoint(srv.url, M, provider="ollama").kind == "local"


def test_a_server_that_is_down_counts_as_unverified() -> None:
    _blocked("unreachable", "http://127.0.0.1:9/v1", provider="ollama")


@pytest.mark.parametrize("url", [
    "http://ollama:11434/v1",  # Compose name: not trusted by default
    "http://192.168.1.20:11434/v1",  # another computer
    "http://10.0.0.5:11434/v1",
    "http://gpu.lan:11434/v1",
    "http://srv.local:11434/v1",
    "http://127.1:11434/v1",  # obfuscated loopback forms are not recognised as this machine
    "http://2130706433:11434/v1",
    "http://0x7f.0.0.1:11434/v1",
    "http://0.0.0.0:11434/v1",
])
def test_addresses_that_are_not_this_machine_are_refused_for_ollama(url) -> None:
    _blocked("untrusted_host", url, provider="ollama")
    _blocked("untrusted_host", url, provider="openai-compatible")
    assert not is_inside(url)


@pytest.mark.parametrize("url", ["http://localhost@evil.example/v1", "http://u:p@127.0.0.1:11434/v1", "ftp://127.0.0.1/", "not a url", ""])
def test_malformed_or_credentialed_urls_are_refused(url) -> None:
    _blocked("bad_url", url, provider="ollama")


def test_public_providers_stay_external_and_can_be_switched_off(monkeypatch) -> None:
    route = check_model_endpoint("https://generativelanguage.googleapis.com/v1beta/openai", "gemini-2.5-flash", provider="gemini")
    assert route.kind == "external" and not route.stays_inside
    _blocked("untrusted_host", "https://api.example.com/v1", provider="ollama")  # Ollama is never remote
    monkeypatch.setenv("VETMIND_LOCAL_MODELS_ONLY", "1")
    _blocked("external_blocked", "https://api.openai.com/v1", "gpt-4o", provider="openai")
    with FakeOllamaServer() as srv:  # local-only also demands the cloud switch for text
        assert check_model_endpoint(srv.url, M, provider="ollama").kind == "local"
    with FakeOllamaServer(OllamaState(cloud_disabled=False)) as srv:
        _blocked("cloud_enabled", srv.url, provider="ollama")


def test_custom_services_follow_the_local_only_switch(monkeypatch) -> None:
    assert check_service_endpoint("http://127.0.0.1:8001/vision") is True
    assert check_service_endpoint("https://vision.example.com/run") is False
    monkeypatch.setenv("VETMIND_LOCAL_MODELS_ONLY", "1")
    with pytest.raises(ModelEndpointBlocked):
        check_service_endpoint("http://127.0.0.1:8001/vision")  # unprobed: needs an explicit trust
    monkeypatch.setenv("VETMIND_TRUSTED_MODEL_ORIGINS", "http://127.0.0.1:8001")
    assert check_service_endpoint("http://127.0.0.1:8001/vision") is True


def test_report_llm_refuses_a_cloud_fallback_before_sending() -> None:
    from app.llm.chat_providers import OpenAICompatibleProvider
    from app.llm.interfaces import LLMConfigError

    with FakeOllamaServer() as srv:
        provider = OpenAICompatibleProvider(model_id="gpt-oss:20b-cloud", base_url=f"{srv.url}/v1", provider_id="ollama")
        with pytest.raises(LLMConfigError, match="bulut modeli"):
            provider.complete_json("s", "hasta öyküsü", {"type": "object"}, tool_name="t")
        assert not srv.sent("/chat/completions")
        ok = OpenAICompatibleProvider(model_id="qwen2.5:7b", base_url=f"{srv.url}/v1", provider_id="ollama", json_mode="none")
        ok._complete("s", "u", {"type": "object"})
        assert len(srv.sent("/chat/completions")) == 1


def test_embeddings_refuse_a_remote_model_and_the_index_falls_back() -> None:
    from app.rag.ollama_embeddings import OllamaEmbeddingBackend, OllamaEmbeddingError

    with FakeOllamaServer(OllamaState(models=[cloud_model("bge-m3:latest")])) as srv:
        with pytest.raises(OllamaEmbeddingError, match="bulut"):
            OllamaEmbeddingBackend("bge-m3", base_url=srv.url).embed("beyin kitlesi")
        assert not srv.sent("/api/embed")
    with FakeOllamaServer(OllamaState(models=[local_model("bge-m3:latest")])) as srv:
        assert OllamaEmbeddingBackend("bge-m3", base_url=srv.url).embed("beyin kitlesi")
