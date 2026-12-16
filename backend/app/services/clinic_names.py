"""The name a clinic gives itself, as it appears on its reports.

It is written into a case when the case is created (``CaseRecord.referring_clinic``), so a later
change never alters a case or an approved report that exists already.
"""

from __future__ import annotations

from app.services.app_settings_store import AppSettingsStore

MAX_LENGTH = 120
_KEY = "clinic_name:"


class ClinicNames:
    def __init__(self, store: AppSettingsStore) -> None:
        self._store = store

    def get(self, clinic_id: str | None) -> str | None:
        row = self._store.get(_KEY + clinic_id) if clinic_id else None
        return str(row["name"]) if row and row.get("name") else None

    def set(self, clinic_id: str, name: str, *, updated_by: str | None) -> str | None:
        """Saves the name on one line; an empty one removes it."""
        self._store.set(_KEY + clinic_id, {"name": " ".join(name.split())[:MAX_LENGTH]}, updated_by=updated_by)
        return self.get(clinic_id)
