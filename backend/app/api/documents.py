from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile, status
from fastapi.concurrency import run_in_threadpool

from app.api.deps import get_document_service
from app.api.upload_reading import check_file_count, read_uploads
from app.auth.deps import require_auth, require_capability
from app.auth.principal import AuthPrincipal
from app.auth.rbac import CAP_DOCUMENTS
from app.auth.visibility import case_for_principal
from app.schemas.case import CaseRecord
from app.schemas.documents import (
    ConfirmDocumentRequest,
    DocumentIngestionRecord,
    DocumentUploadResponse,
)
from app.schemas.enums import AnatomicalRegion, ClinicalDocumentType, Modality, Species
from app.services.document_service import DocumentService

router = APIRouter(
    prefix="/api/v1/documents",
    tags=["documents"],
    dependencies=[Depends(require_auth), Depends(require_capability(CAP_DOCUMENTS))],
)

_MAX_FILES = 20
_MAX_FILE_BYTES = 15 * 1024 * 1024


@router.post("/upload", response_model=DocumentUploadResponse, status_code=status.HTTP_201_CREATED)
async def upload_documents(
    files: list[UploadFile] = File(..., description="PDF / JPG / PNG / text files"),
    patient_name: str = Form(..., min_length=1, max_length=120),
    species: Species = Form(...),
    breed: str | None = Form(default=None, max_length=120),
    clinical_history: str | None = Form(default=None, max_length=10_000),
    referring_clinic: str | None = Form(default=None, max_length=200),
    modality_hint: Modality = Form(default=Modality.OTHER),
    anatomical_region_hint: AnatomicalRegion = Form(default=AnatomicalRegion.UNKNOWN),
    # One per file, in the same order; "" for a file without a label (#288).
    document_types: list[str] = Form(default_factory=list),
    service: DocumentService = Depends(get_document_service),
    principal: AuthPrincipal = Depends(require_auth),
) -> DocumentUploadResponse:
    check_file_count(files, _MAX_FILES)
    if len(document_types) > len(files):
        raise HTTPException(status_code=422, detail="More document types than files.")
    try:
        labels = [ClinicalDocumentType(v) if v else None for v in document_types]
    except ValueError as exc:
        raise HTTPException(status_code=422, detail="Unknown document type.") from exc
    parsed = await read_uploads(
        files, max_files=_MAX_FILES, max_file_bytes=_MAX_FILE_BYTES, default_name="unnamed.bin"
    )
    # Parsing, malware scan, encryption and classification are blocking work: off the event loop.
    return await run_in_threadpool(
        service.upload,
        files=parsed,
        patient_name=patient_name,
        species=species,
        breed=breed,
        clinical_history=clinical_history,
        referring_clinic=referring_clinic,
        modality_hint=modality_hint,
        anatomical_region_hint=anatomical_region_hint,
        document_types=labels,
        principal=principal,
    )


@router.get("/ingestions/{ingest_id}", response_model=DocumentIngestionRecord)
def get_document_ingestion(
    ingest_id: str,
    service: DocumentService = Depends(get_document_service),
    principal: AuthPrincipal = Depends(require_auth),
) -> DocumentIngestionRecord:
    return service.get_ingestion(ingest_id, principal=principal)


@router.post("/ingestions/{ingest_id}/confirm", response_model=CaseRecord)
def confirm_document_ingestion(
    ingest_id: str,
    payload: ConfirmDocumentRequest,
    service: DocumentService = Depends(get_document_service),
    principal: AuthPrincipal = Depends(require_auth),
) -> CaseRecord:
    return case_for_principal(service.confirm(ingest_id, payload, principal=principal), principal)
