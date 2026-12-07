"""Per-user account / preference settings (persisted server-side)."""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Literal, Optional
from uuid import uuid4

from pydantic import BaseModel, ConfigDict, Field, field_validator


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


MAX_REPORT_PHRASES = 100

# Report sections a phrase can belong to (the reading room's section keys).
PhraseSection = Literal["klinikOzet", "bulgular", "degerlendirme", "ayiriciTanilar", "oneriler"]


class ReportPhrase(BaseModel):
    """A radiologist's saved text ("hazır metin") to drop into a report section."""

    model_config = ConfigDict(extra="forbid")

    phrase_id: str = Field(default_factory=lambda: uuid4().hex[:12], min_length=1, max_length=40)
    title: str = Field(min_length=1, max_length=60)
    text: str = Field(min_length=1, max_length=2000)
    # None: offered in every section.
    section: Optional[PhraseSection] = None

    @field_validator("title", "text", mode="before")
    @classmethod
    def _strip(cls, value: object) -> object:
        return value.strip() if isinstance(value, str) else value


class UserSettings(BaseModel):
    model_config = ConfigDict(extra="forbid")

    subject: str
    display_name: str = ""
    org: str = ""
    email_notifications: bool = True
    push_notifications: bool = True
    report_ready_alerts: bool = True
    message_alerts: bool = True
    compact_sidebar: bool = False
    # None until the user picks one: clients keep their own locale, and report language
    # falls back to the case owner / deployment default (see CaseService).
    language: Optional[Literal["tr", "en"]] = None
    report_phrases: list[ReportPhrase] = Field(default_factory=list, max_length=MAX_REPORT_PHRASES)
    updated_at: datetime = Field(default_factory=utcnow)


class UserSettingsUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    display_name: Optional[str] = Field(default=None, max_length=120)
    org: Optional[str] = Field(default=None, max_length=120)
    email_notifications: Optional[bool] = None
    push_notifications: Optional[bool] = None
    report_ready_alerts: Optional[bool] = None
    message_alerts: Optional[bool] = None
    compact_sidebar: Optional[bool] = None
    language: Optional[Literal["tr", "en"]] = None
    # Replaces the whole list (the client edits it as one).
    report_phrases: Optional[list[ReportPhrase]] = Field(default=None, max_length=MAX_REPORT_PHRASES)

    @field_validator("report_phrases")
    @classmethod
    def _unique_ids(cls, value: Optional[list[ReportPhrase]]) -> Optional[list[ReportPhrase]]:
        if value is not None and len({p.phrase_id for p in value}) != len(value):
            raise ValueError("Duplicate phrase_id in report_phrases.")
        return value
