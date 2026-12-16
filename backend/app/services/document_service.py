"""PDF / JPG / PNG / text upload → quarantine → multimodal stub case."""

from __future__ import annotations

from collections.abc import Callable
from uuid import uuid4

from fastapi import HTTPException, status

from app.auth.principal import AuthPrincipal
from app.auth.tenancy import assert_case_access, can_access_owned
from app.ingest.documents import DefaultDocumentTextAdapter, DocumentTextAdapter, extract_document_text
from app.ingest.filetype import detect_file_kind
from app.models.model_input_builder import build_imaging_model_input
from app.routing.capabilities import ModelCapability, default_capabilities
from app.schemas.case import CaseRecord
from app.schemas.dicom import QuarantineObjectRef
from app.schemas.documents import (
    CaseDocumentContext,
    ConfirmDocumentRequest,
    DocumentIngestionRecord,
    DocumentUploadResponse,
    ExtractedDocument,
)
from app.schemas.enums import (
    AnatomicalRegion,
    CaseLifecycleStatus,
    ClinicalDocumentType,
    FileContentKind,
    MockScenario,
    Modality,
    Species,
)
from app.schemas.findings import StudyInfo
from app.services.repository import CaseRepository
from app.services.upload_scan import scan_uploads_or_raise
from app.storage.malware_scan import MalwareScanner
from app.storage.quarantine import QuarantineStore


class DocumentService:
    def __init__(
        self,
        repo: CaseRepository,
        quarantine: QuarantineStore,
        *,
        capabilities: list[ModelCapability] | None = None,
        tenant_isolation: bool = False,
        document_adapter: DocumentTextAdapter | None = None,
        malware_scanner: MalwareScanner | None = None,
    ) -> None:
        # Set by the container: the clinic's own name for new cases (app/services/clinic_names.py).
        self.clinic_name: Callable[[str | None], str | None] = lambda _clinic_id: None
        self._repo = repo
        self._malware_scanner = malware_scanner
        self._quarantine = quarantine
        self._capabilities = (
            list(capabilities) if capabilities is not None else list(default_capabilities())
        )
        self._tenant_isolation = tenant_isolation
        self._document_adapter = document_adapter or DefaultDocumentTextAdapter()

    def upload(
        self,
        *,
        files: list[tuple[str, bytes]],
        patient_name: str,
        species: Species,
        breed: str | None = None,
        clinical_history: str | None = None,
        referring_clinic: str | None = None,
        modality_hint: Modality = Modality.OTHER,
        anatomical_region_hint: AnatomicalRegion = AnatomicalRegion.UNKNOWN,
        document_types: list[ClinicalDocumentType | None] | None = None,
        principal: AuthPrincipal | None = None,
    ) -> DocumentUploadResponse:
        scan_uploads_or_raise(self._malware_scanner, files)
        owner = principal.subject if principal and principal.via != "disabled" else None
        clinic = principal.clinic_id if principal and principal.via != "disabled" else None

        if not files:
            ingest_id = f"doc-{uuid4().hex[:12]}"
            record = DocumentIngestionRecord(
                ingest_id=ingest_id,
                patient_name=patient_name.strip(),
                species=species,
                breed=breed,
                clinical_history=clinical_history,
                referring_clinic=referring_clinic,
                modality_hint=modality_hint,
                anatomical_region_hint=anatomical_region_hint,
                blocked=True,
                block_reason="No documents uploaded.",
                owner_subject=owner,
                clinic_id=clinic,
            )
            self._repo.save_document_ingestion(record)
            return DocumentUploadResponse(
                ingest_id=ingest_id,
                blocked=True,
                block_reason=record.block_reason,
                documents=[],
                quarantined_file_count=0,
            )

        kinds = [detect_file_kind(name, data) for name, data in files]
        if any(k == FileContentKind.DICOM for k in kinds):
            raise HTTPException(
                status_code=422,
                detail="DICOM files must use /api/v1/dicom/upload. Document ingest accepts PDF/JPG/PNG/text.",
            )
        if all(k == FileContentKind.UNKNOWN for k in kinds):
            raise HTTPException(
                status_code=422,
                detail="Could not detect a supported document type (PDF, JPG, PNG, or text).",
            )

        # Mixed upload: keep only the supported documents. An unknown file is reported back by
        # name, but never stored, counted or used as context for the case (#304).
        labels: list[ClinicalDocumentType | None] = list(document_types or []) + [None] * len(files)
        rejected = [name for (name, _), k in zip(files, kinds, strict=True) if k == FileContentKind.UNKNOWN]
        kept = [(f, k, lab) for f, k, lab in zip(files, kinds, labels, strict=False) if k != FileContentKind.UNKNOWN]
        files = [f for f, _, _ in kept]
        kinds = [k for _, k, _ in kept]
        labels = [lab for _, _, lab in kept]

        ingest_id = f"doc-{uuid4().hex[:12]}"
        stored = self._quarantine.store_files(
            ingest_id,
            files,
            content_kinds=[k.value for k in kinds],
        )
        documents: list[ExtractedDocument] = []
        for (filename, data), kind, ref, label in zip(files, kinds, stored, labels, strict=True):
            text, truncated = extract_document_text(
                kind, data, filename, adapter=self._document_adapter
            )
            documents.append(
                ExtractedDocument(
                    filename=filename,
                    content_kind=kind,
                    document_type=label,
                    quarantine_relative_path=ref.relative_path,
                    extracted_text=text,
                    text_truncated=truncated,
                    char_count=len(text or ""),
                )
            )

        q_refs = [
            QuarantineObjectRef(
                original_filename=r.original_filename,
                stored_filename=r.stored_filename,
                relative_path=r.relative_path,
                size_bytes=r.size_bytes,
                sha256=r.sha256,
                content_kind=r.content_kind,
            )
            for r in stored
        ]
        quarantine_dir = str(self._quarantine.ingest_dir(ingest_id))
        record = DocumentIngestionRecord(
            ingest_id=ingest_id,
            patient_name=patient_name.strip(),
            species=species,
            breed=breed,
            clinical_history=clinical_history,
            referring_clinic=referring_clinic,
            modality_hint=modality_hint,
            anatomical_region_hint=anatomical_region_hint,
            documents=documents,
            quarantined_files=q_refs,
            quarantine_dir=quarantine_dir,
            owner_subject=owner,
            clinic_id=clinic,
        )
        self._repo.save_document_ingestion(record)
        return DocumentUploadResponse(
            ingest_id=ingest_id,
            blocked=False,
            documents=documents,
            quarantine_dir=quarantine_dir,
            quarantined_file_count=len(q_refs),
            rejected_files=rejected,
        )

    def get_ingestion(
        self, ingest_id: str, *, principal: AuthPrincipal | None = None
    ) -> DocumentIngestionRecord:
        record = self._repo.get_document_ingestion(ingest_id)
        if record is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND, detail="Document ingestion not found."
            )
        if principal is not None and not can_access_owned(
            principal, record, isolation=self._tenant_isolation
        ):
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND, detail="Document ingestion not found."
            )
        return record

    def confirm(
        self,
        ingest_id: str,
        payload: ConfirmDocumentRequest,
        *,
        principal: AuthPrincipal | None = None,
    ) -> CaseRecord:
        record = self.get_ingestion(ingest_id, principal=principal)
        if record.blocked:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=record.block_reason or "Blocked document ingestion cannot create a case.",
            )
        if record.accepted and record.case_id:
            existing = self._repo.get_case(record.case_id)
            if existing is not None:
                if principal is not None:
                    assert_case_access(principal, existing, isolation=self._tenant_isolation)
                return existing
        if not record.documents:
            raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="No documents to confirm.")

        modality = payload.modality or record.modality_hint or Modality.OTHER
        region = payload.anatomical_region or record.anatomical_region_hint or AnatomicalRegion.UNKNOWN
        # Multimodal stub accepts OTHER/UNKNOWN; router matches mock-multimodal-vlm-v1.
        patient_name = (payload.patient_name or record.patient_name).strip()
        clinical_history = (
            payload.clinical_history if payload.clinical_history is not None else record.clinical_history
        )

        combined_parts = [
            f"--- {d.filename} ({d.content_kind.value}) ---\n{(d.extracted_text or '').strip()}"
            for d in record.documents
        ]
        combined = "\n\n".join(p for p in combined_parts if p.strip())
        preview = combined[:4000] + ("…[truncated]" if len(combined) > 4000 else "")

        doc_ctx = CaseDocumentContext(
            document_ingest_id=record.ingest_id,
            documents=record.documents,
            combined_text_preview=preview or None,
        )
        history_bits = [
            clinical_history or "Case created from document ingest (no imaging diagnosis).",
            f"Attached {len(record.documents)} document(s) in quarantine.",
        ]
        case = CaseRecord(
            case_id=f"case-{uuid4().hex[:12]}",
            patient_name=patient_name,
            species=record.species,
            breed=record.breed,
            patient_age_years=payload.patient_age_years,
            modality=modality,
            anatomical_region=region,
            clinical_history=" ".join(history_bits),
            clinical_history_structured=payload.clinical_history_structured,
            priority=payload.priority or "normal",
            referring_clinic=record.referring_clinic
            or self.clinic_name(
                record.clinic_id or (principal.clinic_id if principal and principal.via != "disabled" else None)
            ),
            owner_subject=record.owner_subject
            or (principal.subject if principal and principal.via != "disabled" else None),
            clinic_id=record.clinic_id
            or (principal.clinic_id if principal and principal.via != "disabled" else None),
            scenario=MockScenario.DOCUMENT_CONTEXT,
            study=StudyInfo(
                description="Document-context case (PDF/JPG/PNG/text). No DICOM study.",
                dicom_available=False,
                metadata_only=True,
            ),
            quarantine_dir=record.quarantine_dir,
            document_context=doc_ctx,
            classification_confirmed=True,
            classification_source="veterinarian" if modality != Modality.OTHER or region != AnatomicalRegion.UNKNOWN else None,
            status=CaseLifecycleStatus.CREATED,
        )
        # F4: live capabilities so prepared_for_models includes remote Vision when registered.
        case.model_input = build_imaging_model_input(case, capabilities=self._capabilities)
        saved = self._repo.save_case(case)
        record.accepted = True
        record.case_id = saved.case_id
        self._repo.save_document_ingestion(record)
        return saved
