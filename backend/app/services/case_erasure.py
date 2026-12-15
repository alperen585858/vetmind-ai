"""What a permanent case delete (KVKK erasure) removes besides the case row (#339).

The uploaded study and documents of a case live in the quarantine store, and their
ingestion records hold the parsed headers (patient name, DICOM tags). Retention never
removes them once they are linked to a case, so the delete has to.
"""

from __future__ import annotations

import logging
from dataclasses import dataclass, field

from app.schemas.case import CaseRecord
from app.services.ingestion_columns import IngestionQuery

_log = logging.getLogger(__name__)


@dataclass
class ErasureResult:
    removed: list[str] = field(default_factory=list)
    kept_other_case: list[str] = field(default_factory=list)
    failed: list[str] = field(default_factory=list)

    def summary(self) -> str:
        parts = [f"ingests removed={len(self.removed)}"]
        if self.kept_other_case:
            parts.append(f"kept (other case)={','.join(self.kept_other_case)}")
        if self.failed:
            parts.append(f"failed={','.join(self.failed)}")
        return "; ".join(parts)


def linked_ingest_ids(repo, case: CaseRecord) -> list[str]:  # noqa: ANN001 — CaseRepository
    """Every ingest the case points at, plus late PACS parts of its study that name it."""
    ordered: list[str] = []
    ctx = case.document_context
    for ingest_id in (
        case.dicom_ingest_id,
        *((ctx.document_ingest_id, *ctx.additional_ingest_ids) if ctx is not None else ()),
        *(a.ingest_id for a in case.attachment_refs),
    ):
        if ingest_id and ingest_id not in ordered:
            ordered.append(ingest_id)
    study_uid = case.dicom_study.study_instance_uid if case.dicom_study is not None else None
    if study_uid:
        for record in repo.query_ingestions(IngestionQuery(study_uid=study_uid)):
            if case.case_id in (record.case_id, record.related_case_id) and record.ingest_id not in ordered:
                ordered.append(record.ingest_id)
    return ordered


def _owner_case(repo, ingest_id: str) -> str | None:  # noqa: ANN001
    record = repo.get_ingestion(ingest_id) or repo.get_document_ingestion(ingest_id)
    return record.case_id if record is not None else None


def erase_case_ingests(repo, quarantine, case: CaseRecord) -> ErasureResult:  # noqa: ANN001
    """Remove the quarantined bytes, then the ingestion record, of every ingest of ``case``.

    An ingest confirmed into another case stays. A failure is logged (ids only) and the
    rest continue; the caller audits the result so a failed folder can be removed later.
    """
    result = ErasureResult()
    for ingest_id in linked_ingest_ids(repo, case):
        owner = _owner_case(repo, ingest_id)
        if owner is not None and owner != case.case_id:
            result.kept_other_case.append(ingest_id)
            continue
        try:
            if quarantine is not None:
                quarantine.remove_ingest(ingest_id)
            repo.delete_ingestion(ingest_id)
        except Exception:  # noqa: BLE001 — one stuck folder must not stop the others
            _log.warning("case erasure: could not remove ingest %s", ingest_id, exc_info=True)
            result.failed.append(ingest_id)
            continue
        result.removed.append(ingest_id)
    return result
