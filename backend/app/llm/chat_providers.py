"""Real LLM providers: OpenAI-compatible Chat Completions and Anthropic Messages.

"OpenAI-compatible" covers OpenAI itself plus self-hosted servers that speak the same
API (vLLM, Ollama, LM Studio) and gateways such as OpenRouter or Groq.

Both providers share one prompt (``app.llm.prompts``) and one output parser
(``app.llm.structured_output``), so drafts are comparable across vendors.
No network I/O at construction; POSTs are never retried (see ``app.http_policy``).
"""

from __future__ import annotations

import json
import logging
import time
from typing import Any

import httpx

from app.http_policy import llm_http_policy
from app.llm.differential_gate import actionable_findings
from app.llm.grounding import uncited_claims
from app.llm.interfaces import (
    LLMConfigError,
    LLMErrorKind,
    LLMGenerationInput,
    LLMMalformedResponseError,
    LLMProviderError,
    LLMRequest,
    LLMResponse,
    LLMTimeoutError,
    LLMUnavailableError,
)
from app.llm.prompts import (
    PROMPT_VERSION,
    PROMPT_VERSIONS,
    CitationAliases,
    build_aliases,
    build_differentials_system_prompt,
    build_differentials_user_prompt,
    build_repair_prompt,
    build_system_prompt,
    build_user_prompt,
    is_two_step,
    wants_differentials,
)
from app.llm.structured_output import (
    DIFFERENTIALS_JSON_SCHEMA,
    SECTION_KEYS,
    ReportWire,
    build_draft_report,
    extract_markers,
    parse_differentials_payload,
    parse_report_payload,
    report_json_schema,
    viewer_details,
)
from app.llm.usage import budget_refusal, record_call, tokens_from_body
from app.llm.verifier import (
    VERDICTS_JSON_SCHEMA,
    build_verifier_system_prompt,
    build_verifier_user_prompt,
    collect_claims,
    parse_verdicts,
)
from app.schemas.enums import ModelExecutionStatus
from app.schemas.report import DraftReport
from app.security.model_endpoint import ModelEndpointBlocked, check_model_endpoint, client_options

OPENAI_DEFAULT_BASE_URL = "https://api.openai.com/v1"
OLLAMA_DEFAULT_BASE_URL = "http://localhost:11434/v1"
GEMINI_DEFAULT_BASE_URL = "https://generativelanguage.googleapis.com/v1beta/openai/"
ANTHROPIC_DEFAULT_BASE_URL = "https://api.anthropic.com/v1"
ANTHROPIC_DEFAULT_MODEL = "claude-sonnet-5-5"
ANTHROPIC_API_VERSION = "2023-06-01"

JSON_MODES = ("schema", "object", "none")
REPORT_TOOL_NAME = "submit_draft_report"
DIFFERENTIALS_TOOL_NAME = "submit_differentials"
VERDICTS_TOOL_NAME = "submit_verdicts"
MAX_REPAIR_SENTENCES = 5


def _error_detail(res: httpx.Response) -> str:
    """Vendor error message without echoing request content or credentials."""
    try:
        body = res.json()
    except ValueError:
        return ""
    err = body.get("error") if isinstance(body, dict) else None
    msg = err.get("message") if isinstance(err, dict) else err
    return f": {str(msg)[:200]}" if msg else ""


_log = logging.getLogger(__name__)


def estimate_prompt_tokens(*parts: str) -> int:
    """Rough token count: ~3 characters per token for Turkish/English clinical text."""
    return sum(len(p or "") for p in parts) // 3 + 16


class _ChatProviderBase:
    provider_id: str
    model_id: str
    model_version: str

    def __init__(
        self,
        *,
        model_id: str,
        base_url: str,
        api_key: str | None = None,
        provider_id: str,
        model_version: str | None = None,
        timeout_s: float = 60.0,
        language: str = "tr",
        temperature: float | None = 0.2,
        max_tokens: int = 2048,
        prompt_version: str = PROMPT_VERSION,
        verify: bool = False,
        verifier_model_id: str | None = None,
        fallback_model_ids: tuple[str, ...] | list[str] | None = None,
        transport: httpx.BaseTransport | None = None,
    ) -> None:
        if prompt_version not in PROMPT_VERSIONS:
            raise LLMConfigError(f"Unknown prompt version {prompt_version!r}. Allowed: {', '.join(PROMPT_VERSIONS)}.")
        self.provider_id = provider_id
        self.model_id = model_id
        self.model_version = model_version or model_id
        self._base_url = base_url.rstrip("/")
        self._api_key = api_key
        self._timeout_s = timeout_s
        self._language = language
        self._temperature = temperature
        self._max_tokens = max_tokens
        self._prompt_version = prompt_version
        self._verify = verify
        # A different judge model on the same endpoint is allowed (and usually better).
        self._verifier_model = (verifier_model_id or "").strip() or model_id
        self._schema = report_json_schema(wants_differentials(prompt_version))
        self._transport = transport
        # Alternate model ids tried after primary is overloaded (503/429).
        seen: list[str] = []
        for mid in (model_id, *(fallback_model_ids or ())):
            text = str(mid or "").strip()
            if text and text not in seen:
                seen.append(text)
        self._model_candidates = tuple(seen)

    def generate(self, request: LLMRequest) -> LLMResponse:
        gen = request.generation
        language = (gen.language or self._language or "tr").strip().lower() or self._language
        if language not in {"tr", "en"}:
            language = self._language
        aliases = build_aliases(gen)
        user = build_user_prompt(gen, aliases, instructions=request.instructions, revision=request.revision)
        if is_two_step(self._prompt_version):
            wire, raw_text, steps = self._two_step(gen, aliases, user, language=language)
        else:
            system = build_system_prompt(language, self._prompt_version)
            payload, raw_text = self._complete(system, user, self._schema)
            wire = parse_report_payload(payload)
            if not wants_differentials(self._prompt_version):
                wire.differentials = []
            steps = ["draft"]
        report = build_draft_report(
            wire,
            request,
            aliases,
            provider_id=self.provider_id,
            model_id=self.model_id,
            model_version=self.model_version,
            prompt_version=self._prompt_version,
            language=language,
            pipeline_steps=steps,
        )
        if self._verify:
            self._verify_report(report, gen, aliases)
        return LLMResponse(
            provider_id=self.provider_id,
            model_id=self.model_id,
            model_version=self.model_version,
            report=report,
            raw_text=raw_text,
        )

    def _two_step(
        self,
        gen: LLMGenerationInput,
        aliases: CitationAliases,
        user: str,
        *,
        language: str | None = None,
    ) -> tuple[ReportWire, str, list[str]]:
        """v4: text sections → one targeted repair if needed → differentials in their own call.

        Only the first call may fail the draft. Repair and differentials are best-effort:
        on any provider error the draft keeps what it already has.
        """
        lang = language or self._language
        system = build_system_prompt(lang, self._prompt_version)
        text_schema = report_json_schema(with_differentials=False)
        payload, raw = self._complete(system, user, text_schema)
        wire = parse_report_payload(payload)
        wire.differentials = []
        raws, steps = [raw], ["draft"]

        problems = self._draft_problems(wire, aliases)
        if problems:
            draft_json = json.dumps({k: getattr(wire, k) for k in SECTION_KEYS}, ensure_ascii=False)
            try:
                fixed_payload, fixed_raw = self._complete(
                    system, build_repair_prompt(user, draft_json, problems), text_schema
                )
                fixed = parse_report_payload(fixed_payload)
                raws.append(f"--- repair ---\n{fixed_raw}")
                steps.append("repair")
                if len(self._draft_problems(fixed, aliases)) < len(problems):
                    fixed.differentials = []
                    wire = fixed
                    steps.append("repair_applied")
            except LLMProviderError:
                steps.append("repair_failed")

        no_findings = (
            gen.no_findings_returned
            or not gen.findings
            or gen.execution_status in {ModelExecutionStatus.FAILED, ModelExecutionStatus.UNSUPPORTED}
        )
        if not no_findings and not actionable_findings(gen.findings):
            # Only technique / descriptive-anatomy notes: nothing to rank, skip the call.
            steps.append("differentials_skipped_no_actionable_findings")
        elif not no_findings:
            try:
                diff_payload, diff_raw = self._complete(
                    build_differentials_system_prompt(lang),
                    build_differentials_user_prompt(user, wire.findings or "(boş)", wire.impression or "(boş)"),
                    DIFFERENTIALS_JSON_SCHEMA,
                    tool_name=DIFFERENTIALS_TOOL_NAME,
                )
                wire.differentials = parse_differentials_payload(diff_payload)
                raws.append(f"--- differentials ---\n{diff_raw}")
                steps.append("differentials")
            except LLMProviderError:
                steps.append("differentials_failed")
        return wire, "\n".join(raws), steps

    def _verify_report(self, report: DraftReport, gen: LLMGenerationInput, aliases: CitationAliases) -> None:
        """Best-effort judge pass; on any provider error the draft stays unverified."""
        claims = collect_claims(report)
        if not claims:
            return
        lang = (gen.language or self._language or "tr").strip().lower() or self._language
        try:
            payload, _ = self._complete(
                build_verifier_system_prompt(lang),
                build_verifier_user_prompt(claims, gen, aliases),
                VERDICTS_JSON_SCHEMA,
                tool_name=VERDICTS_TOOL_NAME,
                model=self._verifier_model,
            )
            report.verification = parse_verdicts(payload, claims, verifier_model=self._verifier_model)
            report.generation.pipeline_steps.append("verify")
        except LLMProviderError:
            report.generation.pipeline_steps.append("verify_failed")

    @staticmethod
    def _draft_problems(wire: ReportWire, aliases: CitationAliases) -> list[str]:
        """Concrete, fixable problems in the text sections, phrased for the repair prompt."""
        problems: list[str] = []
        for key in ("findings", "impression"):
            text = getattr(wire, key)
            if not text:
                problems.append(f'The "{key}" section is empty. Write it, with citation markers.')
                continue
            if not aliases.findings:
                continue  # nothing to cite: "no findings" statements are not repairable claims
            for sentence in uncited_claims(text)[:MAX_REPAIR_SENTENCES]:
                problems.append(f'In "{key}", end this sentence with a citation marker: "{sentence[:160]}"')
        for key in SECTION_KEYS:
            for line in viewer_details(getattr(wire, key))[:MAX_REPAIR_SENTENCES]:
                problems.append(
                    f'In "{key}", remove the image position (series, instance, frame, bbox) and keep the rest: "{line[:160]}"'
                )
        known = aliases.as_map()
        unknown = list(dict.fromkeys(
            m for k in SECTION_KEYS for m in extract_markers(getattr(wire, k)) if m not in known
        ))
        if unknown:
            problems.append(f"These markers do not exist; remove or replace them: {', '.join(unknown)}")
        return problems

    def complete_json(self, system: str, user: str, schema: dict[str, Any], *, tool_name: str) -> dict[str, Any]:
        """One schema-shaped completion for callers other than report generation
        (e.g. the metadata classifier). Raises LLMProviderError subclasses on failure."""
        payload, _ = self._complete(system, user, schema, tool_name=tool_name)
        if isinstance(payload, dict):
            return payload
        text = payload.strip()
        if text.startswith("```"):
            text = text.strip("`")
            text = text[text.find("{") :]
        try:
            parsed = json.loads(text)
        except ValueError as exc:
            raise LLMMalformedResponseError("LLM output is not valid JSON.") from exc
        if not isinstance(parsed, dict):
            raise LLMMalformedResponseError("LLM output JSON must be an object.")
        return parsed

    def _complete(
        self,
        system: str,
        user: str,
        schema: dict[str, Any],
        *,
        tool_name: str = REPORT_TOOL_NAME,
        model: str | None = None,
    ) -> tuple[str | dict[str, Any], str]:
        """Return (payload for the parser, raw text kept for audit)."""
        raise NotImplementedError

    def _retry_sleep(self, seconds: float) -> None:
        # Injected mock transports are unit tests — do not burn wall time on backoff.
        if self._transport is not None:
            return
        time.sleep(seconds)

    def _post(self, url: str, payload: dict[str, Any], headers: dict[str, str]) -> dict[str, Any]:
        """POST and add one record (tokens, time, ok) to the usage ledger for the admin page."""
        refusal = budget_refusal()
        if refusal is not None:
            raise LLMUnavailableError(refusal)  # nothing is sent once today's budget is spent
        started = time.monotonic()
        body: dict[str, Any] | None = None
        try:
            body = self._post_raw(url, payload, headers)
            return body
        finally:
            inp, out = tokens_from_body(body)
            record_call(
                kind="report",
                provider=self.provider_id,
                model=str(payload.get("model") or self.model_id),
                input_tokens=inp,
                output_tokens=out,
                duration_ms=int((time.monotonic() - started) * 1000),
                ok=body is not None,
            )

    def _post_raw(self, url: str, payload: dict[str, Any], headers: dict[str, str]) -> dict[str, Any]:
        """POST with short retries on transient overload (429/503) and one on a 500, then typed errors."""
        policy = llm_http_policy(self._timeout_s)
        timeout = httpx.Timeout(policy.timeout_s, connect=min(5.0, policy.timeout_s))
        options: dict[str, Any] = {}
        if self._transport is None:  # an injected transport never leaves the process (unit tests)
            try:
                route = check_model_endpoint(
                    self._base_url, str(payload.get("model") or self.model_id), provider=self.provider_id
                )
            except ModelEndpointBlocked as exc:
                raise LLMConfigError(str(exc)) from exc
            options = client_options(route.stays_inside)
        res: httpx.Response | None = None
        last_http: Exception | None = None
        attempts = 3 if self._transport is None else 1
        for attempt in range(attempts):
            try:
                with httpx.Client(timeout=timeout, transport=self._transport, **options) as client:
                    res = client.post(url, json=payload, headers=headers)
            except httpx.TimeoutException as exc:
                raise LLMTimeoutError(f"LLM provider timed out after {policy.timeout_s}s.") from exc
            except httpx.HTTPError as exc:
                last_http = exc
                if attempt >= attempts - 1:
                    raise LLMUnavailableError(
                        f"LLM provider unavailable: {type(exc).__name__}"
                    ) from exc
                self._retry_sleep(1.5 * (attempt + 1))
                continue

            if res.status_code in (429, 503) and attempt < attempts - 1:
                self._retry_sleep(2.0 * (attempt + 1))
                continue
            # A local model server can crash once while it loads the model, and is back seconds later.
            if res.status_code == 500 and attempt == 0 and attempts > 1:
                self._retry_sleep(3.0)
                continue
            break

        if res is None:
            raise LLMUnavailableError(f"LLM provider unavailable: {last_http}")

        if res.status_code in (401, 403):
            raise LLMConfigError(
                f"LLM provider rejected the credentials (HTTP {res.status_code}). "
                "Check VETMIND_LLM_API_KEY."
            )
        if res.status_code == 429:
            raise LLMUnavailableError(
                f"LLM provider rate limit reached (HTTP 429){_error_detail(res)}."
            )
        if res.status_code >= 500:
            raise LLMUnavailableError(f"LLM provider returned HTTP {res.status_code}.")
        if res.status_code >= 400:
            raise LLMProviderError(
                f"LLM provider returned HTTP {res.status_code}{_error_detail(res)}",
                kind=LLMErrorKind.UNAVAILABLE,
            )
        try:
            body = res.json()
        except ValueError as exc:
            raise LLMMalformedResponseError("LLM provider response is not JSON.") from exc
        if not isinstance(body, dict):
            raise LLMMalformedResponseError("LLM provider response JSON must be an object.")
        return body


class OpenAICompatibleProvider(_ChatProviderBase):
    """POST {base_url}/chat/completions with JSON output enforcement."""

    def __init__(
        self,
        *,
        json_mode: str = "schema",
        context_tokens: int = 0,
        reasoning_effort: str | None = None,
        **kwargs: Any,
    ) -> None:
        kwargs.setdefault("provider_id", "openai-compatible")
        self._reasoning_effort = reasoning_effort
        self._context_tokens = max(0, int(context_tokens or 0))
        # Set after each call: None, "too_long" (estimate does not fit) or "truncated" (server cut it).
        self.last_context_warning: str | None = None
        kwargs.setdefault("base_url", OPENAI_DEFAULT_BASE_URL)
        super().__init__(**kwargs)
        if json_mode not in JSON_MODES:
            raise LLMConfigError(f"llm_json_mode must be one of {', '.join(JSON_MODES)}.")
        self._json_mode = json_mode

    def _complete(
        self,
        system: str,
        user: str,
        schema: dict[str, Any],
        *,
        tool_name: str = REPORT_TOOL_NAME,
        model: str | None = None,
    ) -> tuple[str | dict[str, Any], str]:
        payload: dict[str, Any] = {
            "model": model or self.model_id,
            "messages": [
                {"role": "system", "content": system},
                {"role": "user", "content": user},
            ],
            "max_tokens": self._max_tokens,
        }
        if self._reasoning_effort:
            payload["reasoning_effort"] = self._reasoning_effort
        if self._temperature is not None:
            payload["temperature"] = self._temperature
        if self._json_mode == "schema":
            payload["response_format"] = {
                "type": "json_schema",
                "json_schema": {"name": tool_name, "strict": True, "schema": schema},
            }
        elif self._json_mode == "object":
            payload["response_format"] = {"type": "json_object"}

        headers = {"Content-Type": "application/json"}
        if self._api_key:
            headers["Authorization"] = f"Bearer {self._api_key}"

        # Prefer an explicit model override (verifier), else walk the fallback chain on 503/429.
        candidates = (
            (model,)
            if model
            else (self._model_candidates or (self.model_id,))
        )
        estimated = estimate_prompt_tokens(system, user)
        self.last_context_warning = None
        if self._context_tokens and estimated + self._max_tokens > self._context_tokens:
            self.last_context_warning = "too_long"
            _log.warning(
                "LLM prompt ~%d tokens + %d output > context window %d: the server may drop the start "
                "of the prompt (Ollama: raise OLLAMA_CONTEXT_LENGTH, then VETMIND_LLM_CONTEXT_TOKENS).",
                estimated, self._max_tokens, self._context_tokens,
            )
        last_unavailable: LLMUnavailableError | None = None
        body: dict[str, Any] | None = None
        for mid in candidates:
            payload["model"] = mid
            try:
                body = self._post(f"{self._base_url}/chat/completions", payload, headers)
                break
            except LLMUnavailableError as exc:
                last_unavailable = exc
                # Capacity / rate-limit: try the next Gemini variant. Auth/config errors raise elsewhere.
                if "HTTP 503" not in str(exc) and "HTTP 429" not in str(exc):
                    raise
                continue
        if body is None:
            raise last_unavailable or LLMUnavailableError("LLM provider unavailable.")

        prompt_tokens = (body.get("usage") or {}).get("prompt_tokens") if isinstance(body, dict) else None
        if self._context_tokens and isinstance(prompt_tokens, int) and prompt_tokens < estimated * 0.6:
            # The server counted far fewer tokens than we sent: it cut the prompt (Ollama does this silently).
            self.last_context_warning = "truncated"
            _log.warning(
                "LLM server read %d prompt tokens, ~%d were sent: the prompt was truncated "
                "(context window %d).", prompt_tokens, estimated, self._context_tokens,
            )
        choice, content = _first_choice(body)
        bigger = _larger_output_budget(payload["max_tokens"], estimated, self._context_tokens)
        if choice.get("finish_reason") == "length" and bigger:
            # Long layouts (spine MR: every disc level) can outgrow the default budget; one retry
            # with more room beats failing the whole analysis.
            _log.warning(
                "LLM output cut off at %d tokens; retrying once with %d.", payload["max_tokens"], bigger
            )
            payload["max_tokens"] = bigger
            choice, content = _first_choice(self._post(f"{self._base_url}/chat/completions", payload, headers))
        if choice.get("finish_reason") == "length":
            raise LLMMalformedResponseError(
                f"LLM output was cut off (finish_reason=length) at {payload['max_tokens']} tokens. "
                "Increase VETMIND_LLM_MAX_TOKENS (and the context window)."
            )
        if not isinstance(content, str) or not content.strip():
            raise LLMMalformedResponseError("Chat completion returned empty content (refusal?).")
        return content, content


MAX_OUTPUT_RETRY_TOKENS = 8192


def _first_choice(body: Any) -> tuple[dict[str, Any], Any]:
    try:
        choice = body["choices"][0]
        return choice, choice["message"].get("content")
    except (KeyError, IndexError, TypeError, AttributeError) as exc:
        raise LLMMalformedResponseError("Chat completion has no choices[0].message.") from exc


def _larger_output_budget(current: int, prompt_tokens: int, context_tokens: int | None) -> int | None:
    """Doubled output budget for one retry after a cut-off, or None when there is no room.

    Capped at MAX_OUTPUT_RETRY_TOKENS and, when the context window is known, at what is left
    of it after the prompt (a bigger budget would make the server drop the prompt's start)."""
    bigger = min(current * 2, MAX_OUTPUT_RETRY_TOKENS)
    if context_tokens:
        bigger = min(bigger, context_tokens - prompt_tokens)
    return bigger if bigger > current else None


class AnthropicProvider(_ChatProviderBase):
    """POST {base_url}/messages, forcing a tool call so the output is schema-shaped."""

    def __init__(self, **kwargs: Any) -> None:
        kwargs.setdefault("provider_id", "anthropic")
        kwargs.setdefault("base_url", ANTHROPIC_DEFAULT_BASE_URL)
        kwargs.setdefault("model_id", ANTHROPIC_DEFAULT_MODEL)
        super().__init__(**kwargs)

    def _complete(
        self,
        system: str,
        user: str,
        schema: dict[str, Any],
        *,
        tool_name: str = REPORT_TOOL_NAME,
        model: str | None = None,
    ) -> tuple[str | dict[str, Any], str]:
        payload: dict[str, Any] = {
            "model": model or self.model_id,
            "max_tokens": self._max_tokens,
            "system": system,
            "messages": [{"role": "user", "content": user}],
            "tools": [
                {
                    "name": tool_name,
                    "description": "Submit the structured veterinary imaging draft output.",
                    "input_schema": schema,
                }
            ],
            "tool_choice": {"type": "tool", "name": tool_name},
        }
        if self._temperature is not None:
            payload["temperature"] = self._temperature
        headers = {
            "Content-Type": "application/json",
            "anthropic-version": ANTHROPIC_API_VERSION,
        }
        if self._api_key:
            headers["x-api-key"] = self._api_key
        body = self._post(f"{self._base_url}/messages", payload, headers)

        if body.get("stop_reason") == "max_tokens":
            raise LLMMalformedResponseError(
                "LLM output was cut off (stop_reason=max_tokens). Increase VETMIND_LLM_MAX_TOKENS."
            )
        blocks = body.get("content")
        if not isinstance(blocks, list):
            raise LLMMalformedResponseError("Anthropic response has no content blocks.")
        for block in blocks:
            if isinstance(block, dict) and block.get("type") == "tool_use" and block.get("name") == tool_name:
                tool_input = block.get("input")
                if not isinstance(tool_input, dict):
                    break
                return tool_input, json.dumps(tool_input, ensure_ascii=False)
        # Some gateways ignore tool_choice; fall back to parsing a text block.
        text = "".join(
            b.get("text", "") for b in blocks if isinstance(b, dict) and b.get("type") == "text"
        )
        if text.strip():
            return text, text
        raise LLMMalformedResponseError("Anthropic response contains no report tool call.")
