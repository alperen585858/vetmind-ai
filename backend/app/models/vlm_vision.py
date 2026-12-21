"""OpenAI-compatible multimodal VLM Vision adapter (Gemini / GPT-4o / etc.).

Sends real DICOM/document image bytes to a chat-completions endpoint that accepts
``image_url`` parts. Not a trained veterinary model — outputs are decision-support
only and may be wrong. Failures raise ImagingAdapterError (no silent mock fallback).

Each finding is grounded to an IMG-# catalog entry (series / SOP / instance / frame,
optional bbox) so a radiologist can verify the claim on the same pixels.
"""

from __future__ import annotations

import base64
import hashlib
import json
import logging
import re
import threading
import time
from pathlib import Path
from typing import Any, Callable

import httpx

from app.http_policy import vision_http_policy
from app.imaging.analysis_limitations import (
    MISSING_PREFIX,
    context_gaps,
    incomplete_analysis_note,
    sampling_limitation,
    sequence_limitations,
    sequence_summary_lines,
)
from app.imaging.burned_in_text import REASON_TR, endpoint_is_local
from app.imaging.display_png import (
    maybe_image_bytes,
)
from app.imaging.header_checks import header_safety_notes
from app.imaging.systematic_checklist import (
    checklist_prompt,
    merge_systematic_review,
    parse_systematic_review,
)
from app.llm import quota_status
from app.llm.chat_providers import GEMINI_DEFAULT_BASE_URL, OPENAI_DEFAULT_BASE_URL
from app.llm.usage import budget_refusal, record_call, tokens_from_body
from app.models.interfaces import ImagingAdapterError, ImagingModel
from app.models.model_input_builder import require_model_input
from app.models.reading_trace import ReadingTraceBuilder, SliceLink
from app.models.study_inventory import build_study_inventory
from app.models.vlm_batch_planner import plan_visual_analysis
from app.models.vlm_findings_mapper import VlmFindingsMapperMixin
from app.models.vlm_grounding import (
    SentFrame,
    catalog_metadata,
    format_image_catalog,
    study_inventory_metadata,
)
from app.models.vlm_image_collection import VlmImageCollectionMixin
from app.models.vlm_parsing import (  # noqa: F401  (re-exported)
    _STATUS_UNCERTAINTY_RANK,
    _VALID_FINDING_STATUS,
    _VLM_MAX_EDGE,
    VlmUnreadableAnswerError,
    _dedupe_findings,
    _dicom_frame_count,
    _extract_json_object,
    _ImageCandidate,
    _looks_like_dicom,
    _mime_for,
    _normalize_vlm_code,
    _png_size,
    _review_locus,
)
from app.models.vlm_prompt import (  # noqa: F401  (re-exported)
    _SYSTEM_PROMPT,
    VLM_PROMPT_ID,
    VLM_PROMPT_VERSION,
    region_guide,
)
from app.models.vlm_result_cache import VlmBatchResultCache, batch_cache_key
from app.models.vlm_review_findings import findings_from_suspected_review, split_technique_findings
from app.schemas.analysis_coverage import SeriesCoverage
from app.schemas.case import CaseRecord
from app.schemas.enums import ModelExecutionStatus, SourceKind
from app.schemas.findings import Finding, StructuredFindings, StudyInfo
from app.schemas.reading_trace import BatchError, ReadingTrace
from app.security.model_endpoint import ModelEndpointBlocked, ModelRoute, check_model_endpoint, client_options
from app.storage.quarantine import QuarantineStore

_log = logging.getLogger(__name__)

# Waits between retries when the provider says it is busy (503) or rate-limited (429).
_BUSY_BACKOFF_S: tuple[float, ...] = (5.0, 15.0, 30.0)
_ZERO_QUOTA = re.compile(r"limit:\s*0\b")


def _quota_is_zero(text: str | None) -> bool:
    """Gemini free tier answers 429 with "limit: 0" for models the plan does not include."""
    return bool(_ZERO_QUOTA.search(text or ""))


_RETRY_DELAY = re.compile(r'"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"')
# A wait longer than this is a spent daily quota, not a busy minute: retrying cannot help.
_QUOTA_WAIT_LIMIT_S = 300.0


class VlmQuotaExhaustedError(ImagingAdapterError):
    """The provider refuses this model until its quota resets (daily limit, or none on the plan)."""


def _quota_exhausted(response: httpx.Response) -> bool:
    if response.status_code != 429:
        return False
    text = response.text or ""
    if _quota_is_zero(text) or "PerDay" in text:
        return True
    m = _RETRY_DELAY.search(text)
    return m is not None and float(m.group(1)) > _QUOTA_WAIT_LIMIT_S


def _quota_wait_s(response: httpx.Response) -> float | None:
    m = _RETRY_DELAY.search(response.text or "")
    return float(m.group(1)) if m else None


def _retry_after_s(response: httpx.Response) -> float | None:
    raw = (response.headers.get("retry-after") or "").strip()
    try:
        value = float(raw)
    except ValueError:
        return None
    return min(value, 60.0) if value > 0 else None


def _error_class(exc: ImagingAdapterError) -> BatchError:
    if isinstance(exc, VlmQuotaExhaustedError):
        return "quota"
    if isinstance(exc, VlmUnreadableAnswerError):
        return "unreadable_answer"
    return "timeout" if "timed out" in str(exc) else "other"


class OpenAiCompatibleVlmVisionModel(VlmImageCollectionMixin, VlmFindingsMapperMixin):
    """Vision adapter that POSTs study images to an OpenAI-compatible multimodal chat API."""

    @property
    def progress_callback(self) -> Callable[[dict[str, Any]], None] | None:
        """Orchestrator hook streaming batch progress onto the current thread's job."""
        return getattr(self._tls, "progress_callback", None)

    @progress_callback.setter
    def progress_callback(self, value: Callable[[dict[str, Any]], None] | None) -> None:
        self._tls.progress_callback = value

    @property
    def reading_trace(self) -> ReadingTrace | None:
        """What the last analysis on this thread sent and got back; also after one that failed."""
        builder = getattr(self._tls, "trace", None)
        return builder.build() if builder is not None else None

    @property
    def _last_inventory(self) -> dict[str, str]:
        return getattr(self._tls, "last_inventory", {})

    @_last_inventory.setter
    def _last_inventory(self, value: dict[str, str]) -> None:
        self._tls.last_inventory = value

    def __init__(
        self,
        *,
        model_id: str,
        chat_model_id: str,
        base_url: str,
        api_key: str | None,
        quarantine: QuarantineStore,
        timeout_s: float = 120.0,
        version: str = "0.1.0-vlm",
        max_images: int = 6,
        max_total_frames: int | None = None,
        include_localizers: bool = False,
        language: str = "tr",
        cache_root: Path | str | None = None,
        retry_cooldown_s: float = 60.0,
        fallback_chat_model_ids: tuple[str, ...] | list[str] = (),
        reasoning_effort: str | None = None,
        provider: str = "",
    ) -> None:
        self.model_id = model_id
        self._reasoning_effort = reasoning_effort
        self._provider = (provider or "").strip().lower() or (
            "gemini" if "generativelanguage" in base_url else "openai-compatible"
        )
        # Before an analysis has run, the version names the configured model and prompt; during and
        # after one it names the model that actually answered (see ``version``).
        self._configured_version = (
            version if version != "0.1.0-vlm" else self._identity(chat_model_id, None)
        )
        self._chat_model_id = chat_model_id
        self._base_url = base_url.rstrip("/")
        # Privacy: frames that may carry burned-in text never go to an endpoint off this machine.
        self._gate_external = not endpoint_is_local(self._base_url)
        self._api_key = api_key
        self._quarantine = quarantine
        self._timeout_s = float(timeout_s)
        self._max_images = max(1, min(int(max_images), 12))
        # Total visual budget across batches (default = at least one full batch).
        total = int(max_total_frames) if max_total_frames is not None else max(self._max_images, 64)
        self._max_total_frames = max(self._max_images, min(total, 1000))
        self._include_localizers = bool(include_localizers)
        self._retry_cooldown_s = max(0.0, float(retry_cooldown_s))
        self._fallback_chat_model_ids = tuple(
            m for m in dict.fromkeys(x.strip() for x in fallback_chat_model_ids) if m and m != chat_model_id
        )
        self._language = (language or "tr").strip().lower() or "tr"
        # One adapter serves every analysis thread: per-run state lives in thread-local storage so
        # two cases analysed at once never see each other's inventory or progress callback.
        self._tls = threading.local()
        cache_path = Path(cache_root) if cache_root else (Path(quarantine.root) / "_vlm_batch_cache")
        self._batch_cache = VlmBatchResultCache(cache_path)

    @property
    def version(self) -> str:
        """Model that answered, its digest, prompt version and provider. Two different models
        (Qwen, MedGemma) or an updated model under the same tag never share a version."""
        return getattr(self._tls, "version", None) or self._configured_version

    @version.setter
    def version(self, value: str) -> None:
        self._configured_version = value

    def _identity(self, model: str, route: ModelRoute | None) -> str:
        name = model
        if route is not None and route.digest:
            name = f"{model}@{route.digest[:12]}"
        return f"{name}|{VLM_PROMPT_ID}|{self._provider}"

    def _route(self, model: str) -> ModelRoute:
        """Checked before every request; nothing is sent when the route cannot be confirmed."""
        try:
            route = check_model_endpoint(self._base_url, model, provider=self._provider, images=True)
        except ModelEndpointBlocked as exc:
            raise ImagingAdapterError(str(exc)) from exc
        known = getattr(self._tls, "routes", {}).get(model)
        if known is not None and known.digest != route.digest:
            # The model under this name changed during the analysis: its answers would mix.
            raise ImagingAdapterError(str(ModelEndpointBlocked("wrong_model", model)))
        return route

    def analyze(self, case: CaseRecord) -> StructuredFindings:
        """Stage A inventory → Stage B batched visual analysis → Stage C merge."""
        require_model_input(case)
        self._tls.text_held = {}
        self._tls.held_frames = set()
        self._tls.trace = None
        self._tls.version = None
        self._tls.routes = {}
        self._tls.reported = {}
        # Before any file is read: the primary model must have a confirmed route; a fallback
        # without one is dropped, never used.
        self._tls.routes[self._chat_model_id] = self._route(self._chat_model_id)
        route_warnings: list[str] = []
        usable_fallbacks: list[str] = []
        for fallback in self._fallback_chat_model_ids:
            try:
                self._tls.routes[fallback] = self._route(fallback)
                usable_fallbacks.append(fallback)
            except ImagingAdapterError as exc:
                route_warnings.append(f"Yedek model kullanılmayacak: {exc}")
        primary_route = self._tls.routes[self._chat_model_id]
        # Per thread: two analyses may run at once through this one adapter.
        self._tls.gate_external = not primary_route.stays_inside
        # Defence in depth behind the router's pixel gate (which also covers local models):
        # no frame goes to an outside endpoint for a case without imaging consent and source
        # permission, whoever calls the adapter.
        if self._tls.gate_external and not (
            case.imaging_analysis_consent_verified and case.imaging_source_permission_verified
        ):
            raise ImagingAdapterError(
                "VLM Vision: the case has no imaging analysis consent or source permission; "
                "no image was sent to the outside model."
            )
        inventory = build_study_inventory(case, self._quarantine)
        self._last_inventory = study_inventory_metadata(
            candidate_count=len({f.quarantine_rel for f in inventory.frames}),
            localizer_candidates=sum(1 for f in inventory.frames if f.is_localizer),
            non_localizer_candidates=sum(1 for f in inventory.frames if not f.is_localizer),
            dicom_instance_count=len(inventory.dicom_files),
        )
        if inventory.unreadable_ingests:
            # #357: never present an analysis of part of the study as if it saw all of it.
            route_warnings.append(
                f"{len(inventory.unreadable_ingests)} yüklemenin dosya listesi okunamadı; "
                "analiz bu yüklemelerin görüntüleri olmadan yapıldı."
            )
        if not inventory.frames:
            raise ImagingAdapterError(
                "VLM Vision: no decodable image frames in quarantine for this case."
                + (
                    f" File lists of {len(inventory.unreadable_ingests)} upload(s) could not be read."
                    if inventory.unreadable_ingests
                    else ""
                )
                + (
                    f" Skipped: {len(inventory.skipped)} undecodable/unsupported path(s)."
                    if inventory.skipped
                    else ""
                )
            )

        plan = plan_visual_analysis(
            inventory,
            max_total_frames=self._max_total_frames,
            per_batch_images=self._max_images,
            include_localizers=self._include_localizers,
            region=case.anatomical_region.value if case.anatomical_region else None,
        )
        if not plan.batches:
            raise ImagingAdapterError(
                "VLM Vision: inventory found frames but visual plan is empty."
            )

        trace = self._tls.trace = ReadingTraceBuilder(plan.batches)
        coverage = plan.coverage
        all_findings: list[Finding] = []
        all_warnings: list[str] = list(route_warnings)
        analyzed_keys: set[tuple] = set()
        series_analyzed_counts: dict[str, int] = {}
        series_decoded_counts: dict[str, int] = {}
        decode_attempted = 0
        decode_ok = 0
        batch_ok = 0
        batch_fail = 0
        cache_hits = 0
        last_mapped: StructuredFindings | None = None
        last_parsed: dict[str, Any] = {}
        all_sent: list[SentFrame] = []

        def _emit_progress(*, batch_i: int, analyzed_n: int) -> None:
            cb = self.progress_callback
            if cb is None:
                return
            series_done = sum(1 for n in series_analyzed_counts.values() if n > 0)
            target = (
                coverage.frames_detected
                if coverage.include_localizers
                else coverage.frames_detected_non_localizer
            )
            scope = "partial" if analyzed_n < target else ("full" if analyzed_n > 0 else "none")
            if analyzed_n <= 0:
                scope = "none"
            detail = (
                f"Görüntü analizi · parti {batch_i + 1}/{len(plan.batches)} · "
                f"tespit {target} · decode {decode_ok} · görsel {analyzed_n} · "
                f"seri {series_done}/{coverage.series_total}"
            )
            try:
                cb(
                    {
                        "vision_batch_index": batch_i,
                        "vision_batch_total": len(plan.batches),
                        "vision_frames_detected": target,
                        "vision_frames_decoded": decode_ok,
                        "vision_frames_analyzed": analyzed_n,
                        "vision_series_total": coverage.series_total,
                        "vision_series_done": series_done,
                        "vision_analysis_scope": scope,
                        "vision_detail": detail,
                    }
                )
            except Exception:
                _log.warning("_emit_progress: ignored error", exc_info=True)
                return

        _emit_progress(batch_i=0, analyzed_n=0)

        # Context that changes the answer (prompt text, species/breed/age/history) invalidates cache.
        from app.llm.gateway import compose_history

        history_text = compose_history(case)
        prompt_fp = "|".join(
            [
                VLM_PROMPT_VERSION,
                hashlib.sha256(_SYSTEM_PROMPT.encode("utf-8")).hexdigest()[:16],
                case.species.value,
                case.breed or "",
                str(case.patient_age_years),
                history_text,
            ]
        )
        review_batches: list = []

        # Provider overload (HTTP 503 "high demand") comes in bursts: batches that still fail after
        # their own retries get one more round after a cooldown instead of being dropped.
        pending = list(enumerate(plan.batches))
        deferred: list[tuple[int, Any]] = []
        # Model chain: when the primary's quota is spent, the rest of the study goes to the next model
        # (said in the warnings) instead of hours of retries against a closed quota.
        models = [self._chat_model_id, *usable_fallbacks]
        model_i = 0
        models_used: list[str] = []
        quota_out = False

        def call(sent: list[SentFrame], *, insist: bool, batch_i: int) -> dict[str, Any]:
            nonlocal model_i
            while True:
                model = models[model_i]
                try:
                    parsed = self._call_vlm(
                        case, sent, insist=insist, batch_index=batch_i,
                        batch_total=len(plan.batches), model=model,
                    )
                except VlmQuotaExhaustedError:
                    if model_i + 1 >= len(models):
                        raise
                    model_i += 1
                    all_warnings.append(
                        f"Görüntü analizi: '{model}' modelinin kotası doldu; kalan kesitler "
                        f"'{models[model_i]}' ile incelendi (görüntü yorumu daha sınırlı olabilir)."
                    )
                    continue
                if model not in models_used:
                    models_used.append(model)
                self._tls.version = self._identity(model, self._tls.routes.get(model))
                return parsed

        def key_for(frame_keys: list[str]) -> str:
            model = models[model_i]
            return batch_cache_key(
                case_id=case.case_id,
                # Digest included: a re-pulled model under the same tag gets fresh answers.
                chat_model_id=self._identity(model, self._tls.routes.get(model)),
                frame_keys=frame_keys,
                prompt_fingerprint=prompt_fp,
            )

        for round_i in range(2):
            if quota_out:
                break
            if round_i == 1:
                if not deferred:
                    break
                all_warnings.append(
                    f"{len(deferred)} parti yanıt vermedi; {self._retry_cooldown_s:g} sn sonra yeniden denendi."
                )
                time.sleep(self._retry_cooldown_s)
                pending, deferred = deferred, []
            for pos, (batch_i, batch_frames) in enumerate(pending):
                if quota_out:
                    break
                sent = self._decode_inventory_batch(batch_frames)
                trace.decoded(batch_i, sent, self._held_frames())
                if round_i == 0:
                    decode_attempted += len(batch_frames)
                    decode_ok += len(sent)
                    for fr in sent:
                        sk = fr.series_instance_uid or ""
                        series_decoded_counts[sk] = series_decoded_counts.get(sk, 0) + 1
                if not sent:
                    batch_fail += 1
                    if not self._text_held_counts():
                        all_warnings.append(f"Batch {batch_i + 1}/{len(plan.batches)}: decode produced 0 PNGs.")
                    _emit_progress(batch_i=batch_i, analyzed_n=len(analyzed_keys))
                    continue

                frame_keys = [
                    f"{s.sop_instance_uid or s.quarantine_rel}#f{s.frame_index}" for s in sent
                ]
                links: list[SliceLink] = []
                cache_key = key_for(frame_keys)
                cached = self._batch_cache.get(cache_key)
                try:
                    if cached is not None:
                        parsed = cached
                        cache_hits += 1
                        cached_model = models[model_i]
                        if cached_model not in models_used:
                            models_used.append(cached_model)
                        self._tls.version = self._identity(cached_model, self._tls.routes.get(cached_model))
                    else:
                        parsed = call(sent, insist=False, batch_i=batch_i)
                        cache_key = key_for(frame_keys)  # the model that answered
                        self._batch_cache.put(cache_key, parsed)
                    links = []
                    mapped = self._map_response(case, parsed, sent=sent, batch_index=batch_i, links=links)
                    # Retry only a reply that answered nothing: an empty findings[] with a filled
                    # systematic_review is a valid "no abnormality in these slices" answer.
                    if not mapped.findings and not parsed.get("systematic_review"):
                        parsed = call(sent, insist=True, batch_i=batch_i)
                        cache_key = key_for(frame_keys)
                        self._batch_cache.put(cache_key, parsed)
                        links = []
                        mapped = self._map_response(case, parsed, sent=sent, batch_index=batch_i, links=links)
                    last_parsed = parsed
                    last_mapped = mapped
                    batch_ok += 1
                except VlmQuotaExhaustedError as exc:
                    trace.failed(batch_i, "quota")
                    quota_out = True
                    left = len(pending) - pos + (len(deferred) if round_i == 0 else 0)
                    batch_fail += left
                    all_warnings.append(
                        f"Görüntü analizi durduruldu: {exc} İncelenmeyen {left} parti için yeni istek gönderilmedi."
                    )
                    _emit_progress(batch_i=batch_i, analyzed_n=len(analyzed_keys))
                    break
                except ImagingAdapterError as exc:
                    trace.failed(batch_i, _error_class(exc))
                    all_warnings.append(f"Batch {batch_i + 1}/{len(plan.batches)} failed: {exc}")
                    # One retry for transient failures
                    try:
                        time.sleep(1.0)
                        parsed = call(sent, insist=False, batch_i=batch_i)
                        cache_key = key_for(frame_keys)
                        self._batch_cache.put(cache_key, parsed)
                        links = []
                        mapped = self._map_response(case, parsed, sent=sent, batch_index=batch_i, links=links)
                        last_parsed = parsed
                        last_mapped = mapped
                        batch_ok += 1
                        all_warnings.append(f"Batch {batch_i + 1} succeeded on retry.")
                    except ImagingAdapterError as exc2:
                        trace.failed(batch_i, _error_class(exc2))
                        all_warnings.append(f"Batch {batch_i + 1} retry failed: {exc2}")
                        if isinstance(exc2, VlmQuotaExhaustedError):
                            quota_out = True
                            left = len(pending) - pos + (len(deferred) if round_i == 0 else 0)
                            batch_fail += left
                            all_warnings.append(
                                f"Görüntü analizi durduruldu: {exc2} İncelenmeyen {left} parti için yeni istek gönderilmedi."
                            )
                            _emit_progress(batch_i=batch_i, analyzed_n=len(analyzed_keys))
                            break
                        if round_i == 0:
                            deferred.append((batch_i, batch_frames))  # one more try after a cooldown
                        else:
                            batch_fail += 1
                        _emit_progress(batch_i=batch_i, analyzed_n=len(analyzed_keys))
                        continue

                review_items = parse_systematic_review(parsed, sent=sent, locus_for=_review_locus)
                review_links: list[SliceLink] = []
                suspected = findings_from_suspected_review(
                    case, review_items, mapped.findings, sent=sent, batch_index=batch_i,
                    model_id=self.model_id, version=self.version, links=review_links,
                )
                all_findings.extend(mapped.findings)
                all_findings.extend(suspected)
                trace.read(
                    batch_i,
                    models[model_i],
                    [(f, link, False) for f, link in zip(mapped.findings, links, strict=True)]
                    + [(f, link, True) for f, link in zip(suspected, review_links, strict=True)],
                )
                all_warnings.extend(mapped.warnings)
                all_sent.extend(sent)
                review_batches.append(review_items)
                for fr in sent:
                    analyzed_keys.add(
                        (
                            fr.quarantine_rel or fr.sop_instance_uid or "",
                            fr.frame_index,
                            fr.sop_instance_uid or "",
                        )
                    )
                    sk = fr.series_instance_uid or ""
                    series_analyzed_counts[sk] = series_analyzed_counts.get(sk, 0) + 1
                _emit_progress(batch_i=batch_i, analyzed_n=len(analyzed_keys))

        held = self._text_held_counts()
        if held:
            held_n = sum(held.values())
            why = "; ".join(f"{REASON_TR.get(k, k)}: {n}" for k, n in sorted(held.items()))
            if not all_sent:
                raise ImagingAdapterError(
                    f"Gizlilik: {held_n} karenin hiçbiri dış görüntü modeline gönderilmedi, çünkü "
                    f"görüntüde yazı (hasta/klinik adı gibi) olabilir ({why}). Görüntüleri uzman "
                    "inceleyebilir; otomatik görüntü yorumu için yerel bir model kullanın."
                )
            all_warnings.append(
                f"Gizlilik: {held_n} kare görüntüde yazı olabileceği için dış görüntü modeline "
                f"gönderilmedi ({why}). Bu kareler AI tarafından yorumlanmadı."
            )

        synthesized_empty = False
        if not all_findings and last_mapped is not None and all_sent:
            synth = self._synthesize_observations(
                case, last_mapped, sent=all_sent[: self._max_images], parsed=last_parsed
            )
            all_findings = list(synth.findings)
            all_warnings.extend(synth.warnings)
            synthesized_empty = True

        if not all_findings and batch_ok == 0:
            raise ImagingAdapterError(
                "; ".join(all_warnings) or "VLM Vision: all batches failed."
            )

        merged_findings = _dedupe_findings(all_findings)
        merged_findings, moved_notes = split_technique_findings(merged_findings)
        all_warnings.extend(moved_notes)

        # Update series decode + visually-analyzed counts (kept distinct).
        new_series: list[SeriesCoverage] = []
        for sc in coverage.series:
            uid = sc.series_instance_uid or ""
            n_vis = series_analyzed_counts.get(uid, 0) if uid else 0
            n_dec = series_decoded_counts.get(uid, 0) if uid else 0
            new_series.append(
                sc.model_copy(
                    update={
                        "frames_decoded": n_dec,
                        "frames_visually_analyzed": n_vis,
                        "analyzed": n_vis > 0,
                    }
                )
            )
        visual_n = len(analyzed_keys) if analyzed_keys else len(all_sent)
        coverage = coverage.model_copy(
            update={
                "frames_decode_attempted": decode_attempted,
                "frames_decoded": decode_ok,
                "frames_visually_analyzed": visual_n,
                "batches_succeeded": batch_ok,
                "batches_failed": batch_fail,
                "series": new_series,
            }
        ).finalize()

        sampling_note = sampling_limitation(case.modality, coverage.frames_visually_analyzed)
        if sampling_note:
            coverage = coverage.model_copy(
                update={"limited_sampling": True, "limited_sampling_reason": sampling_note}
            )
            all_warnings.append(f"{MISSING_PREFIX} {sampling_note}")
        all_warnings.extend(sequence_limitations(all_sent, case.modality))
        all_warnings.extend(context_gaps(case, history_text=history_text))
        history = case.clinical_history_structured
        all_warnings.extend(
            header_safety_notes(
                header_weights_kg=inventory.patient_weights_kg,
                reported_weight_kg=history.weight_kg if history is not None else None,
                header_species=inventory.header_species,
                case_species=case.species.value,
                contrast_agents=inventory.contrast_agents,
            )
        )
        incomplete = incomplete_analysis_note(coverage)
        if incomplete:
            all_warnings.append(incomplete)

        if coverage.is_metadata_only:
            all_warnings.append(
                "Kapsam: yalnızca metadata/envanter; görsel analiz yapılmadı "
                f"(tespit={coverage.frames_detected}, decode={coverage.frames_decoded}, görsel=0)."
            )
        elif coverage.analysis_scope == "partial":
            all_warnings.append(
                f"KISMİ görsel analiz: {coverage.frames_visually_analyzed}/"
                f"{coverage.inventory_target} "
                f"kare VLM'e gönderildi (tespit={coverage.frames_detected}, "
                f"decode={coverage.frames_decoded}, bütçe={coverage.total_frame_budget}). "
                "Tam analiz iddiası yoktur."
            )
        elif coverage.analysis_scope == "full" and not coverage.limited_sampling:
            all_warnings.append(
                f"Kapsam: tespit edilen hedef karelerin tamamı görsel olarak gönderildi "
                f"(görsel={coverage.frames_visually_analyzed}, decode={coverage.frames_decoded})."
            )
        if inventory.skipped:
            all_warnings.append(
                f"{len(inventory.skipped)} dosya görüntü olarak çözülemedi "
                f"(metadata envanterinde skipped_files)."
            )

        # Drop false single-slice claims when multi-frame visual analysis actually ran.
        # Per-batch VLM text often describes "this PNG" as a single slice even though
        # the study inventory sent many frames across batches.
        if coverage.frames_visually_analyzed > 1:
            _single_re = re.compile(
                r"tek\s+bir\s+kesit|single\s+slice|only\s+one\s+(slice|image|frame)",
                re.IGNORECASE,
            )
            all_warnings = [w for w in all_warnings if not _single_re.search(w or "")]
            cleaned: list[Finding] = []
            for f in merged_findings:
                desc = f.description or ""
                if _single_re.search(desc):
                    cleaned.append(
                        f.model_copy(
                            update={
                                "description": _single_re.sub(
                                    f"{coverage.frames_visually_analyzed} kesitlik seri örneği",
                                    desc,
                                )
                            }
                        )
                    )
                else:
                    cleaned.append(f)
            merged_findings = cleaned
        trace.merged(merged_findings)

        meta = {
            "adapter": "openai_compatible_vlm",
            "chat_model_id": self._chat_model_id,
            "timeout_s": str(self._timeout_s),
            **self._last_inventory,
            **catalog_metadata(all_sent[:48]),
            **coverage.to_metadata(),
        }
        seq_lines = sequence_summary_lines(all_sent)
        if seq_lines:
            meta["mr_sequence_summary"] = "\n".join(seq_lines)[:2000]
        if synthesized_empty:
            meta["empty_findings_synthesized"] = "true"
        if cache_hits:
            meta["vlm_batch_cache_hits"] = str(cache_hits)
        if models_used:
            meta["vlm_models_used"] = ", ".join(models_used)
        identities = [self._identity(m, self._tls.routes.get(m)) for m in models_used]
        meta["vlm_provider"] = self._provider
        meta["vlm_prompt_version"] = VLM_PROMPT_VERSION
        meta["vlm_prompt_id"] = VLM_PROMPT_ID
        meta["vlm_route"] = primary_route.kind
        meta["vlm_fallback_used"] = "true" if any(m != self._chat_model_id for m in models_used) else "false"
        digests = [f"{m}@{r.digest}" for m in models_used if (r := self._tls.routes.get(m)) and r.digest]
        if digests:
            meta["vlm_model_digests"] = ", ".join(digests)
        reported = getattr(self._tls, "reported", {})
        if reported:
            meta["vlm_reported_models"] = ", ".join(f"{k}->{v}" for k, v in reported.items())
        # One model: its identity. Several (fallback): a version of its own, never pooled with either.
        self._tls.version = (
            identities[0] if len(identities) == 1
            else ("mixed:" + "+".join(identities)) if identities
            else self._identity(self._chat_model_id, primary_route)
        )
        status = ModelExecutionStatus.SUCCESS
        if batch_fail and batch_ok:
            status = ModelExecutionStatus.PARTIAL
        elif coverage.analysis_scope == "partial":
            status = ModelExecutionStatus.PARTIAL
        elif not merged_findings:
            status = ModelExecutionStatus.PARTIAL
        elif coverage.limited_sampling:
            # Every uploaded frame was seen, but a 1–2 slice MR/CT is not a reviewed study.
            status = ModelExecutionStatus.PARTIAL

        return StructuredFindings(
            case_id=case.case_id,
            study=StudyInfo(
                study_id=case.case_id,
                dicom_available=case.dicom_study is not None,
                metadata_only=False,
            ),
            species=case.species,
            modality=case.modality,
            anatomical_region=case.anatomical_region,
            source_model_id=self.model_id,
            source_model_version=self.version,
            source_kind=SourceKind.REAL,
            execution_status=status,
            findings=merged_findings,
            warnings=list(dict.fromkeys(all_warnings)),
            review_required=True,
            no_findings_returned=len(merged_findings) == 0,
            absences_not_confirmed=True,
            contributing_model_ids=[self.model_id],
            contributing_source_kinds=[SourceKind.REAL],
            processing_metadata=meta,
            analysis_coverage=coverage,
            systematic_review=merge_systematic_review(
                review_batches, region=case.anatomical_region
            ),
        )

    def _call_vlm(
        self,
        case: CaseRecord,
        sent: list[SentFrame],
        *,
        insist: bool,
        batch_index: int = 0,
        batch_total: int = 1,
        model: str | None = None,
    ) -> dict[str, Any]:
        model = model or self._chat_model_id
        route = self._route(model)  # again right before sending: the server may have changed
        content: list[dict[str, Any]] = [
            {
                "type": "text",
                "text": self._user_text(
                    case,
                    sent=sent,
                    insist=insist,
                    batch_index=batch_index,
                    batch_total=batch_total,
                ),
            }
        ]
        for fr in sent:
            b64 = base64.b64encode(fr.png).decode("ascii")
            mime = _mime_for(fr.png)
            # Tiny text label before each image so the model can bind IMG-n.
            content.append({"type": "text", "text": f"[IMG-{fr.index}]"})
            content.append(
                {
                    "type": "image_url",
                    "image_url": {"url": f"data:{mime};base64,{b64}"},
                }
            )

        payload: dict[str, Any] = {
            "model": model,
            "messages": [
                {"role": "system", "content": _SYSTEM_PROMPT},
                {"role": "user", "content": content},
            ],
            "temperature": 0.15,
            "response_format": {"type": "json_object"},
        }
        if self._reasoning_effort:
            payload["reasoning_effort"] = self._reasoning_effort
        headers = {"Content-Type": "application/json"}
        if self._api_key:
            headers["Authorization"] = f"Bearer {self._api_key}"

        refusal = budget_refusal()
        if refusal is not None:
            raise ImagingAdapterError(refusal)  # nothing is sent once today's budget is spent
        started = time.monotonic()
        body: Any = None
        try:
            policy = vision_http_policy(self._timeout_s)
            url = f"{self._base_url}/chat/completions"
            response: httpx.Response | None = None
            last_http_error: Exception | None = None
            attempts = len(_BUSY_BACKOFF_S) + 1
            for attempt in range(attempts):
                if (trace := getattr(self._tls, "trace", None)) is not None:
                    trace.asked(batch_index, model)  # here, so a refused request never counts as sent
                try:
                    with httpx.Client(timeout=policy.timeout_s, **client_options(route.stays_inside)) as client:
                        response = client.post(url, json=payload, headers=headers)
                except httpx.TimeoutException as exc:
                    raise ImagingAdapterError(
                        f"VLM Vision timed out after {self._timeout_s}s."
                    ) from exc
                except httpx.HTTPError as exc:
                    last_http_error = exc
                    if attempt >= attempts - 1:
                        raise ImagingAdapterError(f"VLM Vision HTTP error: {exc}") from exc
                    continue
                if _quota_exhausted(response):
                    # Daily limit spent, or no quota at all on this plan: waiting cannot help.
                    quota_status.mark_exhausted(model, retry_after_s=_quota_wait_s(response))
                    raise VlmQuotaExhaustedError(
                        f"'{model}' modelinin bu API anahtarındaki kotası doldu (günlük sınır veya "
                        "ücretsiz katmanda kapalı). Faturalandırmayı açın, VETMIND_VLM_FALLBACK_MODELS "
                        "ile yedek model tanımlayın ya da kotanın yenilenmesini bekleyin."
                    )
                if response.status_code in {429, 503} and attempt < attempts - 1:
                    # Provider busy or per-minute limit: wait (Retry-After when given) and try again.
                    time.sleep(_retry_after_s(response) or _BUSY_BACKOFF_S[attempt])
                    continue
                break
            if response is None:
                raise ImagingAdapterError(f"VLM Vision HTTP error: {last_http_error}")

            if response.status_code >= 400:
                detail = (response.text or "")[:400]
                raise ImagingAdapterError(
                    f"VLM Vision HTTP {response.status_code}: {detail}"
                )

            try:
                body = response.json()
            except json.JSONDecodeError as exc:
                raise ImagingAdapterError("VLM Vision returned non-JSON HTTP body.") from exc
            quota_status.clear(model)  # the provider answered: any earlier quota block is over
        finally:
            # One ledger record per VLM request (tokens, time, ok) for the admin usage page.
            inp, out = tokens_from_body(body)
            record_call(
                kind="vision",
                provider=self._provider,
                model=model,
                input_tokens=inp,
                output_tokens=out,
                duration_ms=int((time.monotonic() - started) * 1000),
                ok=body is not None,
            )

        answered = body.get("model") if isinstance(body, dict) else None
        if isinstance(answered, str) and answered.strip() and answered.strip() != model:
            if route.stays_inside and answered.strip().lower() not in {model.lower(), f"{model.lower()}:latest"}:
                raise ImagingAdapterError(str(ModelEndpointBlocked("wrong_model", model)))
            reported = getattr(self._tls, "reported", None)
            if reported is None:
                reported = self._tls.reported = {}
            reported[model] = answered.strip()[:120]
        try:
            text = body["choices"][0]["message"]["content"]
        except (KeyError, IndexError, TypeError) as exc:
            raise ImagingAdapterError(
                "VLM Vision response missing choices[0].message.content."
            ) from exc
        if isinstance(text, list):
            text = "".join(
                part.get("text", "") if isinstance(part, dict) else str(part) for part in text
            )
        return _extract_json_object(str(text))

    def _user_text(
        self,
        case: CaseRecord,
        *,
        sent: list[SentFrame],
        insist: bool = False,
        batch_index: int = 0,
        batch_total: int = 1,
    ) -> str:
        # Same composition + PII redaction as the report LLM (structured history, neuro exam).
        from app.llm.gateway import compose_history
        from app.llm.privacy import case_known_values, redact_personal_data

        history = redact_personal_data(
            compose_history(case),
            known=case_known_values(case),
        ).text.strip()[:2000]
        lang = "Turkish" if self._language.startswith("tr") else "English"
        insist_line = (
            "\nPREVIOUS REPLY WAS INVALID: it had neither findings nor a systematic_review. "
            "Return the systematic_review for every checklist region, and findings only for what "
            "the pixels show. Do NOT invent lesions."
            if insist
            else ""
        )
        inv = self._last_inventory
        inventory_line = (
            f"Study inventory: dicom_files={inv.get('study_dicom_instances') or 'n/a'}; "
            f"frame_candidates={inv.get('vlm_candidate_files') or 'n/a'} "
            f"(non-localizer={inv.get('vlm_non_localizer_candidates') or '?'}, "
            f"localizer={inv.get('vlm_localizer_candidates') or '?'}); "
            f"visual_budget_total={self._max_total_frames}; "
            f"batch={batch_index + 1}/{batch_total}; attached_in_this_batch={len(sent)} "
            f"(per_batch_cap={self._max_images}).\n"
            "This batch is only part of the study unless batch_total=1. "
            "Do not claim you reviewed frames that are not in THIS IMAGE CATALOG.\n"
        )
        age = f"{case.patient_age_years:g} years" if case.patient_age_years is not None else "(unknown)"
        return (
            f"Species: {case.species.value}\n"
            f"Breed: {(case.breed or '').strip() or '(unknown)'}\n"
            f"Age: {age}\n"
            f"Modality: {case.modality.value}\n"
            f"Anatomical region: {case.anatomical_region.value}\n"
            f"Clinical history: {history or '(none)'}\n"
            f"{inventory_line}"
            f"{format_image_catalog(sent)}\n"
            f"{checklist_prompt(case.anatomical_region)}\n"
            f"{region_guide(case.anatomical_region.value if case.anatomical_region else None)}\n"
            f"Write finding descriptions in {lang}.\n"
            "Every finding MUST set source_image_index to an IMG-n above.\n"
            "1) findings: only anatomical / pixel-supported abnormal observations (may be empty)\n"
            "2) technical_notes: image quality and technical limits (never in findings)\n"
            "3) systematic_review: one item per checklist region\n"
            "No unsupported lesions. No pathology from unknown MR sequence signal."
            f"{insist_line}"
        )


def build_optional_vlm_vision(
    *,
    enabled: bool,
    quarantine: QuarantineStore,
    llm_provider: str,
    llm_endpoint: str | None,
    llm_api_key: str | None,
    llm_model_id: str,
    model_id: str = "vlm-vision-v1",
    chat_model_id: str | None = None,
    timeout_s: float = 120.0,
    version: str = "0.1.0-vlm",
    max_images: int = 6,
    max_total_frames: int | None = None,
    include_localizers: bool = False,
    language: str = "tr",
    fallback_chat_model_ids: tuple[str, ...] | list[str] = (),
    reasoning_effort: str | None = None,
) -> ImagingModel | None:
    """Build VLM adapter when enabled. Reuses LLM credentials by default."""
    if not enabled:
        return None
    kind = (llm_provider or "").strip().lower()
    if kind in {"mock", "stub", "mock-llm", "stub-llm", "deterministic", ""}:
        raise ImagingAdapterError(
            "VETMIND_VLM_ENABLED requires a real VETMIND_LLM_PROVIDER "
            "(gemini, openai, ollama, …), not mock/stub."
        )
    chat_id = (chat_model_id or llm_model_id or "").strip()
    if not chat_id or chat_id == "generic-http-llm":
        raise ImagingAdapterError(
            "VLM Vision requires VETMIND_LLM_MODEL_ID (or VETMIND_VLM_MODEL_ID)."
        )
    endpoint = (llm_endpoint or "").strip()
    if kind in {"gemini", "google"}:
        base_url = endpoint or GEMINI_DEFAULT_BASE_URL
        if not llm_api_key:
            raise ImagingAdapterError("VLM Vision (gemini) requires VETMIND_LLM_API_KEY.")
    elif kind in {"ollama"}:
        base_url = endpoint or "http://127.0.0.1:11434/v1"
    else:
        base_url = endpoint or OPENAI_DEFAULT_BASE_URL
        if base_url.rstrip("/") == OPENAI_DEFAULT_BASE_URL.rstrip("/") and not llm_api_key:
            raise ImagingAdapterError("VLM Vision (openai) requires VETMIND_LLM_API_KEY.")
    if not base_url.startswith(("http://", "https://")):
        raise ImagingAdapterError("VLM base_url must be http(s).")

    return OpenAiCompatibleVlmVisionModel(
        model_id=model_id,
        chat_model_id=chat_id,
        base_url=base_url,
        api_key=llm_api_key,
        quarantine=quarantine,
        timeout_s=timeout_s,
        version=version,
        max_images=max_images,
        max_total_frames=max_total_frames,
        include_localizers=include_localizers,
        language=language,
        fallback_chat_model_ids=fallback_chat_model_ids,
        reasoning_effort=reasoning_effort,
        provider=kind,
    )


# Re-export for tests that may patch/import legacy helpers.
_maybe_image_bytes = maybe_image_bytes
