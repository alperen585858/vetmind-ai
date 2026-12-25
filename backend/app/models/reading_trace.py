"""Collects a ``ReadingTrace`` while the VLM adapter reads a study."""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Iterable, Sequence

from app.models.reading_consistency import applied_field_values
from app.models.study_inventory import InventoryFrame
from app.models.vlm_grounding import SentFrame, resolve_source_frame, source_image_named
from app.models.vlm_parsing import dedupe_key
from app.schemas.findings import Finding
from app.schemas.reading_trace import (
    BatchError,
    BatchOutcome,
    FrameOutcome,
    ReadingTrace,
    TraceBatch,
    TraceFinding,
    TraceFrame,
)

FrameKey = tuple[str, int]


@dataclass(frozen=True)
class SliceLink:
    """Which image an answer item points to, resolved like its evidence is."""

    image: int | None
    named: bool

    @classmethod
    def of(cls, item: dict[str, Any], sent: Sequence[SentFrame]) -> "SliceLink":
        frame = resolve_source_frame(item, sent)
        return cls(image=frame.index if frame else None, named=source_image_named(item))


@dataclass
class _Batch:
    planned: list[InventoryFrame]
    sent: list[SentFrame] = field(default_factory=list)
    held: set[FrameKey] = field(default_factory=set)
    tried: bool = False
    outcome: BatchOutcome = "not_sent"
    error: BatchError | None = None
    chat_model: str | None = None
    asked: int = 0
    findings: list[tuple[Finding, SliceLink, bool]] = field(default_factory=list)


def _frames(batch: _Batch) -> Iterable[TraceFrame]:
    sent = {(fr.quarantine_rel or "", fr.frame_index): fr for fr in batch.sent}
    for inv in batch.planned:
        key = (inv.quarantine_rel, inv.frame_index)
        frame = sent.get(key)
        outcome: FrameOutcome
        if frame is not None:
            # Decoded, but the batch was never asked (quota spent before its turn).
            outcome = "sent" if batch.asked or batch.outcome == "read" else "not_sent"
        elif key in batch.held:
            outcome = "held_text"
        else:
            outcome = "unreadable" if batch.tried else "not_sent"
        label = (inv.series_description or "").strip() or (inv.mr_sequence.display_name if inv.mr_sequence else None)
        yield TraceFrame(
            outcome=outcome,
            image=frame.index if frame is not None and outcome == "sent" else None,
            series_instance_uid=inv.series_instance_uid,
            series_label=label,
            sop_instance_uid=inv.sop_instance_uid,
            instance_number=inv.instance_number,
            frame_index=inv.frame_index,
        )


class ReadingTraceBuilder:
    """Every planned batch is there from the start, so one that was never reached is on record too."""

    def __init__(self, batches: Sequence[Sequence[InventoryFrame]]) -> None:
        self._batches = [_Batch(planned=list(frames)) for frames in batches]
        self._kept: list[Finding] = []
        self._into: dict[str, str] | None = None

    def decoded(self, i: int, sent: list[SentFrame], held: set[FrameKey]) -> None:
        batch = self._batches[i]
        batch.sent, batch.held, batch.tried = list(sent), set(held), True
        if not sent:
            batch.outcome = "no_images"

    def asked(self, i: int, chat_model: str) -> None:
        batch = self._batches[i]
        batch.asked += 1
        batch.chat_model = chat_model

    def failed(self, i: int, error: BatchError) -> None:
        batch = self._batches[i]
        batch.error = error
        batch.outcome = "failed" if batch.asked else "not_sent"

    def read(self, i: int, chat_model: str, findings: list[tuple[Finding, SliceLink, bool]]) -> None:
        batch = self._batches[i]
        batch.outcome, batch.chat_model, batch.findings = "read", chat_model, list(findings)

    def merged(self, kept: list[Finding], into: dict[str, str] | None = None) -> None:
        """The findings the run returns: tells where each batch finding went. ``into``: the
        merge's own record, answer id → id of the finding it went to."""
        self._kept = list(kept)
        self._into = dict(into) if into is not None else None

    def build(self) -> ReadingTrace:
        # One key can hold two kept findings: answers whose reading fields say opposite things stay
        # apart (vlm_parsing._dedupe_findings). A batch finding goes to the one with its own fields.
        position = {f.finding_id: n for n, f in enumerate(self._kept)}
        place: dict[tuple[str, str, str], list[int]] = {}
        for n, f in enumerate(self._kept):
            place.setdefault(dedupe_key(f), []).append(n)

        def trace(finding: Finding, link: SliceLink, from_checklist: bool) -> TraceFinding:
            if self._into is not None:
                index = position.get(self._into.get(finding.finding_id, ""))
            else:
                index = next(
                    (n for n in place.get(dedupe_key(finding), []) if applied_field_values(self._kept[n]) == applied_field_values(finding)),
                    None,
                )
            same_text = index is not None and self._kept[index].description == finding.description
            return TraceFinding(
                finding_code=finding.finding_code,
                image=link.image,
                slice_link="named" if link.image is not None else "unknown_image" if link.named else "unnamed",
                from_checklist=from_checklist,
                output_index=index,
                description=None if same_text else finding.description,
            )

        return ReadingTrace(
            batches=tuple(
                TraceBatch(
                    number=n,
                    outcome=batch.outcome,
                    error=batch.error,
                    chat_model=batch.chat_model,
                    asked=batch.asked,
                    frames=tuple(_frames(batch)),
                    findings=tuple(trace(*item) for item in batch.findings),
                )
                for n, batch in enumerate(self._batches, start=1)
            )
        )
