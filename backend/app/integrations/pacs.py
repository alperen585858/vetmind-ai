"""Receive studies from a modality or PACS over DICOMweb (STOW-RS).

A clinic creates a connection key in Settings. Its PACS (Orthanc, Horos, a cloud PACS …)
or a DICOMweb-capable modality then sends studies to ``POST /api/v1/dicomweb/studies``
with that key. Each study lands as a DICOM ingestion with ``source="pacs"`` in the
clinic's "Gelen çalışmalar" inbox; a veterinarian opens it, checks the patient and the
suggested classification, and confirms it into a case. Nothing is analysed before that.

A PACS usually sends a study in several requests (one per series or per few MB). Parts
with the same StudyInstanceUID that arrive while the study is still waiting in the inbox
are merged into one ingestion, without duplicating instances already received.

Keys: ``vmp.<clinic>.<secret>``. Only a SHA-256 of the key is stored (app settings
store, one entry per clinic); creating a new key replaces the old one.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import io
import re
import secrets
from collections import OrderedDict
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from typing import Any

from app.auth.principal import AuthPrincipal
from app.schemas.dicom import DicomIngestionRecord
from app.schemas.enums import Species

TOKEN_PREFIX = "vmp"
DEFAULT_CLINIC_KEY = "_default"  # auth off / single-clinic installs
_SETTINGS_KEY = "pacs_token:{}"
# Parts of one study arriving later than this start a new inbox entry.
MERGE_WINDOW = timedelta(hours=24)


class PacsAuthError(Exception):
    """Missing, malformed, unknown or revoked connection key."""


class StowFormatError(Exception):
    """The request is not a multipart/related DICOM upload."""


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _clinic_key(clinic_id: str | None) -> str:
    return clinic_id or DEFAULT_CLINIC_KEY


def _b64(text: str) -> str:
    return base64.urlsafe_b64encode(text.encode("utf-8")).decode("ascii").rstrip("=")


def _unb64(text: str) -> str:
    pad = "=" * (-len(text) % 4)
    return base64.urlsafe_b64decode(text + pad).decode("utf-8")


def _digest(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


# ------------------------------------------------------------------------------- keys


class PacsTokenService:
    def __init__(self, store: Any) -> None:
        self._store = store

    def _get(self, clinic_id: str | None) -> dict[str, Any]:
        return dict(self._store.get(_SETTINGS_KEY.format(_clinic_key(clinic_id))) or {})

    def status(self, clinic_id: str | None) -> dict[str, Any]:
        entry = self._get(clinic_id)
        configured = bool(entry.get("sha256"))
        return {
            "configured": configured,
            "created_at": entry.get("created_at") if configured else None,
            "created_by": entry.get("created_by") if configured else None,
            "last_used_at": entry.get("last_used_at") if configured else None,
            "key_hint": entry.get("last4") if configured else None,
        }

    def create(self, clinic_id: str | None, *, actor: str) -> str:
        """New key for the clinic; the previous one stops working. Shown to the user once."""
        token = f"{TOKEN_PREFIX}.{_b64(_clinic_key(clinic_id))}.{secrets.token_urlsafe(32)}"
        self._store.set(
            _SETTINGS_KEY.format(_clinic_key(clinic_id)),
            {"sha256": _digest(token), "created_at": _now().isoformat(), "created_by": actor, "last4": token[-4:]},
            updated_by=actor,
        )
        return token

    def revoke(self, clinic_id: str | None, *, actor: str) -> None:
        self._store.set(_SETTINGS_KEY.format(_clinic_key(clinic_id)), {}, updated_by=actor)

    def verify(self, token: str | None) -> str | None:
        """Clinic ID the key belongs to (None for the default clinic). Raises PacsAuthError."""
        parts = (token or "").strip().split(".")
        if len(parts) != 3 or parts[0] != TOKEN_PREFIX:
            raise PacsAuthError("malformed")
        try:
            clinic_key = _unb64(parts[1])
        except (ValueError, UnicodeDecodeError) as exc:
            raise PacsAuthError("malformed") from exc
        entry = dict(self._store.get(_SETTINGS_KEY.format(clinic_key)) or {})
        expected = entry.get("sha256")
        if not expected or not hmac.compare_digest(str(expected), _digest(token or "")):
            raise PacsAuthError("unknown")
        entry["last_used_at"] = _now().isoformat()
        self._store.set(_SETTINGS_KEY.format(clinic_key), entry, updated_by="pacs")
        return None if clinic_key == DEFAULT_CLINIC_KEY else clinic_key


def token_from_headers(authorization: str | None) -> str | None:
    """``Bearer <key>``, or HTTP Basic with the key as password (Orthanc's DICOMweb peers)."""
    if not authorization:
        return None
    scheme, _, value = authorization.strip().partition(" ")
    if scheme.lower() == "bearer":
        return value.strip() or None
    if scheme.lower() == "basic":
        try:
            decoded = base64.b64decode(value.strip()).decode("utf-8")
        except (ValueError, UnicodeDecodeError):
            return None
        _, _, password = decoded.partition(":")
        return password or None
    return None


def pacs_principal(clinic_id: str | None) -> AuthPrincipal:
    return AuthPrincipal(subject=f"pacs:{_clinic_key(clinic_id)}", role="service", via="pacs", clinic_id=clinic_id)


# ------------------------------------------------------------------------- multipart

_PARAM = re.compile(r';\s*([A-Za-z0-9_-]+)\s*=\s*("(?:[^"\\]|\\.)*"|[^;]*)')


def _content_type_params(content_type: str) -> tuple[str, dict[str, str]]:
    media = content_type.split(";", 1)[0].strip().lower()
    params = {k.lower(): v.strip().strip('"') for k, v in _PARAM.findall(content_type)}
    return media, params


def parse_stow_body(content_type: str | None, body: bytes) -> list[bytes]:
    """DICOM instances from a ``multipart/related; type="application/dicom"`` body."""
    media, params = _content_type_params(content_type or "")
    if media != "multipart/related":
        raise StowFormatError("Content-Type must be multipart/related.")
    root_type = params.get("type", "application/dicom").lower()
    if root_type != "application/dicom":
        raise StowFormatError('Only type="application/dicom" is supported (no JSON/XML metadata + bulk data).')
    boundary = params.get("boundary")
    if not boundary:
        raise StowFormatError("multipart boundary is missing.")
    delimiter = b"--" + boundary.encode("latin-1")
    instances: list[bytes] = []
    chunks = body.split(delimiter)
    for chunk in chunks[1:]:  # chunks[0] is the preamble
        if chunk.startswith(b"--"):
            break  # close delimiter
        if chunk.startswith(b"\r\n"):
            chunk = chunk[2:]
        elif chunk.startswith(b"\n"):
            chunk = chunk[1:]
        head, sep, payload = chunk.partition(b"\r\n\r\n")
        if not sep:
            head, sep, payload = chunk.partition(b"\n\n")
        if not sep:
            continue
        if payload.endswith(b"\r\n"):
            payload = payload[:-2]
        elif payload.endswith(b"\n"):
            payload = payload[:-1]
        part_type = "application/dicom"
        for line in head.decode("latin-1").splitlines():
            name, _, value = line.partition(":")
            if name.strip().lower() == "content-type":
                part_type = value.split(";", 1)[0].strip().lower()
        if part_type == "application/dicom" and payload:
            instances.append(payload)
    if not instances:
        raise StowFormatError("No application/dicom parts in the request.")
    return instances


# --------------------------------------------------------------------------- headers


@dataclass
class InstanceHeader:
    study_uid: str
    sop_class_uid: str
    sop_instance_uid: str
    patient_name: str
    species: Species
    breed: str | None


def _species(text: str) -> Species:
    t = text.lower()
    if any(w in t for w in ("canine", "canis", "dog", "köpek", "kopek")):
        return Species.CANINE
    if any(w in t for w in ("feline", "felis", "cat", "kedi")):
        return Species.FELINE
    return Species.OTHER


def _pet_name(raw: str) -> str:
    """Veterinary DICOM PatientName is usually OWNER^PET; keep the pet's name."""
    parts = [p.strip() for p in raw.split("^")]
    name = parts[1] if len(parts) > 1 and parts[1] else parts[0]
    name = " ".join(name.split())
    return name.title()[:120] if name else ""


def read_header(data: bytes) -> InstanceHeader | None:
    import pydicom

    try:
        ds = pydicom.dcmread(io.BytesIO(data), stop_before_pixels=True, force=True)
    except Exception:
        return None

    def text(keyword: str) -> str:
        value = getattr(ds, keyword, "")
        return str(value).strip() if value is not None else ""

    species_text = " ".join(
        [text("PatientSpeciesDescription")]
        + [str(getattr(item, "CodeMeaning", "")) for item in getattr(ds, "PatientSpeciesCodeSequence", []) or []]
    )
    return InstanceHeader(
        study_uid=text("StudyInstanceUID"),
        sop_class_uid=text("SOPClassUID"),
        sop_instance_uid=text("SOPInstanceUID"),
        patient_name=_pet_name(text("PatientName")),
        species=_species(species_text),
        breed=text("PatientBreedDescription")[:120] or None,
    )


# --------------------------------------------------------------------------- receive


@dataclass
class StowResult:
    stored: list[tuple[str, str]] = field(default_factory=list)  # (SOP class, SOP instance)
    failed: list[tuple[str, str]] = field(default_factory=list)
    ingest_ids: list[str] = field(default_factory=list)

    def status_code(self) -> int:
        if self.failed and not self.stored:
            return 409
        return 202 if self.failed else 200

    def as_dicom_json(self) -> dict[str, Any]:
        def ref(cls: str, inst: str, failed: bool) -> dict[str, Any]:
            item: dict[str, Any] = {
                "00081150": {"vr": "UI", "Value": [cls]} if cls else {"vr": "UI"},
                "00081155": {"vr": "UI", "Value": [inst]} if inst else {"vr": "UI"},
            }
            if failed:
                item["00081197"] = {"vr": "US", "Value": [0xC000]}  # cannot understand / processing failure
            return item

        out: dict[str, Any] = {}
        if self.stored:
            out["00081199"] = {"vr": "SQ", "Value": [ref(c, i, False) for c, i in self.stored]}
        if self.failed:
            out["00081198"] = {"vr": "SQ", "Value": [ref(c, i, True) for c, i in self.failed]}
        return out


def _pending_pacs_ingestion(
    repo: Any, *, clinic_id: str | None, study_uid: str, now: datetime
) -> DicomIngestionRecord | None:
    if not study_uid:
        return None
    for record in repo.list_ingestions(limit=500):
        if (
            record.source == "pacs"
            and not record.accepted
            and not record.dismissed
            and record.clinic_id == clinic_id
            and record.study is not None
            and record.study.study_instance_uid == study_uid
            and (record.last_received_at or record.created_at) >= now - MERGE_WINDOW
        ):
            return record
    return None


def receive_instances(
    *,
    instances: list[bytes],
    clinic_id: str | None,
    dicom_service: Any,
    repo: Any,
    quarantine: Any,
) -> StowResult:
    """Group instances by study and add each group to the inbox (new or merged entry)."""
    principal = pacs_principal(clinic_id)
    result = StowResult()
    groups: OrderedDict[str, list[tuple[InstanceHeader | None, bytes]]] = OrderedDict()
    for data in instances:
        header = read_header(data)
        if header is None or not header.sop_instance_uid:
            result.failed.append((header.sop_class_uid if header else "", header.sop_instance_uid if header else ""))
            continue
        groups.setdefault(header.study_uid, []).append((header, data))

    now = _now()
    for study_uid, items in groups.items():
        first = items[0][0]
        assert first is not None
        existing = _pending_pacs_ingestion(repo, clinic_id=clinic_id, study_uid=study_uid, now=now)
        files: list[tuple[str, bytes]] = []
        seen: set[str] = set()
        if existing is not None:
            for ref in existing.quarantined_files:
                try:
                    _, old = quarantine.read_file(ref.relative_path)
                except (FileNotFoundError, ValueError):
                    continue
                old_header = read_header(old)
                key = old_header.sop_instance_uid if old_header else ref.sha256
                if key in seen:
                    continue
                seen.add(key)
                files.append((ref.original_filename, old))
        new_refs: list[tuple[str, str]] = []
        for header, data in items:
            assert header is not None
            new_refs.append((header.sop_class_uid, header.sop_instance_uid))
            if header.sop_instance_uid in seen:
                continue  # resent instance: already in the inbox entry
            seen.add(header.sop_instance_uid)
            files.append((f"{header.sop_instance_uid}.dcm", data))

        if existing is not None:
            # All bytes are in memory above; rebuild the entry from scratch under the same ID.
            quarantine.remove_ingest(existing.ingest_id)
        response = dicom_service.upload(
            files=files,
            patient_name=(existing.patient_name if existing else first.patient_name) or "PACS çalışması",
            species=existing.species if existing else first.species,
            breed=existing.breed if existing else first.breed,
            principal=principal,
            ingest_id=existing.ingest_id if existing else None,
            source="pacs",
            created_at=existing.created_at if existing else None,
            received_parts=(existing.received_parts if existing else 0) + 1,
        )
        result.ingest_ids.append(response.ingest_id)
        if response.blocked:
            result.failed.extend(new_refs)
        else:
            result.stored.extend(new_refs)
    return result
