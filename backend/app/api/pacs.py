"""PACS / modality connection: DICOMweb STOW-RS receiver, inbox and connection key.

- ``POST /api/v1/dicomweb/studies``: the PACS sends studies here with the clinic's key
  (``Authorization: Bearer <key>`` or HTTP Basic with the key as password). No user session.
- ``/api/v1/pacs/inbox``: studies waiting for a veterinarian to open and confirm.
- ``/api/v1/pacs/connection``: the clinic's key (clinic owner / admin).
"""

from __future__ import annotations

import asyncio
from datetime import datetime
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Request, status
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict

from app.api.deps import get_container
from app.api.dicom import _MAX_FILE_BYTES, _MAX_FILES, _MAX_TOTAL_BYTES
from app.auth.deps import AuthPrincipal, require_auth, require_capability
from app.auth.rbac import CAP_CLINIC_MANAGE, CAP_DICOM
from app.auth.tenancy import can_access_owned
from app.container import AppContainer
from app.http_errors import api_error
from app.integrations.pacs import (
    PacsAuthError,
    StowFormatError,
    pacs_principal,
    pacs_scope,
    parse_stow_body,
    receive_instances,
    token_from_headers,
)
from app.security.audit import AuditOutcome
from app.services.ingestion_columns import PENDING, IngestionQuery

stow_router = APIRouter(prefix="/api/v1/dicomweb", tags=["dicomweb"])
router = APIRouter(prefix="/api/v1/pacs", tags=["pacs"], dependencies=[Depends(require_auth)])

DICOM_JSON = "application/dicom+json"


def _unauthorized() -> HTTPException:
    return HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail=api_error("pacs_unauthorized", "PACS bağlantı anahtarı geçersiz veya eksik."),
        headers={"WWW-Authenticate": 'Bearer realm="vetmind-dicomweb"'},
    )


async def _stow(request: Request, container: AppContainer) -> JSONResponse:
    try:
        scope = container.pacs_tokens.verify(token_from_headers(request.headers.get("authorization")))
    except PacsAuthError:
        container.audit.record(
            event_type="pacs.stow",
            actor="pacs:unknown",
            resource="dicomweb",
            outcome=AuditOutcome.DENIED,
            detail="invalid connection key",
        )
        raise _unauthorized() from None

    body = await request.body()
    if len(body) > _MAX_TOTAL_BYTES:
        raise HTTPException(status_code=413, detail=api_error("too_large", f"Request exceeds {_MAX_TOTAL_BYTES} bytes."))
    try:
        instances = parse_stow_body(request.headers.get("content-type"), body)
    except StowFormatError as exc:
        raise HTTPException(status_code=415, detail=api_error("stow_format", str(exc))) from exc
    if len(instances) > _MAX_FILES:
        raise HTTPException(status_code=413, detail=api_error("too_many_files", f"Too many instances (max {_MAX_FILES})."))
    if any(len(i) > _MAX_FILE_BYTES for i in instances):
        raise HTTPException(status_code=413, detail=api_error("file_too_large", f"An instance exceeds {_MAX_FILE_BYTES} bytes."))

    # Parsing, quarantine and classification are blocking work: keep the event loop free.
    result = await asyncio.to_thread(
        receive_instances,
        instances=instances,
        clinic_id=scope,
        dicom_service=container.dicom,
        repo=container.repo,
        quarantine=container.quarantine,
        max_files=_MAX_FILES,
        max_total_bytes=_MAX_TOTAL_BYTES,
    )
    container.audit.record(
        event_type="pacs.stow",
        actor=f"pacs:{scope or 'default'}",
        resource=",".join(result.ingest_ids) or "dicomweb",
        outcome=AuditOutcome.SUCCESS if result.stored else AuditOutcome.ERROR,
        clinic_id=pacs_principal(scope).clinic_id,
        detail=f"stored={len(result.stored)} failed={len(result.failed)}",
    )
    return JSONResponse(status_code=result.status_code(), content=result.as_dicom_json(), media_type=DICOM_JSON)


@stow_router.post("/studies", include_in_schema=True)
async def stow_studies(request: Request, container: AppContainer = Depends(get_container)) -> JSONResponse:
    return await _stow(request, container)


@stow_router.post("/studies/{study_uid}", include_in_schema=True)
async def stow_study(study_uid: str, request: Request, container: AppContainer = Depends(get_container)) -> JSONResponse:
    # The study UID in the path is advisory; each instance carries its own.
    return await _stow(request, container)


# ------------------------------------------------------------------------------- inbox


class PacsInboxItem(BaseModel):
    model_config = ConfigDict(extra="forbid")

    ingest_id: str
    patient_name: str
    species: str
    breed: Optional[str] = None
    study_description: Optional[str] = None
    study_date: Optional[str] = None
    modality: Optional[str] = None
    suggested_region: Optional[str] = None
    series_count: int = 0
    instance_count: int = 0
    received_parts: int = 0
    created_at: datetime
    last_received_at: Optional[datetime] = None
    blocked: bool = False
    block_reason: Optional[str] = None
    # More of a study already confirmed into this case (sent after it was opened).
    related_case_id: Optional[str] = None


@router.get("/inbox", response_model=list[PacsInboxItem], dependencies=[Depends(require_capability(CAP_DICOM))])
def pacs_inbox(
    container: AppContainer = Depends(get_container),
    principal: AuthPrincipal = Depends(require_auth),
) -> list[PacsInboxItem]:
    items: list[PacsInboxItem] = []
    isolation = container.settings.tenant_isolation
    # Every waiting PACS study (indexed), then the caller's own: the inbox has no size cap.
    for record in container.repo.query_ingestions(IngestionQuery(source="pacs", states=frozenset({PENDING}))):
        if not can_access_owned(principal, record, isolation=isolation):
            continue
        study = record.study
        cls = record.classification
        items.append(
            PacsInboxItem(
                ingest_id=record.ingest_id,
                patient_name=record.patient_name,
                species=record.species.value,
                breed=record.breed,
                study_description=study.study_description if study else None,
                study_date=study.study_date if study else None,
                modality=cls.suggested_modality.value if cls else None,
                suggested_region=cls.suggested_anatomical_region.value if cls else None,
                series_count=study.series_count if study else 0,
                instance_count=study.instance_count if study else 0,
                received_parts=record.received_parts,
                created_at=record.created_at,
                last_received_at=record.last_received_at,
                blocked=record.blocked,
                block_reason=record.block_reason,
                related_case_id=record.related_case_id,
            )
        )
    return items


@router.post(
    "/inbox/{ingest_id}/dismiss",
    status_code=status.HTTP_204_NO_CONTENT,
    dependencies=[Depends(require_capability(CAP_DICOM))],
)
def dismiss_inbox_item(
    ingest_id: str,
    container: AppContainer = Depends(get_container),
    principal: AuthPrincipal = Depends(require_auth),
) -> None:
    record = container.dicom.get_ingestion(ingest_id, principal=principal)
    if record.source != "pacs":
        raise HTTPException(status_code=404, detail=api_error("dicom_not_found", "DICOM ingestion not found."))
    record.dismissed = True
    container.repo.save_ingestion(record)


class PacsStatus(BaseModel):
    """What a vet may see: is the clinic connected and when did the PACS last send."""

    configured: bool
    last_used_at: Optional[str] = None


@router.get("/status", response_model=PacsStatus, dependencies=[Depends(require_capability(CAP_DICOM))])
def pacs_status(
    container: AppContainer = Depends(get_container),
    principal: AuthPrincipal = Depends(require_auth),
) -> PacsStatus:
    info = container.pacs_tokens.status(_scope(container, principal))
    return PacsStatus(configured=bool(info.get("configured")), last_used_at=info.get("last_used_at"))


# -------------------------------------------------------------------------- connection


class PacsConnection(BaseModel):
    configured: bool
    created_at: Optional[str] = None
    created_by: Optional[str] = None
    last_used_at: Optional[str] = None
    key_hint: Optional[str] = None
    stow_url: str
    token: Optional[str] = None  # only in the answer that creates it


def _scope(container: AppContainer, principal: AuthPrincipal) -> Optional[str]:
    return pacs_scope(principal, isolation=container.settings.tenant_isolation)


def _stow_url(container: AppContainer) -> str:
    return f"{container.settings.public_base_url.rstrip('/')}/api/v1/dicomweb"


def require_key_manager(principal: AuthPrincipal = Depends(require_auth)) -> AuthPrincipal:
    """The key belongs to the whole clinic: a vet inside a clinic may not replace it.

    Clinic owners and admins manage it; a vet without a clinic gets a key of their own
    (``pacs_scope``): studies sent with it reach only their inbox.
    """
    if principal.role in {"vet", "expert"} and principal.clinic_id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=api_error("pacs_owner_only", "PACS bağlantısını klinik sahibi yönetir."),
        )
    return principal


def _connection(container: AppContainer, clinic_id: Optional[str], token: Optional[str] = None) -> PacsConnection:
    return PacsConnection(**container.pacs_tokens.status(clinic_id), stow_url=_stow_url(container), token=token)


@router.get("/connection", response_model=PacsConnection, dependencies=[Depends(require_capability(CAP_CLINIC_MANAGE)), Depends(require_key_manager)])
def get_connection(
    container: AppContainer = Depends(get_container),
    principal: AuthPrincipal = Depends(require_auth),
) -> PacsConnection:
    return _connection(container, _scope(container, principal))


@router.post(
    "/connection/token",
    response_model=PacsConnection,
    dependencies=[Depends(require_capability(CAP_CLINIC_MANAGE)), Depends(require_key_manager)],
)
def create_token(
    container: AppContainer = Depends(get_container),
    principal: AuthPrincipal = Depends(require_auth),
) -> PacsConnection:
    token = container.pacs_tokens.create(_scope(container, principal), actor=principal.subject)
    container.audit.record(
        event_type="pacs.key_created",
        actor=principal.subject,
        resource="pacs-connection",
        clinic_id=principal.clinic_id,
    )
    return _connection(container, _scope(container, principal), token=token)


@router.delete(
    "/connection/token",
    response_model=PacsConnection,
    dependencies=[Depends(require_capability(CAP_CLINIC_MANAGE)), Depends(require_key_manager)],
)
def revoke_token(
    container: AppContainer = Depends(get_container),
    principal: AuthPrincipal = Depends(require_auth),
) -> PacsConnection:
    container.pacs_tokens.revoke(_scope(container, principal), actor=principal.subject)
    container.audit.record(
        event_type="pacs.key_revoked",
        actor=principal.subject,
        resource="pacs-connection",
        clinic_id=principal.clinic_id,
    )
    return _connection(container, _scope(container, principal))
