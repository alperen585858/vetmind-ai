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


MAX_REPORT_TEMPLATES = 50


class ReportTemplateSections(BaseModel):
    """Text for each report section; empty sections are left as they are when applied."""

    model_config = ConfigDict(extra="forbid")

    klinikOzet: str = Field(default="", max_length=4000)
    bulgular: str = Field(default="", max_length=8000)
    degerlendirme: str = Field(default="", max_length=4000)
    ayiriciTanilar: str = Field(default="", max_length=4000)
    oneriler: str = Field(default="", max_length=4000)

    @field_validator("*", mode="before")
    @classmethod
    def _strip(cls, value: object) -> object:
        return value.strip() if isinstance(value, str) else value


class ReportTemplate(BaseModel):
    """A whole-report starting point ("Normal toraks grafisi"), optionally for one study type."""

    model_config = ConfigDict(extra="forbid")

    template_id: str = Field(default_factory=lambda: uuid4().hex[:12], min_length=1, max_length=40)
    name: str = Field(min_length=1, max_length=80)
    # None: offered for every modality / region.
    modality: Optional[str] = Field(default=None, max_length=20)
    region: Optional[str] = Field(default=None, max_length=40)
    sections: ReportTemplateSections

    @field_validator("name", mode="before")
    @classmethod
    def _strip(cls, value: object) -> object:
        return value.strip() if isinstance(value, str) else value

    @field_validator("sections")
    @classmethod
    def _not_empty(cls, value: ReportTemplateSections) -> ReportTemplateSections:
        if not any(value.model_dump().values()):
            raise ValueError("A template needs text in at least one section.")
        return value

    report_templates: Optional[list[ReportTemplate]] = Field(default=None, max_length=MAX_REPORT_TEMPLATES)

    @field_validator("report_templates")
    @classmethod
    def _unique_template_ids(cls, value: Optional[list[ReportTemplate]]) -> Optional[list[ReportTemplate]]:
        if value is not None and len({t.template_id for t in value}) != len(value):
            raise ValueError("Duplicate template_id in report_templates.")
        return value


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
    report_templates: list[ReportTemplate] = Field(default_factory=list, max_length=MAX_REPORT_TEMPLATES)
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

    report_templates: Optional[list[ReportTemplate]] = Field(default=None, max_length=MAX_REPORT_TEMPLATES)

    @field_validator("report_templates")
    @classmethod
    def _unique_template_ids(cls, value: Optional[list[ReportTemplate]]) -> Optional[list[ReportTemplate]]:
        if value is not None and len({t.template_id for t in value}) != len(value):
            raise ValueError("Duplicate template_id in report_templates.")
        return value
