"""DICOM upload → quarantine → classification confirmation → Case bridge."""

from __future__ import annotations

from collections import Counter
from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime
from typing import Any
from uuid import uuid4

from fastapi import HTTPException, status

from app.auth.principal import AuthPrincipal
from app.auth.tenancy import assert_case_access, can_access_owned
from app.dicom.clinic_corrections import apply_learned, header_key, learn_from_corrections
from app.dicom.ingest import ingest_parsed
from app.dicom.llm_classifier import MetadataLLMClassifier
from app.dicom.parser import ParsedInstance, parse_dicom_bytes
from app.feedback.store import FeedbackStore
from app.http_errors import api_error
from app.integrations.pacs import pacs_owner
from app.models.model_input_builder import build_imaging_model_input
from app.routing.capabilities import ModelCapability, default_capabilities
from app.schemas.case import CaseRecord
from app.schemas.dicom import (
    ConfirmClassificationRequest,
    DicomIngestionRecord,
    DicomUploadResponse,
    QuarantineObjectRef,
)
from app.schemas.dicom import utcnow as _utcnow
from app.schemas.enums import (
    AnatomicalRegion,
    CaseLifecycleStatus,
    Modality,
    Species,
)
from app.schemas.findings import StudyInfo
from app.security.audit import AuditLogger, AuditOutcome
from app.services.owner_contact import clean_owner_name
from app.services.repository import CaseRepository
from app.services.upload_scan import scan_uploads_or_raise
from app.storage.key_lock import KeyLock, record_inbox_key
from app.storage.malware_scan import MalwareScanner
from app.storage.quarantine import QuarantineStore

# Regions the mock automated pipeline can route today.
_ROUTABLE_REGIONS = frozenset(
    {
        AnatomicalRegion.BRAIN,
        AnatomicalRegion.CERVICAL,
        AnatomicalRegion.THORAX,
        AnatomicalRegion.THORACOLUMBAR,
    }
)
_ROUTABLE_MODALITIES = frozenset({Modality.MR, Modality.CT, Modality.XR})


def _held_paths(record: DicomIngestionRecord | None) -> tuple[str, ...]:
    return tuple(ref.relative_path for ref in record.quarantined_files) if record is not None else ()


@dataclass(frozen=True)
class ClassifiedPart:
    """A study part read and classified before the study's lock is taken (#345).

    Valid only for the entry state it was made against: the files the entry held then
    (``base_paths``) and the new files (``names``). ``parsed`` is that entry's instances
    followed by the new ones, the order the quarantine keeps.
    """

    base_paths: tuple[str, ...]
    names: tuple[str, ...]
    parsed: list[ParsedInstance]
    result: Any


class DicomService:
    def __init__(
        self,
        repo: CaseRepository,
        quarantine: QuarantineStore,
        *,
        capabilities: list[ModelCapability] | None = None,
        tenant_isolation: bool = False,
        audit: AuditLogger | None = None,
        malware_scanner: MalwareScanner | None = None,
        feedback: FeedbackStore | None = None,
        metadata_classifier: MetadataLLMClassifier | None = None,
        inbox_lock: KeyLock | None = None,
    ) -> None:
        # Set by the container: the clinic's own name for new cases (app/services/clinic_names.py).
        self.clinic_name: Callable[[str | None], str | None] = lambda _clinic_id: None
        self._repo = repo
        # Per PACS study (or upload), across API processes with PostgreSQL (#345).
        self.inbox_lock = inbox_lock or KeyLock()
        self._quarantine = quarantine
        self._feedback = feedback
        # Optional LLM signal for the classifier (VETMIND_CLASSIFIER_LLM); None = rules only.
        self._metadata_classifier = metadata_classifier
        # Live router capabilities when provided (includes optional remote Vision id).
        self._capabilities = list(capabilities) if capabilities is not None else list(default_capabilities())
        self._tenant_isolation = tenant_isolation
        self._audit = audit
        self._patients = None
        self._malware_scanner = malware_scanner
        self._auth_users: dict | None = None
        self._workflow_store: object | None = None

    def bind_owner_directory(self, *, auth_users: dict | None, workflow_store: object | None) -> None:
        self._auth_users = auth_users
        self._workflow_store = workflow_store

    def upload(
        self,
        *,
        files: list[tuple[str, bytes]],
        patient_name: str,
        species: Species,
        breed: str | None = None,
        clinical_history: str | None = None,
        referring_clinic: str | None = None,
        principal: AuthPrincipal | None = None,
        ingest_id: str | None = None,
        source: str = "upload",
        created_at: datetime | None = None,
        received_parts: int = 0,
        append_to: DicomIngestionRecord | None = None,
        prescanned: bool = False,
        classified: ClassifiedPart | None = None,
    ) -> DicomUploadResponse:
        """Validate, classify and quarantine one study.

        ``append_to`` adds ``files`` to that existing ingestion (a PACS study arriving in
        parts, same ``ingest_id``): only the new files are scanned, scrubbed, encrypted and
        written; the earlier ones are read back from a parsed-header cache, so each part
        costs what it brings rather than the whole study again. ``source`` /
        ``received_parts`` describe the ingestion. ``classified`` is the result of
        ``classify_part`` for these files; it is used only if it still fits ``append_to``.
        """
        if not prescanned:  # PACS scans a part before it takes the study's lock
            scan_uploads_or_raise(self._malware_scanner, files)
        if append_to is not None:
            ingest_id = append_to.ingest_id
        ingest_id = ingest_id or f"dicom-{uuid4().hex[:12]}"
        if principal is None or principal.via == "disabled":
            owner = None
        elif principal.via == "pacs":
            owner = pacs_owner(principal)  # the vet behind a user-scoped key, else nobody
        else:
            owner = principal.subject
        clinic = principal.clinic_id if principal and principal.via != "disabled" else None
        if classified is None or not self.part_still_fits(classified, append_to, files):
            classified = self.classify_part(files, append_to=append_to, principal=principal)
        parsed, result = classified.parsed, classified.result
        from app.storage.quarantine import DeidentificationError

        try:
            new_refs = self._quarantine.store_files(
                ingest_id,
                files,
                content_kinds=["dicom"] * len(files),
                append=append_to is not None,
            )
        except DeidentificationError as exc:
            # Identity scrub is on and a file could not be scrubbed: refused, never stored raw.
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail=api_error(
                    "dicom_not_deidentifiable",
                    f"{exc} The file was not stored; export it again from the device or PACS.",
                ),
            ) from exc
        earlier_refs = list(append_to.quarantined_files) if append_to is not None else []
        stored: list = earlier_refs + list(new_refs)
        if stored:
            self._save_parsed(ingest_id, stored, parsed)

        # Attach each instance's quarantine path. ``stored`` keeps upload order, so the upload
        # index is exact; the file name is only a fallback and is skipped when it repeats
        # (two series often both hold IM000001.dcm).
        if result.study is not None and stored:
            name_counts = Counter(ref.original_filename for ref in stored)
            by_name = {ref.original_filename: ref for ref in stored if name_counts[ref.original_filename] == 1}
            for series in result.study.series:
                for inst in series.instances:
                    idx = inst._upload_index
                    if idx is not None and 0 <= idx < len(stored):
                        ref = stored[idx]
                    else:
                        ref = by_name.get(inst.filename or "")
                    if ref is not None:
                        inst.quarantine_relative_path = ref.relative_path

        q_refs = earlier_refs + [
            QuarantineObjectRef(
                original_filename=r.original_filename,
                stored_filename=r.stored_filename,
                relative_path=r.relative_path,
                size_bytes=r.size_bytes,
                sha256=r.sha256,
                content_kind=r.content_kind,
            )
            for r in new_refs
        ]
        quarantine_dir = str(self._quarantine.ingest_dir(ingest_id)) if stored else None

        record = DicomIngestionRecord(
            ingest_id=ingest_id,
            patient_name=patient_name.strip(),
            species=species,
            breed=breed,
            clinical_history=clinical_history,
            referring_clinic=referring_clinic,
            owner_subject=owner,
            clinic_id=clinic,
            study=result.study,
            issues=result.issues,
            classification=result.classification,
            blocked=result.blocked,
            block_reason=result.block_reason,
            quarantine_dir=quarantine_dir,
            quarantined_files=q_refs,
            source=source,
            received_parts=received_parts,
            last_received_at=_utcnow() if source == "pacs" else None,
            # The record is built anew for every part; what is known about the earlier ones stays.
            related_case_id=append_to.related_case_id if append_to is not None else None,
        )
        if created_at is not None:
            record.created_at = created_at
        self._repo.save_ingestion(record)
        if self._audit is not None and principal is not None:
            self._audit.record(
                event_type="dicom.upload",
                actor=principal.subject,
                resource=ingest_id,
                outcome=AuditOutcome.SUCCESS,
                clinic_id=clinic,
                detail=f"files={len(files)}",
            )
        return DicomUploadResponse(
            ingest_id=ingest_id,
            blocked=result.blocked,
            block_reason=result.block_reason,
            issues=result.issues,
            study=result.study,
            classification=result.classification,
            quarantine_dir=quarantine_dir,
            quarantined_file_count=len(q_refs),
        )

    def classify_part(
        self,
        files: list[tuple[str, bytes]],
        *,
        append_to: DicomIngestionRecord | None,
        principal: AuthPrincipal | None,
    ) -> ClassifiedPart:
        """Read and classify ``files`` as an addition to ``append_to`` (or a new entry).

        Writes nothing, so a PACS receive can run it before taking the study's lock and a
        confirmation of the same study is not kept waiting by a slow classification.
        """
        clinic = principal.clinic_id if principal and principal.via != "disabled" else None
        earlier = self._earlier_parsed(append_to) if append_to is not None else []
        parsed = earlier + [parse_dicom_bytes(data, name) for name, data in files]
        result = ingest_parsed(parsed, llm_classifier=self._metadata_classifier)
        if self._feedback is not None and result.classification is not None and not result.blocked:
            # The clinic's own earlier corrections for studies with the same headers (ISS-CLS-03).
            events = self._feedback.list_events(clinic_id=clinic, limit=10_000)
            if clinic is None:  # auth off (demo): only corrections made without a clinic
                events = [e for e in events if e.clinic_id is None]
            learned = learn_from_corrections(events, key=header_key(result.study))
            result.classification = apply_learned(result.classification, learned)
        return ClassifiedPart(_held_paths(append_to), tuple(name for name, _ in files), parsed, result)

    @staticmethod
    def part_still_fits(
        part: ClassifiedPart, append_to: DicomIngestionRecord | None, files: list[tuple[str, bytes]]
    ) -> bool:
        """True while the entry still holds what it held when ``part`` was classified."""
        return part.base_paths == _held_paths(append_to) and part.names == tuple(name for name, _ in files)

    # Parsed headers of an ingestion's files, in quarantine order (encrypted sidecar).
    _PARSED_SIDECAR = "parsed_headers"

    def _save_parsed(self, ingest_id: str, refs: list, parsed: list[ParsedInstance]) -> None:
        rows = []
        for ref, item in zip(refs, parsed):
            row = dict(vars(item))  # flat dataclass: a shallow copy is enough
            row["modality"] = item.modality.value if item.modality else None
            row["extras"] = {}
            if self._quarantine.scrub_identity:
                # The cache says what the stored (scrubbed) file says, never the raw identity.
                row["patient_name"], row["patient_id"], row["accession_number"] = "ANONYMIZED", "ANON", None
            rows.append({"path": ref.relative_path, "parsed": row})
        self._quarantine.save_sidecar(ingest_id, self._PARSED_SIDECAR, rows)

    def _earlier_parsed(self, record: DicomIngestionRecord) -> list[ParsedInstance]:
        """Headers of the files the ingestion already holds; re-read only if the cache is off."""
        refs = record.quarantined_files
        rows = self._quarantine.load_sidecar(record.ingest_id, self._PARSED_SIDECAR)
        if isinstance(rows, list) and [r.get("path") for r in rows] == [ref.relative_path for ref in refs]:
            out = []
            for r in rows:
                data = dict(r["parsed"])
                data["modality"] = Modality(data["modality"]) if data.get("modality") else None
                out.append(ParsedInstance(**data))
            return out
        out = []
        for ref in refs:
            try:
                _, raw = self._quarantine.read_file(ref.relative_path)
            except (FileNotFoundError, ValueError):
                raw = b""
            out.append(parse_dicom_bytes(raw, ref.original_filename))
        return out

    def get_ingestion(
        self, ingest_id: str, *, principal: AuthPrincipal | None = None
    ) -> DicomIngestionRecord:
        record = self._repo.get_ingestion(ingest_id)
        if record is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=api_error("dicom_not_found", "DICOM ingestion not found."),
            )
        if principal is not None and not can_access_owned(
            principal, record, isolation=self._tenant_isolation
        ):
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=api_error("dicom_not_found", "DICOM ingestion not found."),
            )
        return record

    def bind_patients(self, service) -> None:
        """Issue #108: patient records (link the confirmed study to a chosen patient)."""
        self._patients = service

    def confirm(
        self,
        ingest_id: str,
        payload: ConfirmClassificationRequest,
        *,
        principal: AuthPrincipal | None = None,
    ) -> CaseRecord:
        """Open the case for an ingestion, once: confirming it again returns the same case."""
        with self.inbox_lock.hold(self.inbox_key_of(ingest_id)):
            return self._confirm(ingest_id, payload, principal=principal)

    def inbox_key_of(self, ingest_id: str) -> str:
        """The lock key of an ingestion; access is checked inside the lock."""
        return record_inbox_key(self._repo.get_ingestion(ingest_id), ingest_id)

    def dismiss_from_inbox(self, ingest_id: str, *, principal: AuthPrincipal | None = None) -> None:
        """Hide a PACS study from the inbox; its files stay until retention removes them."""
        with self.inbox_lock.hold(self.inbox_key_of(ingest_id)):
            record = self.get_ingestion(ingest_id, principal=principal)
            if record.source != "pacs":
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail=api_error("dicom_not_found", "DICOM ingestion not found."),
                )
            record.dismissed = True
            self._repo.save_ingestion(record)

    def _confirm(
        self,
        ingest_id: str,
        payload: ConfirmClassificationRequest,
        *,
        principal: AuthPrincipal | None,
    ) -> CaseRecord:
        # Pet owners may quarantine-upload only; clinical case binding requires vet (or demo/service).
        if (
            principal is not None
            and principal.via == "jwt"
            and principal.role == "owner"
        ):
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=api_error(
                    "owner_cannot_confirm",
                    "Pet owners attach DICOM to imaging submissions; "
                    "a veterinarian must verify and open the clinical case.",
                ),
            )
        record = self.get_ingestion(ingest_id, principal=principal)
        if record.blocked:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=api_error(
                    "ingestion_blocked",
                    record.block_reason or "Blocked DICOM ingestion cannot create a case.",
                ),
            )
        if record.study is None or record.classification is None:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=api_error(
                    "ingestion_incomplete",
                    "Ingestion has no validated study/classification to confirm.",
                ),
            )
        if record.accepted and record.case_id:
            existing = self._repo.get_case(record.case_id)
            if existing is not None:
                if principal is not None:
                    assert_case_access(principal, existing, isolation=self._tenant_isolation)
                return existing

        classification = record.classification
        override = False
        if payload.accept_suggestion:
            modality = classification.suggested_modality
            region = classification.suggested_anatomical_region
            confidence_value = classification.confidence.value
            status_value = classification.classification_status.value
            rationale = list(classification.rationale)
        else:
            if payload.modality is None or payload.anatomical_region is None:
                raise HTTPException(
                    status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                    detail="When accept_suggestion is false, modality and anatomical_region are required.",
                )
            modality = payload.modality
            region = payload.anatomical_region
            override = True
            confidence_value = "unknown"
            status_value = "ambiguous"
            rationale = list(classification.rationale) + [
                (
                    f"Sınıflandırma elle değiştirildi (manual override): modalite {modality.value}, "
                    f"bölge {region.value} (öneri {classification.suggested_modality.value} / "
                    f"{classification.suggested_anatomical_region.value} idi)."
                )
            ]

        if modality not in _ROUTABLE_MODALITIES:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=api_error(
                    "unsupported_modality",
                    "Confirmed modality is unsupported for the mock imaging pipeline "
                    "(use MR/CT/XR; CR/DX/DR map to XR).",
                ),
            )
        if region not in _ROUTABLE_REGIONS:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=api_error(
                    "unsupported_region",
                    "Confirmed anatomical region must be BRAIN, CERVICAL, THORAX or THORACOLUMBAR "
                    "for automated routing. Use manual synthetic CaseCreate if you need OTHER/UNKNOWN demos.",
                ),
            )
        if modality == Modality.XR and region != AnatomicalRegion.THORAX:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=api_error("xr_thorax_only", "XR mock pipeline currently routes THORAX only."),
            )
        if modality in {Modality.MR, Modality.CT} and region == AnatomicalRegion.THORAX:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=api_error(
                    "mr_ct_no_thorax",
                    "MR/CT mock pipeline currently routes BRAIN, CERVICAL or THORACOLUMBAR (not THORAX).",
                ),
            )

        patient_name = (payload.patient_name or record.patient_name).strip()
        clinical_history = payload.clinical_history if payload.clinical_history is not None else record.clinical_history
        study = record.study

        case = CaseRecord(
            case_id=f"case-{uuid4().hex[:12]}",
            patient_name=patient_name,
            species=payload.species if payload.species is not None else record.species,
            breed=payload.breed if "breed" in payload.model_fields_set else record.breed,
            patient_age_years=payload.patient_age_years,
            clinical_history_structured=payload.clinical_history_structured,
            priority=payload.priority,
            modality=modality,
            anatomical_region=region,
            clinical_history=clinical_history or None,
            referring_clinic=record.referring_clinic
            or self.clinic_name(
                record.clinic_id or (principal.clinic_id if principal and principal.via != "disabled" else None)
            ),
            owner_subject=record.owner_subject
            or (principal.subject if principal and principal.via != "disabled" else None),
            clinic_id=record.clinic_id
            or (principal.clinic_id if principal and principal.via != "disabled" else None),
            study=StudyInfo(
                study_id=study.study_instance_uid,
                study_instance_uid=study.study_instance_uid,
                description=study.study_description,
                accession=study.accession_number,
                dicom_available=True,
                series_count=study.series_count,
                instance_count=study.instance_count,
                metadata_only=True,
                classification_confidence=confidence_value,
                classification_status=status_value,
                classification_override=override,
                classification_rationale=rationale,
            ),
            dicom_study=study,
            dicom_ingest_id=record.ingest_id,
            quarantine_dir=record.quarantine_dir,
            classification_confirmed=True,
            imaging_source_permission_verified=bool(payload.imaging_source_permission_verified),
            imaging_analysis_consent_verified=bool(payload.imaging_analysis_consent_verified),
            status=CaseLifecycleStatus.CREATED,
        )
        # Optional owner name only; owners are never linked or emailed (B2B).
        owner_name = clean_owner_name(payload.owner_name)
        if owner_name is not None:
            case.owner_contact_name = owner_name
        patient = None
        if self._patients is not None and payload.patient_id:
            patient = self._patients.resolve_for_new_case(payload.patient_id, principal=principal)
            case.patient_id = patient.patient_id
        # F4: use live capability list so prepared_for_models includes remote Vision when registered.
        case.model_input = build_imaging_model_input(case, capabilities=self._capabilities)
        saved = self._repo.save_case(case)
        if patient is not None:
            self._patients.remember_dicom_id(patient, saved)
        record.accepted = True
        record.case_id = saved.case_id
        self._repo.save_ingestion(record)
        if (
            self._feedback is not None
            and override
            and (
                modality != classification.suggested_modality
                or region != classification.suggested_anatomical_region
            )
        ):
            actor = (
                principal.subject
                if principal and principal.via != "disabled"
                else "demo-anonymous"
            )
            clinic = (
                principal.clinic_id
                if principal and principal.via != "disabled"
                else record.clinic_id
            )
            self._feedback.record_classification_correction(
                ingest_id=record.ingest_id,
                case_id=saved.case_id,
                actor=actor,
                clinic_id=clinic,
                suggested_modality=classification.suggested_modality.value,
                suggested_anatomical_region=classification.suggested_anatomical_region.value,
                confirmed_modality=modality.value,
                confirmed_anatomical_region=region.value,
                header_key=header_key(study),
            )
        return saved
