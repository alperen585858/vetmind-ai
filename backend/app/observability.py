"""Request IDs, structured logs, Prometheus metrics and optional Sentry.

- Every HTTP request gets an ID: the caller's ``X-Request-ID`` when it is a short, safe
  token (nginx or a load balancer may set one), otherwise a new one. It is returned in the
  ``X-Request-ID`` response header, put on every log line written while the request runs,
  and shown in 500 answers, so a user's error report can be matched to the server log.
- ``VETMIND_LOG_FORMAT=json`` writes one JSON object per line for log collectors.
- ``VETMIND_METRICS_ENABLED=1`` serves Prometheus metrics on ``/metrics`` (not under
  ``/api``, so the nginx proxy does not publish it). Routes are labelled by their template
  (``/api/v1/cases/{case_id}``), never by the raw path, so case IDs do not become labels.
- ``VETMIND_SENTRY_DSN`` turns on error tracking. Request bodies, cookies, auth headers,
  query strings and local variables are never sent: they can hold patient data or tokens.
"""

from __future__ import annotations

import json
import logging
import re
import sys
from contextvars import ContextVar
from datetime import datetime, timezone
from time import perf_counter
from typing import Any
from uuid import uuid4

from starlette.datastructures import MutableHeaders
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from app import __version__

REQUEST_ID_HEADER = "X-Request-ID"
_SAFE_ID = re.compile(r"^[A-Za-z0-9._-]{8,64}$")
_request_id: ContextVar[str | None] = ContextVar("vetmind_request_id", default=None)

_access_log = logging.getLogger("vetmind.access")
_error_log = logging.getLogger("vetmind.error")


def current_request_id() -> str | None:
    return _request_id.get()


# ---------------------------------------------------------------------------- logging

_STANDARD_ATTRS = frozenset(logging.LogRecord("", 0, "", 0, "", (), None).__dict__) | {"message", "asctime"}


class _RequestIdFilter(logging.Filter):
    def filter(self, record: logging.LogRecord) -> bool:
        if not getattr(record, "request_id", None):
            record.request_id = current_request_id() or "-"
        return True


class JsonFormatter(logging.Formatter):
    """One JSON object per line: time, level, logger, message, request_id, extras."""

    def format(self, record: logging.LogRecord) -> str:
        data: dict[str, Any] = {
            "time": datetime.fromtimestamp(record.created, timezone.utc).isoformat(timespec="milliseconds"),
            "level": record.levelname,
            "logger": record.name,
            "message": record.getMessage(),
            "request_id": getattr(record, "request_id", None) or current_request_id(),
        }
        for key, value in record.__dict__.items():
            if key not in _STANDARD_ATTRS and key not in data and not key.startswith("_"):
                data[key] = value
        if record.exc_info:
            data["exception"] = self.formatException(record.exc_info)
        return json.dumps(data, ensure_ascii=False, default=str)


_handler: logging.Handler | None = None


def configure_logging(log_format: str = "text", level: str = "INFO") -> None:
    """Install (or replace) the app's root log handler. Safe to call more than once."""
    global _handler
    root = logging.getLogger()
    if _handler is not None:
        root.removeHandler(_handler)
    handler = logging.StreamHandler(sys.stdout)
    handler.addFilter(_RequestIdFilter())
    if log_format == "json":
        handler.setFormatter(JsonFormatter())
    else:
        handler.setFormatter(
            logging.Formatter("%(asctime)s %(levelname)s [%(request_id)s] %(name)s: %(message)s")
        )
    root.addHandler(handler)
    root.setLevel(getattr(logging, level.upper(), logging.INFO))
    _handler = handler


# ---------------------------------------------------------------------------- metrics

try:  # prometheus-client is a runtime dependency; the guard keeps old images importable.
    from prometheus_client import CollectorRegistry, Counter, Gauge, Histogram
    from prometheus_client import generate_latest as _generate_latest
    from prometheus_client.exposition import CONTENT_TYPE_LATEST

    REGISTRY: Any = CollectorRegistry()
    _REQUESTS = Counter(
        "vetmind_http_requests_total",
        "HTTP requests by route template and status class.",
        ["method", "route", "status"],
        registry=REGISTRY,
    )
    _LATENCY = Histogram(
        "vetmind_http_request_duration_seconds",
        "HTTP request duration by route template.",
        ["method", "route"],
        buckets=(0.01, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30, 60),
        registry=REGISTRY,
    )
    _ERRORS = Counter(
        "vetmind_unhandled_exceptions_total", "Requests that ended in an unhandled exception.", registry=REGISTRY
    )
    _INFO = Gauge("vetmind_build_info", "Running VetMind version.", ["version"], registry=REGISTRY)
    _INFO.labels(version=__version__).set(1)
    METRICS_CONTENT_TYPE = CONTENT_TYPE_LATEST
except ImportError:  # pragma: no cover - exercised only without the package
    REGISTRY = None
    METRICS_CONTENT_TYPE = "text/plain"


def metrics_available() -> bool:
    return REGISTRY is not None


def metrics_allowed(*, enabled: bool, deployment_mode: str, token: str | None) -> bool:
    """Serve /metrics? Never in protected mode without a scrape token."""
    if not enabled or REGISTRY is None:
        return False
    return deployment_mode != "protected" or bool(token)


def render_metrics() -> bytes:
    return _generate_latest(REGISTRY) if REGISTRY is not None else b""


def _route_label(scope: Scope) -> str:
    route = scope.get("route")
    path = getattr(route, "path", None)
    return str(path) if path else "unmatched"


def _status_class(status: int) -> str:
    return f"{status // 100}xx"


# ---------------------------------------------------------------------------- middleware


class RequestContextMiddleware:
    """Request ID, access log and metrics for every HTTP request (pure ASGI, so the ID is
    still set when the app's 500 handler runs)."""

    _QUIET_PATHS = frozenset({"/api/v1/health", "/metrics"})

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        incoming = None
        for name, value in scope.get("headers") or []:
            if name == b"x-request-id":
                incoming = value.decode("latin-1").strip()
                break
        request_id = incoming if incoming and _SAFE_ID.match(incoming) else uuid4().hex
        _request_id.set(request_id)
        status = 500
        start = perf_counter()

        async def send_with_id(message: Message) -> None:
            nonlocal status
            if message["type"] == "http.response.start":
                status = int(message["status"])
                MutableHeaders(scope=message)[REQUEST_ID_HEADER] = request_id
            await send(message)

        try:
            await self.app(scope, receive, send_with_id)
        except Exception:
            status = 500
            if REGISTRY is not None:
                _ERRORS.inc()
            raise
        finally:
            elapsed = perf_counter() - start
            method = scope.get("method", "")
            route = _route_label(scope)
            if REGISTRY is not None:
                _REQUESTS.labels(method=method, route=route, status=_status_class(status)).inc()
                _LATENCY.labels(method=method, route=route).observe(elapsed)
            path = scope.get("path", "")
            level = logging.DEBUG if path in self._QUIET_PATHS and status < 400 else logging.INFO
            # Path only: query strings can carry tokens (report view links, password resets).
            _access_log.log(
                level,
                "%s %s %s %.0fms",
                method,
                path,
                status,
                elapsed * 1000,
                extra={
                    "method": method,
                    "path": path,
                    "route": route,
                    "status": status,
                    "duration_ms": round(elapsed * 1000, 1),
                },
            )


def log_unhandled(exc: BaseException) -> None:
    _error_log.error("Unhandled error: %s", type(exc).__name__, exc_info=(type(exc), exc, exc.__traceback__))


# ---------------------------------------------------------------------------- sentry

_SENSITIVE_HEADERS = {"authorization", "cookie", "set-cookie", "x-api-key", "proxy-authorization"}
_sentry_started = False


def _scrub_event(event: dict[str, Any], _hint: dict[str, Any] | None = None) -> dict[str, Any]:
    request = event.get("request")
    if isinstance(request, dict):
        request.pop("data", None)
        request.pop("cookies", None)
        request.pop("query_string", None)
        headers = request.get("headers")
        if isinstance(headers, dict):
            request["headers"] = {k: v for k, v in headers.items() if k.lower() not in _SENSITIVE_HEADERS}
    event.pop("user", None)
    request_id = current_request_id()
    if request_id:
        event.setdefault("tags", {})["request_id"] = request_id
    return event


def init_sentry(dsn: str | None, *, environment: str, traces_sample_rate: float = 0.0) -> bool:
    """Start Sentry once per process when a DSN is configured. Returns whether it runs."""
    global _sentry_started
    if not dsn:
        return False
    if _sentry_started:
        return True
    try:
        import sentry_sdk
    except ImportError:
        logging.getLogger(__name__).warning("VETMIND_SENTRY_DSN is set but sentry-sdk is not installed.")
        return False
    sentry_sdk.init(
        dsn=dsn,
        environment=environment,
        release=f"vetmind@{__version__}",
        # sentry-sdk 3: what integrations may collect. Nothing that can hold patient data or
        # tokens: no user info, cookies, bodies, query strings, local variables or LLM text.
        data_collection={
            "user_info": False,
            "cookies": {"mode": "off"},
            "http_bodies": [],
            "url_query_params": {"mode": "off"},
            "http_headers": {"request": {"mode": "denylist", "terms": sorted(_SENSITIVE_HEADERS)}},
            "stack_frame_variables": False,
            "database_query_data": False,
            "gen_ai": {"inputs": False, "outputs": False},
        },
        max_request_body_size="never",
        traces_sample_rate=traces_sample_rate,
        before_send=_scrub_event,
    )
    _sentry_started = True
    return True
