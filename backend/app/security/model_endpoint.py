"""Where would this model request really go? Checked before any clinical text or image is sent.

A localhost address does not mean a local model: Ollama's cloud models (``name:cloud``) are called
through the same local port and run on Ollama's servers, and any local proxy can forward requests.
The OpenAI-compatible reply does not say so, so the check comes before sending.

- **local**: an Ollama server on this machine (or a trusted origin) that confirms the model is
  installed and not remote. For images the server must also report its cloud features are off
  (``OLLAMA_NO_CLOUD=1``).
- **trusted**: a server that is not Ollama, whose exact origin the operator listed in
  ``VETMIND_TRUSTED_MODEL_ORIGINS``. Taken on the operator's word.
- **external**: a public address of a provider the operator configured (Gemini, OpenAI, ...).
- anything else is refused. A check that cannot be completed is a refusal.

Only the operator's configuration decides; nothing in a case or a model answer can change it.
"""

from __future__ import annotations

import ipaddress
import os
import re
from dataclasses import dataclass
from typing import Any, NoReturn

import httpx

PROBE_TIMEOUT_S = 5.0
_PRIVATE_SUFFIXES = (".local", ".internal", ".lan", ".home", ".localdomain", ".localhost", ".intranet", ".corp", ".arpa")
_CLOUD_TAG = re.compile(r"(^|[-_.:])cloud$", re.IGNORECASE)
_DIGEST = re.compile(r"^(sha256:)?[0-9a-f]{12,64}$")
_MIN_MODEL_BYTES = 1_000_000  # a cloud entry is a stub of a few hundred bytes

MESSAGES_TR = {
    "bad_url": "Model adresi geçersiz.",
    "untrusted_host": "Model adresi bu makinede değil ve güvenilir olarak tanımlanmamış (VETMIND_TRUSTED_MODEL_ORIGINS).",
    "unverified_server": "Adresteki sunucunun modeli gerçekten yerel çalıştırdığı doğrulanamadı.",
    "unreachable": "Model sunucusuna ulaşılamadı; yerel olduğu doğrulanamadı.",
    "cloud_model": "Bu bir bulut modeli: istek localhost'a gitse de veri dışarı çıkar.",
    "not_installed": "Model bu Ollama sunucusunda kurulu değil; yerel olduğu doğrulanamadı.",
    "unverified_model": "Ollama modelin yerel olduğunu doğrulayan bilgiyi vermedi.",
    "cloud_enabled": "Ollama'nın bulut özellikleri kapalı değil. OLLAMA_NO_CLOUD=1 ile yeniden başlatın.",
    "external_blocked": "Dış model servisleri bu kurulumda kapalı (VETMIND_LOCAL_MODELS_ONLY).",
    "wrong_model": "Sunucu istenen modelden farklı bir modelle cevap verdi.",
}


class ModelEndpointBlocked(Exception):
    """Nothing was sent. ``code`` is a key of MESSAGES_TR."""

    def __init__(self, code: str, model: str = "") -> None:
        self.code = code
        self.model = model
        prefix = f"'{model}': " if model else ""
        super().__init__(f"Gizlilik: {prefix}{MESSAGES_TR[code]} Veri gönderilmedi.")


@dataclass(frozen=True)
class ModelRoute:
    kind: str  # local | trusted | external
    model: str
    digest: str | None = None
    server_version: str | None = None

    @property
    def stays_inside(self) -> bool:
        return self.kind in {"local", "trusted"}


def _block(code: str, model: str = "") -> NoReturn:
    raise ModelEndpointBlocked(code, model)


def _flag(name: str) -> bool:
    return os.getenv(name, "").strip().lower() in {"1", "true", "yes", "on"}


def local_models_only() -> bool:
    return _flag("VETMIND_LOCAL_MODELS_ONLY")


def _require_no_cloud(images: bool) -> bool:
    return images or local_models_only() or os.getenv("VETMIND_OLLAMA_REQUIRE_NO_CLOUD", "").strip().lower() == "all"


def _parse(url: str) -> httpx.URL:
    """The same parser that sends the request, so check and request agree on the host."""
    try:
        parsed = httpx.URL(url.strip())
    except (httpx.InvalidURL, TypeError, AttributeError, ValueError):
        _block("bad_url")
    if parsed.scheme not in {"http", "https"} or not parsed.host or parsed.userinfo:
        _block("bad_url")
    return parsed


def _origin(url: httpx.URL) -> str:
    port = url.port or (443 if url.scheme == "https" else 80)
    return f"{url.scheme}://{url.host.lower().rstrip('.')}:{port}"


def _trusted_origins() -> set[str]:
    out: set[str] = set()
    for item in os.getenv("VETMIND_TRUSTED_MODEL_ORIGINS", "").split(","):
        if item.strip():
            try:
                out.add(_origin(_parse(item)))
            except ModelEndpointBlocked:
                continue  # a bad entry trusts nothing
    return out


def _ip(host: str) -> ipaddress.IPv4Address | ipaddress.IPv6Address | None:
    try:
        ip = ipaddress.ip_address(host)
    except ValueError:
        return None
    mapped = getattr(ip, "ipv4_mapped", None)
    return mapped or ip


def is_this_machine(url: str) -> bool:
    """Loopback, ``localhost`` or Docker's name for the host. Not the local network."""
    try:
        host = _parse(url).host.lower().rstrip(".")
    except ModelEndpointBlocked:
        return False
    ip = _ip(host)
    return ip.is_loopback if ip is not None else host in {"localhost", "host.docker.internal"}


def _is_public(url: httpx.URL) -> bool:
    host = url.host.lower().rstrip(".")
    ip = _ip(host)
    if ip is not None:
        return ip.is_global
    # A last label that is a number is an obfuscated IP address (127.1, 0x7f.1), not a domain.
    last = host.rsplit(".", 1)[-1]
    if "." not in host or host.endswith(_PRIVATE_SUFFIXES) or re.fullmatch(r"\d+|0x[0-9a-f]*", last):
        return False
    return True


def is_inside(url: str) -> bool:
    """This machine or an origin the operator trusts. Says nothing about the model behind it."""
    try:
        return is_this_machine(url) or _origin(_parse(url)) in _trusted_origins()
    except ModelEndpointBlocked:
        return False


def is_cloud_name(model: str) -> bool:
    """``gemma4:cloud``, ``gpt-oss:120b-cloud``, ``x-cloud``."""
    return bool(_CLOUD_TAG.search(model.strip()))


def _full_name(model: str) -> str:
    name = model.strip().lower()
    return name if ":" in name.rsplit("/", 1)[-1] else f"{name}:latest"


def _get(client: httpx.Client, method: str, url: str, **kw: Any) -> tuple[int, dict[str, Any]]:
    try:
        res = client.request(method, url, **kw)
        body = res.json() if res.status_code == 200 else {}
    except (httpx.HTTPError, ValueError):
        return 0, {}
    return res.status_code, body if isinstance(body, dict) else {}


def _verify_ollama_model(client: httpx.Client, root: str, model: str, *, no_cloud: bool) -> str:
    """Digest of a model this server runs itself; refuses everything else."""
    _, tags = _get(client, "GET", f"{root}/api/tags")
    want = _full_name(model)
    models = tags.get("models")
    entries = [
        e for e in (models if isinstance(models, list) else [])
        if isinstance(e, dict) and want in {_full_name(str(e.get("name") or "")), _full_name(str(e.get("model") or ""))}
    ]
    if not entries:
        _block("not_installed", model)
    for e in entries:
        if e.get("remote_host") or e.get("remote_model"):
            _block("cloud_model", model)  # also catches a cloud model copied to another name
    entry = entries[0]
    digest, size = str(entry.get("digest") or ""), entry.get("size")
    if not _DIGEST.match(digest) or not isinstance(size, int) or isinstance(size, bool) or size < _MIN_MODEL_BYTES:
        _block("unverified_model", model)
    code, show = _get(client, "POST", f"{root}/api/show", json={"model": model})
    if code != 200 or not show:
        _block("unverified_model", model)
    if show.get("remote_host") or show.get("remote_model"):
        _block("cloud_model", model)
    if no_cloud:
        _, status = _get(client, "GET", f"{root}/api/status")
        cloud = status.get("cloud")
        if not isinstance(cloud, dict) or cloud.get("disabled") is not True:
            _block("cloud_enabled", model)
    return digest.removeprefix("sha256:")


def check_model_endpoint(base_url: str, model: str, *, provider: str = "", images: bool = False) -> ModelRoute:
    """Where a request for ``model`` goes, or ModelEndpointBlocked. Call before every send."""
    url = _parse(base_url)
    model = (model or "").strip()
    is_ollama_provider = provider.strip().lower() == "ollama"
    trusted = _origin(url) in _trusted_origins()
    here = is_this_machine(base_url)

    if not (trusted or here):
        if is_ollama_provider or not _is_public(url):
            _block("untrusted_host", model)
        if local_models_only():
            _block("external_blocked", model)
        return ModelRoute("external", model)

    if not model or is_cloud_name(model):
        _block("cloud_model" if model else "unverified_model", model)
    path = url.path.rstrip("/")
    root = str(url.copy_with(path=path.removesuffix("/v1") or "/", query=None, fragment=None)).rstrip("/")
    # No proxy from the environment and no redirects: the probe must reach this very server.
    with httpx.Client(timeout=PROBE_TIMEOUT_S, trust_env=False, follow_redirects=False) as client:
        code, version = _get(client, "GET", f"{root}/api/version")
        if code == 0:
            _block("unreachable", model)
        server = version.get("version")
        if isinstance(server, str) and server:
            digest = _verify_ollama_model(client, root, model, no_cloud=_require_no_cloud(images))
            return ModelRoute("local", model, digest=digest, server_version=server)
    if is_ollama_provider or not trusted:
        _block("unverified_server", model)
    return ModelRoute("trusted", model)


def check_service_endpoint(url: str) -> bool:
    """For non-chat services (custom vision / OCR / LLM wire formats), which cannot be probed.

    True when the address is inside. With VETMIND_LOCAL_MODELS_ONLY only a trusted origin may be used.
    """
    parsed = _parse(url)
    trusted = _origin(parsed) in _trusted_origins()
    if local_models_only() and not trusted:
        _block("external_blocked")
    return trusted or is_this_machine(url)


def client_options(inside: bool) -> dict[str, Any]:
    """httpx.Client options: a request that should stay inside must not go through an env proxy."""
    return {"trust_env": False} if inside else {}
