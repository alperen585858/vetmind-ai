"""Clinic patient records and the same animal's studies (issue #108)."""

from __future__ import annotations

import threading
from datetime import date, datetime

from fastapi import HTTPException, status

from app.auth.principal import AuthPrincipal
from app.auth.tenancy import can_access_owned
from app.clock import utcnow as _now
from app.dicom.study_date import parse_study_date
from app.http_errors import api_error
from app.schemas.case import CaseRecord
from app.schemas.enums import ReportStatus
from app.schemas.patient import (
    BackfillGroup,
    PatientBackfill,
    PatientCreate,
    PatientMatch,
    PatientRecord,
    PatientStudies,
    PatientUpdate,
    PriorStudy,
)
from app.security.audit import AuditLogger, AuditOutcome
from app.services.care_alerts import follow_up_done_by, later_study_index
from app.services.case_columns import CaseQuery
from app.services.patient_store import PatientStore

_TR_FOLD = str.maketrans({"ı": "i", "İ": "i", "ş": "s", "Ş": "s", "ğ": "g", "Ğ": "g",
                          "ü": "u", "Ü": "u", "ö": "o", "Ö": "o", "ç": "c", "Ç": "c"})
SEARCH_LIMIT = 20
EXCERPT_CHARS = 240
# Who may merge duplicate patient records.
MERGE_ROLES = frozenset({"admin", "clinic_owner"})
# Who may create, edit and link patients (radiologists only read).
WRITE_ROLES = frozenset({"vet", "clinic_owner", "admin", "demo", "service"})


def fold(text: str | None) -> str:
    """Case- and accent-insensitive key ("Paşa" == "pasa")."""
    return " ".join((text or "").translate(_TR_FOLD).casefold().split())



_NOT_FOUND = HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=api_error("patient_not_found", "Patient not found."))


class PatientService:
    def __init__(
        self,
        store: PatientStore,
        cases_repo,
        *,
        tenant_isolation: bool,
        audit: AuditLogger | None = None,
    ) -> None:
        self._store = store
        self._cases = cases_repo
        self._isolation = tenant_isolation
        self._audit = audit
        self._lock = threading.RLock()

    # --- access helpers ---------------------------------------------------------------

    def _visible(self, patient: PatientRecord, principal: AuthPrincipal) -> bool:
        return patient.merged_into is None and can_access_owned(principal, patient, isolation=self._isolation)

    def _case_visible(self, case: CaseRecord, principal: AuthPrincipal) -> bool:
        return can_access_owned(principal, case, isolation=self._isolation)

    @staticmethod
    def _assert_can_write(principal: AuthPrincipal) -> None:
        if principal.via == "disabled" or principal.role in WRITE_ROLES:
            return
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=api_error("patient_write_forbidden", "Your role cannot change patient records."),
        )

    def _record(self, event: str, principal: AuthPrincipal, resource: str, detail: str | None = None) -> None:
        if self._audit is not None:
            self._audit.record(
                event_type=event,
                actor=principal.subject,
                resource=resource,
                outcome=AuditOutcome.SUCCESS,
                detail=detail,
                clinic_id=principal.clinic_id,
            )

    def _assert_unique(self, candidate: PatientRecord) -> None:
        """Microchip and clinic patient number are unique inside one clinic."""
        for field in ("microchip", "clinic_patient_no"):
            value = fold(getattr(candidate, field))
            if not value:
                continue
            for other in self._store.list():
                if (
                    other.patient_id != candidate.patient_id
                    and other.merged_into is None
                    and other.clinic_id == candidate.clinic_id
                    and fold(getattr(other, field)) == value
                ):
                    raise HTTPException(
                        status_code=status.HTTP_409_CONFLICT,
                        detail=api_error(
                            f"patient_{field}_taken",
                            f"Another patient in this clinic already has this {field.replace('_', ' ')}.",
                            patient_id=other.patient_id,
                        ),
                    )

    # --- CRUD -----------------------------------------------------------------------------

    def create(self, payload: PatientCreate, *, principal: AuthPrincipal) -> PatientRecord:
        self._assert_can_write(principal)
        scoped = principal.via != "disabled"
        patient = PatientRecord(
            **payload.model_dump(),
            clinic_id=principal.clinic_id if scoped else None,
            owner_subject=principal.subject if scoped else None,
        )
        with self._lock:
            self._assert_unique(patient)
            self._store.save(patient)
        self._record("patient.create", principal, patient.patient_id)
        return patient

    def get(self, patient_id: str, *, principal: AuthPrincipal) -> PatientRecord:
        patient = self._store.get(patient_id)
        if patient is None or not self._visible(patient, principal):
            raise _NOT_FOUND
        return patient

    def update(self, patient_id: str, payload: PatientUpdate, *, principal: AuthPrincipal) -> PatientRecord:
        self._assert_can_write(principal)
        data = payload.model_dump(exclude_unset=True)
        if data.get("name") is None:
            data.pop("name", None)
        if data.get("species") is None:
            data.pop("species", None)

        def change(current: PatientRecord) -> PatientRecord:
            if not self._visible(current, principal):
                raise _NOT_FOUND
            updated = current.model_copy(update={**data, "updated_at": _now()})
            self._assert_unique(updated)
            return updated

        with self._lock:
            updated = self._store.mutate(patient_id, change)
            if updated is None:
                raise _NOT_FOUND
        self._record("patient.update", principal, patient_id)
        return updated

    def search(self, query: str | None, *, principal: AuthPrincipal) -> list[PatientRecord]:
        q = fold(query)
        exact: list[PatientRecord] = []
        partial: list[PatientRecord] = []
        for p in reversed(self._store.list()):  # newest first
            if not self._visible(p, principal):
                continue
            if q and not any(q in fold(v) for v in (p.name, p.microchip, p.clinic_patient_no, p.breed)):
                continue
            # An exact microchip or clinic number beats any number of partial matches (#290).
            if q and q in (fold(p.microchip), fold(p.clinic_patient_no)):
                exact.append(p)
            else:
                partial.append(p)
        return (exact + partial)[:SEARCH_LIMIT]

    # --- studies --------------------------------------------------------------------------

    @staticmethod
    def _approved(case: CaseRecord):
        approved = [v for v in case.report_versions if v.status == ReportStatus.APPROVED]
        return max(approved, key=lambda v: v.version) if approved else None

    @staticmethod
    def _study_date(case: CaseRecord) -> str | None:
        return case.dicom_study.study_date if case.dicom_study and case.dicom_study.study_date else None

    def _sort_key(self, case: CaseRecord) -> tuple[str, datetime]:
        # DICOM StudyDate (YYYYMMDD) when known, else the case creation day; ties (same day)
        # go by case creation time, so the order is the same on every call.
        day = parse_study_date(self._study_date(case)) or case.created_at.date()
        return (day.isoformat(), case.created_at)

    def patient_cases(self, patient_id: str, *, principal: AuthPrincipal) -> list[CaseRecord]:
        return [
            c for c in self._cases.query_cases(CaseQuery(patient_id=patient_id))
            if c.patient_id == patient_id and self._case_visible(c, principal)
        ]

    def studies(
        self, patient_id: str, *, principal: AuthPrincipal, relative_to: CaseRecord | None = None
    ) -> PatientStudies:
        patient = self.get(patient_id, principal=principal)
        rows: list[PriorStudy] = []
        cases = self.patient_cases(patient_id, principal=principal)
        current = self._sort_key(relative_to) if relative_to is not None else None
        for case in sorted(cases, key=self._sort_key, reverse=True):
            if relative_to is not None and case.case_id == relative_to.case_id:
                continue
            if current is not None and self._sort_key(case) >= current:
                continue  # prior studies are only the ones before this case (#297)
            approved = self._approved(case)
            impression = approved.content.impression.text.strip() if approved else ""
            rows.append(
                PriorStudy(
                    case_id=case.case_id,
                    created_at=case.created_at,
                    study_date=self._study_date(case),
                    modality=case.modality,
                    anatomical_region=case.anatomical_region,
                    status=str(case.status.value if hasattr(case.status, "value") else case.status),
                    comparable=relative_to is not None
                    and case.modality == relative_to.modality
                    and case.anatomical_region == relative_to.anatomical_region,
                    has_dicom=bool(case.dicom_ingest_id),
                    approved_report_version=approved.version if approved else None,
                    impression_excerpt=(impression[:EXCERPT_CHARS] + "…") if len(impression) > EXCERPT_CHARS else (impression or None),
                    critical_note=case.critical_finding.note if case.critical_finding else None,
                    critical_open=bool(case.critical_finding and case.critical_finding.acknowledged_at is None),
                    follow_up_due=self._open_follow_up_due(case, cases),
                )
            )
        if relative_to is not None:
            # Comparable studies first, each group newest first (sort is stable).
            rows.sort(key=lambda r: not r.comparable)
        return PatientStudies(patient=patient, studies=rows)

    @staticmethod
    def _open_follow_up_due(case: CaseRecord, cases: list[CaseRecord]) -> date | None:
        plan = case.follow_up
        if plan is None or plan.dismissed_at is not None:
            return None
        # Same rule as the follow-up list (care_alerts), so both screens agree (#293).
        if follow_up_done_by(case, later_study_index(cases)) is not None:
            return None  # a newer study of this region was the control
        return plan.due_date

    def prior_for_report(self, case: CaseRecord) -> CaseRecord | None:
        """Most recent *approved* earlier study of the same patient, modality and region.

        Used as report context. No principal: the case itself was already authorized, and
        only cases from the same clinic (or the same unscoped demo data) are considered.
        """
        if not case.patient_id:
            return None
        current_key = self._sort_key(case)
        current_uid = _study_uid(case)
        best: CaseRecord | None = None
        for other in self._cases.query_cases(CaseQuery(patient_id=case.patient_id)):
            if (
                other.case_id == case.case_id
                # The same study uploaded again (a re-read, a test) is not an earlier exam.
                or (current_uid is not None and _study_uid(other) == current_uid)
                or other.patient_id != case.patient_id
                or other.clinic_id != case.clinic_id
                or other.modality != case.modality
                or other.anatomical_region != case.anatomical_region
                or self._approved(other) is None
                or self._sort_key(other) > current_key
            ):
                continue
            if best is None or self._sort_key(other) > self._sort_key(best):
                best = other
        return best

    # --- linking and matching -------------------------------------------------------------

    def resolve_for_new_case(self, patient_id: str | None, *, principal: AuthPrincipal | None) -> PatientRecord | None:
        """Validate the patient chosen in the new-case wizard."""
        if not patient_id:
            return None
        if principal is None:
            patient = self._store.get(patient_id)
            if patient is None or patient.merged_into:
                raise _NOT_FOUND
            return patient
        return self.get(patient_id, principal=principal)

    def remember_dicom_id(self, patient: PatientRecord, case: CaseRecord) -> None:
        dicom_id = (case.dicom_study.patient_id_synthetic if case.dicom_study else None) or ""
        dicom_id = dicom_id.strip()
        if not dicom_id:
            return
        # The caller may have resolved this patient before a concurrent edit or
        # another ingest. Never write the stale copy back over the current row.
        def change(current: PatientRecord) -> PatientRecord:
            if current.merged_into or dicom_id in current.dicom_patient_ids:
                return current
            return current.model_copy(update={
                "dicom_patient_ids": [*current.dicom_patient_ids, dicom_id][-20:],
                "updated_at": _now(),
            })

        with self._lock:
            self._store.mutate(patient.patient_id, change)

    def link_case(self, case: CaseRecord, patient_id: str | None, *, principal: AuthPrincipal) -> CaseRecord:
        """Point an existing case at a patient (or clear it). The caller saves the case."""
        self._assert_can_write(principal)
        if not patient_id:
            self._record("patient.unlink_case", principal, case.case_id, detail=case.patient_id)
            return case.model_copy(update={"patient_id": None})
        patient = self.get(patient_id, principal=principal)
        if self._isolation and principal.via != "disabled" and patient.clinic_id != case.clinic_id:
            # A case is only ever linked to a patient of its own clinic.
            raise _NOT_FOUND
        self.remember_dicom_id(patient, case)
        self._record("patient.link_case", principal, case.case_id, detail=patient_id)
        return case.model_copy(update={"patient_id": patient_id})

    def suggest_for_case(self, case: CaseRecord, *, principal: AuthPrincipal) -> list[PatientMatch]:
        if case.patient_id:
            return []
        dicom_id = (case.dicom_study.patient_id_synthetic if case.dicom_study else None) or ""
        dicom_id = dicom_id.strip()
        name = fold(case.patient_name)
        matches: list[PatientMatch] = []
        seen: set[str] = set()
        candidates = [
            p for p in reversed(self._store.list())
            if self._visible(p, principal) and (case.clinic_id is None or p.clinic_id in (None, case.clinic_id))
        ]
        if dicom_id:
            for p in candidates:
                if dicom_id in p.dicom_patient_ids:
                    matches.append(PatientMatch(patient=p, reason="dicom_patient_id"))
                    seen.add(p.patient_id)
        for p in candidates:
            if p.patient_id not in seen and name and fold(p.name) == name and p.species == case.species:
                matches.append(PatientMatch(patient=p, reason="name_species"))
        return matches[:5]

    # --- merge ----------------------------------------------------------------------------

    def backfill(self, *, principal: AuthPrincipal, apply: bool) -> PatientBackfill:
        """Create patient records for the manager's old unlinked cases (preview unless ``apply``)."""
        from app.patients_backfill import _ALL, backfill_patients

        if principal.via != "disabled" and principal.role not in MERGE_ROLES:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=api_error("patient_backfill_forbidden", "Only a clinic owner or admin can do this."),
            )
        scope: object = _ALL
        if principal.role == "clinic_owner" or (self._isolation and principal.role != "admin"):
            if not principal.clinic_id:
                raise HTTPException(
                    status_code=status.HTTP_403_FORBIDDEN,
                    detail=api_error("clinic_required", "This needs a clinic."),
                )
            scope = principal.clinic_id
        with self._lock:
            report = backfill_patients(self._cases, self._store, dry_run=not apply, clinic_id=scope)
        if apply and report.created:
            self._record(
                "patient.backfill",
                principal,
                "patients",
                detail=f"patients={report.created} cases={report.linked_cases}",
            )
        cap = 100
        return PatientBackfill(
            applied=apply,
            patients=report.created,
            cases=report.linked_cases,
            planned=[BackfillGroup(name=n, species=sp, cases=k) for _c, n, sp, k in report.planned[:cap]],
            ambiguous=[
                BackfillGroup(name=n, species=sp, breeds=b, owners=o) for _c, n, sp, b, o in report.ambiguous[:cap]
            ],
            existing=[BackfillGroup(name=n, species=sp, cases=k) for _c, n, sp, k in report.existing[:cap]],
        )

    def merge(self, keep_id: str, duplicate_id: str, *, principal: AuthPrincipal) -> PatientRecord:
        if principal.via != "disabled" and principal.role not in MERGE_ROLES:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=api_error("patient_merge_forbidden", "Only a clinic owner or admin can merge patients."),
            )
        if keep_id == duplicate_id:
            raise HTTPException(
                status_code=422, detail=api_error("patient_merge_same", "Choose two different patients.")
            )
        with self._lock:
            keep = self.get(keep_id, principal=principal)
            dup = self.get(duplicate_id, principal=principal)
            if keep.clinic_id != dup.clinic_id:
                raise HTTPException(
                    status_code=422,
                    detail=api_error("patient_merge_cross_clinic", "Patients of different clinics cannot be merged."),
                )
            moved = 0
            for case in self._cases.query_cases(CaseQuery(patient_id=duplicate_id)):
                if case.patient_id == duplicate_id:
                    self._cases.save_case(case.model_copy(update={"patient_id": keep_id}))
                    moved += 1
            ids = list(dict.fromkeys([*keep.dicom_patient_ids, *dup.dicom_patient_ids]))[-20:]
            keep = keep.model_copy(
                update={
                    "dicom_patient_ids": ids,
                    "microchip": keep.microchip or dup.microchip,
                    "clinic_patient_no": keep.clinic_patient_no or dup.clinic_patient_no,
                    "updated_at": _now(),
                }
            )
            self._store.save(keep)
            self._store.save(dup.model_copy(update={"merged_into": keep_id, "updated_at": _now()}))
        self._record("patient.merge", principal, keep_id, detail=f"{duplicate_id} ({moved} cases)")
        return keep


def _study_uid(case: CaseRecord) -> str | None:
    """StudyInstanceUID of the case's DICOM study, if any."""
    for holder in (case.dicom_study, case.study):
        uid = getattr(holder, "study_instance_uid", None) if holder is not None else None
        if uid:
            return str(uid)
    return None
