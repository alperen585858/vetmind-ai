"""Revision lessons: expert corrections the report model should remember.

When a radiologist asks for a revision and ticks "remember", the note becomes a
``RevisionLesson`` tagged with the case's region / species / modality / finding codes.
Later drafts for *similar* cases get the matching lessons in their prompt, so the same
mistake is not repeated. Lessons are guidance only: they never add findings, and the
expert can switch any lesson off.

Storage is a small JSON file (``data/revision_lessons.json``) or in-memory when no path.
Lesson text is PII-redacted before it is stored.
"""

from __future__ import annotations

import builtins
import json
import threading
from datetime import datetime
from pathlib import Path
from typing import Callable, Iterable, Optional
from uuid import uuid4

from pydantic import BaseModel, ConfigDict, Field

from app.ai_modules import module_for
from app.clock import utcnow as _now
from app.llm.privacy import redact_personal_data
from app.storage.sql import SqlConnection

MAX_LESSON_CHARS = 500
DEFAULT_MAX_LESSONS = 3
# Regions too broad to match on alone: also require the same modality.
_BROAD_REGIONS = frozenset({"OTHER", "UNKNOWN"})



class RevisionLesson(BaseModel):
    model_config = ConfigDict(extra="forbid")

    lesson_id: str
    instruction: str = Field(min_length=1, max_length=MAX_LESSON_CHARS)
    region: str
    species: str
    modality: str
    finding_codes: list[str] = Field(default_factory=list)
    reason_codes: list[str] = Field(default_factory=list)
    source_case_id: Optional[str] = None
    # The clinic of the case it was written on: only that clinic sees it, edits it, and gets it in
    # its drafts (None: demo / single-tenant data, matched only by cases without a clinic either).
    clinic_id: Optional[str] = None
    owner_subject: Optional[str] = None
    created_by: str
    created_at: datetime = Field(default_factory=_now)
    active: bool = True
    times_applied: int = 0
    last_applied_at: Optional[datetime] = None


class LessonContext(BaseModel):
    """What a draft is about — the only fields lesson matching looks at."""

    model_config = ConfigDict(extra="forbid")

    region: str
    species: str
    modality: str
    finding_codes: list[str] = Field(default_factory=list)


def clean_instruction(text: str, *, known: Iterable[tuple[str | None, str]] = ()) -> str:
    redacted = redact_personal_data(text or "", known=list(known)).text
    collapsed = " ".join(redacted.split())
    return collapsed[:MAX_LESSON_CHARS].strip()


def _score(lesson: RevisionLesson, ctx: LessonContext) -> float | None:
    """None = not applicable. Higher = more specific match."""
    if not lesson.active:
        return None
    if lesson.region != ctx.region:
        return None
    if lesson.region in _BROAD_REGIONS and lesson.modality != ctx.modality:
        return None
    if lesson.species not in {"other", ctx.species} and ctx.species != "other":
        return None
    in_module = module_for(species=ctx.species, region=ctx.region, modality=ctx.modality) is not None
    if in_module and (lesson.species, lesson.modality) != (ctx.species, ctx.modality):
        return None  # an AI module takes no lesson of another species or modality
    score = 1.0
    if lesson.species == ctx.species:
        score += 1.0
    if lesson.modality == ctx.modality:
        score += 0.5
    overlap = set(lesson.finding_codes) & set(ctx.finding_codes)
    score += 2.0 * len(overlap)
    return score


class LessonStore:
    """Lessons in the ``revision_lessons`` table when ``conn`` is given (#102), else a JSON file
    at ``path``, else memory only (tests). All lessons are also kept in memory for matching."""

    def __init__(self, path: Path | None = None, *, conn: SqlConnection | None = None) -> None:
        self._conn = conn
        self.path = None if conn is not None else path
        self._lock = threading.Lock()
        self._lessons: dict[str, RevisionLesson] = {}
        self._load()

    # ---- persistence -------------------------------------------------
    def _load(self) -> None:
        if self._conn is not None:
            rows = self._conn.execute("SELECT payload FROM revision_lessons ORDER BY created_at").fetchall()
            for r in rows:
                lesson = RevisionLesson.model_validate_json(r["payload"])
                self._lessons[lesson.lesson_id] = lesson
            return
        if self.path is None or not self.path.is_file():
            return
        raw = json.loads(self.path.read_text(encoding="utf-8") or "{}")
        for item in raw.get("lessons", []):
            lesson = RevisionLesson.model_validate(item)
            self._lessons[lesson.lesson_id] = lesson

    def _put(self, lesson: RevisionLesson) -> None:
        """Persist one lesson (database row, or the whole JSON file)."""
        if self._conn is None:
            self._save()
            return
        self._conn.execute(
            "INSERT INTO revision_lessons (lesson_id, created_at, payload) VALUES (?, ?, ?)"
            " ON CONFLICT(lesson_id) DO UPDATE SET payload=excluded.payload",
            (lesson.lesson_id, lesson.created_at.isoformat(), lesson.model_dump_json()),
        )
        self._conn.commit()

    def import_lesson(self, lesson: RevisionLesson) -> None:
        """Add an existing lesson as is (old-data migration)."""
        with self._lock:
            self._lessons[lesson.lesson_id] = lesson
            self._put(lesson)

    def _save(self) -> None:
        if self.path is None:
            return
        self.path.parent.mkdir(parents=True, exist_ok=True)
        payload = {
            "version": 1,
            "note": "Expert revision lessons (PII-redacted). Guidance for the report model, not clinical rules.",
            "lessons": [lesson.model_dump(mode="json") for lesson in self._lessons.values()],
        }
        tmp = self.path.with_suffix(".tmp")
        tmp.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
        tmp.replace(self.path)

    # ---- CRUD ----------------------------------------------------------
    def add(
        self,
        *,
        instruction: str,
        context: LessonContext,
        created_by: str,
        source_case_id: str | None = None,
        reason_codes: Iterable[str] = (),
        clinic_id: str | None = None,
    ) -> RevisionLesson:
        lesson = RevisionLesson(
            lesson_id=f"lesson-{uuid4().hex[:10]}",
            instruction=instruction,
            region=context.region,
            species=context.species,
            modality=context.modality,
            finding_codes=sorted(set(context.finding_codes)),
            reason_codes=sorted(set(reason_codes)),
            source_case_id=source_case_id,
            clinic_id=clinic_id,
            owner_subject=created_by,
            created_by=created_by,
        )
        with self._lock:
            self._lessons[lesson.lesson_id] = lesson
            self._put(lesson)
        return lesson

    def list(self) -> list[RevisionLesson]:
        with self._lock:
            return sorted(self._lessons.values(), key=lambda x: x.created_at, reverse=True)

    def get(self, lesson_id: str) -> RevisionLesson | None:
        with self._lock:
            return self._lessons.get(lesson_id)

    def update(self, lesson_id: str, *, active: bool | None = None, instruction: str | None = None) -> RevisionLesson | None:
        with self._lock:
            lesson = self._lessons.get(lesson_id)
            if lesson is None:
                return None
            changes: dict = {}
            if active is not None:
                changes["active"] = active
            if instruction is not None:
                changes["instruction"] = instruction
            lesson = lesson.model_copy(update=changes)
            RevisionLesson.model_validate(lesson.model_dump())
            self._lessons[lesson_id] = lesson
            self._put(lesson)
            return lesson

    def delete(self, lesson_id: str) -> bool:
        with self._lock:
            if self._lessons.pop(lesson_id, None) is None:
                return False
            if self._conn is not None:
                self._conn.execute("DELETE FROM revision_lessons WHERE lesson_id=?", (lesson_id,))
                self._conn.commit()
            else:
                self._save()
            return True

    # ---- matching ------------------------------------------------------
    def claim_unscoped(self, clinic_of_case: Callable[[str], str | None]) -> int:
        """Give lessons stored before clinics were recorded the clinic of their source case."""
        with self._lock:
            changed = 0
            for lesson in list(self._lessons.values()):
                if lesson.clinic_id is not None or not lesson.source_case_id:
                    continue
                clinic = clinic_of_case(lesson.source_case_id)
                if clinic is None:
                    continue
                lesson = lesson.model_copy(update={"clinic_id": clinic, "owner_subject": lesson.owner_subject or lesson.created_by})
                self._lessons[lesson.lesson_id] = lesson
                self._put(lesson)
                changed += 1
            return changed

    def match(
        self, ctx: LessonContext, *, clinic_id: str | None, limit: int = DEFAULT_MAX_LESSONS
    ) -> builtins.list[RevisionLesson]:
        """Lessons of the draft's own clinic only: one clinic's notes never steer another's drafts."""
        with self._lock:
            scored = [
                (s, lesson)
                for lesson in self._lessons.values()
                if lesson.clinic_id == clinic_id and (s := _score(lesson, ctx)) is not None
            ]
        scored.sort(key=lambda x: (x[0], x[1].created_at), reverse=True)
        return [lesson for _, lesson in scored[: max(0, limit)]]

    def mark_applied(self, lesson_ids: Iterable[str]) -> None:
        ids = list(lesson_ids)
        if not ids:
            return
        with self._lock:
            now = _now()
            changed = []
            for lesson_id in ids:
                lesson = self._lessons.get(lesson_id)
                if lesson is not None:
                    self._lessons[lesson_id] = lesson.model_copy(
                        update={"times_applied": lesson.times_applied + 1, "last_applied_at": now}
                    )
                    changed.append(self._lessons[lesson_id])
            if self._conn is None:
                self._save()
            else:
                for lesson in changed:
                    self._put(lesson)
