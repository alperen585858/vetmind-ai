"""Receive studies from a modality or PACS over DICOMweb (STOW-RS).

A clinic creates a connection key in Settings. Its PACS (Orthanc, Horos, a cloud PACS …)
or a DICOMweb-capable modality then sends studies to ``POST /api/v1/dicomweb/studies``
with that key. Each study lands as a DICOM ingestion with ``source="pacs"`` in the
clinic's "Gelen çalışmalar" inbox; a veterinarian opens it, checks the patient and the
suggested classification, and confirms it into a case. Nothing is analysed before that.

A PACS usually sends a study in several requests (one per series or per few MB). Parts
with the same StudyInstanceUID that arrive while the study is still waiting in the inbox
are merged into one ingestion, without duplicating instances already received.

Keys: ``vmp.<scope>.<secret>``. The scope is the clinic, or ``user:<email>`` for a vet
without a clinic under tenant isolation (their studies belong to them alone). Only a
SHA-256 of the key is stored (app settings store, one entry per scope); creating a new
key replaces the old one.

Receiving is serialized in-process (one uvicorn worker): parallel parts of one study
would otherwise both rebuild the same inbox entry and lose each other's instances.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import io
import logging
import re
import secrets
from collections import OrderedDict
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from typing import Any

from app.auth.principal import AuthPrincipal
from app.auth.tenancy import principal_is_global
from app.clock import utcnow as _now
from app.schemas.dicom import DicomIngestionRecord
from app.schemas.enums import Species
from app.services.ingestion_columns import ACCEPTED, PENDING, IngestionQuery
from app.services.upload_scan import scan_uploads_or_raise
from app.storage.key_lock import KeyLock, inbox_key

TOKEN_PREFIX = "vmp"
DEFAULT_CLINIC_KEY = "_default"  # auth off / single-clinic installs
_SETTINGS_KEY = "pacs_token:{}"
# Parts of one study arriving later than this start a new inbox entry.
MERGE_WINDOW = timedelta(hours=24)
USER_SCOPE_PREFIX = "user:"

_log = logging.getLogger(__name__)
# Whoever changes an inbox entry reads it and saves it as a whole, so reading and saving happen
# under the study's lock (DicomService.inbox_lock, key from key_lock.inbox_key): a part
# arriving, a vet confirming or dismissing, retention deleting. Otherwise the later save drops
# what the other one wrote. With PostgreSQL the lock holds across API processes (#345).
# Fallback when a caller passes a service without its own lock (tests): one per process.
_PROCESS_LOCK = KeyLock()


class PacsAuthError(Exception):
    """Missing, malformed, unknown or revoked connection key."""


class StowFormatError(Exception):
    """The request is not a multipart/related DICOM upload."""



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


def pacs_scope(principal: AuthPrincipal, *, isolation: bool) -> str | None:
    """Whose key and inbox: the clinic, or the vet alone when they have no clinic.

    Under tenant isolation a study with neither clinic nor owner is visible to admins
    only, and every clinic-less vet would share (and overwrite) one default key.
    """
    if principal.clinic_id:
        return principal.clinic_id
    if isolation and not principal_is_global(principal):
        return f"{USER_SCOPE_PREFIX}{principal.subject}"
    return None


def pacs_principal(scope: str | None) -> AuthPrincipal:
    """Who the received study belongs to. A user-scoped key files it under that vet."""
    if scope and scope.startswith(USER_SCOPE_PREFIX):
        return AuthPrincipal(subject=scope[len(USER_SCOPE_PREFIX):], role="service", via="pacs", clinic_id=None)
    return AuthPrincipal(subject=f"pacs:{_clinic_key(scope)}", role="service", via="pacs", clinic_id=scope)


def pacs_owner(principal: AuthPrincipal) -> str | None:
    """Owner subject of a PACS ingestion: the vet for a user-scoped key, else nobody."""
    return None if principal.subject.startswith("pacs:") else principal.subject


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


def _same_study(
    repo: Any, *, clinic_id: str | None, owner: str | None, study_uid: str, states: frozenset[str], now: datetime
) -> DicomIngestionRecord | None:
    """Newest PACS ingestion of this study, scope and state that had a part in the merge window."""
    if not study_uid:
        return None
    query = IngestionQuery(
        source="pacs", states=states, scoped=True, clinic_id=clinic_id, owner_subject=owner, study_uid=study_uid
    )
    for record in repo.query_ingestions(query):
        if (record.last_received_at or record.created_at) >= now - MERGE_WINDOW:
            return record
    return None


def _pending_pacs_ingestion(
    repo: Any, *, clinic_id: str | None, owner: str | None, study_uid: str, now: datetime
) -> DicomIngestionRecord | None:
    return _same_study(
        repo, clinic_id=clinic_id, owner=owner, study_uid=study_uid, states=frozenset({PENDING}), now=now
    )


def _link_to_earlier_case(
    repo: Any, ingest_id: str, *, principal: AuthPrincipal, study_uid: str, now: datetime
) -> None:
    """A new entry for a study a vet already confirmed: say which case holds the rest.

    Not limited to the merge window or to PACS: the same study uploaded by hand, or confirmed
    days ago, is still the same study, and a second case of it is what this warns against.
    Only within the key's clinic (or, without one, the same owner), like every inbox read.
    """
    if not study_uid:
        return
    clinic, owner = principal.clinic_id, pacs_owner(principal)

    def ours(record: DicomIngestionRecord) -> bool:
        if clinic is not None and record.clinic_id == clinic:
            return True
        if owner is not None and record.owner_subject == owner:
            return True
        return clinic is None and owner is None and record.clinic_id is None and record.owner_subject is None

    confirmed = [
        r
        for r in repo.query_ingestions(IngestionQuery(states=frozenset({ACCEPTED}), study_uid=study_uid))
        if r.case_id and r.ingest_id != ingest_id and ours(r)
    ]
    if not confirmed:
        return
    earlier = max(confirmed, key=lambda r: r.last_received_at or r.created_at)
    record = repo.get_ingestion(ingest_id)
    if record is not None and record.related_case_id != earlier.case_id:
        record.related_case_id = earlier.case_id
        repo.save_ingestion(record)


def receive_instances(
    *,
    instances: list[bytes],
    clinic_id: str | None,
    dicom_service: Any,
    repo: Any,
    quarantine: Any,
    max_files: int | None = None,
    max_total_bytes: int | None = None,
) -> StowResult:
    """Group instances by study and add each group to the inbox (new or merged entry).

    ``clinic_id`` is the key's scope (see ``pacs_scope``). ``max_files`` /
    ``max_total_bytes`` cap the merged study, the same limits a browser upload has.
    """
    return _receive(
        instances=instances,
        principal=pacs_principal(clinic_id),
        dicom_service=dicom_service,
        repo=repo,
        quarantine=quarantine,
        max_files=max_files,
        max_total_bytes=max_total_bytes,
    )


# Tries to classify a part outside the study's lock before doing it under the lock.
_CLASSIFY_ATTEMPTS = 3


def _new_files(
    existing: DicomIngestionRecord | None, items: list[tuple[InstanceHeader | None, bytes]]
) -> list[tuple[str, bytes]]:
    """The part's instances the entry does not hold yet (resent ones and repeats dropped)."""
    seen: set[str] = set()
    for series in existing.study.series if existing is not None and existing.study else []:
        seen.update(inst.sop_instance_uid for inst in series.instances)
    files: list[tuple[str, bytes]] = []
    for header, data in items:
        assert header is not None
        if header.sop_instance_uid in seen:
            continue
        seen.add(header.sop_instance_uid)
        files.append((f"{header.sop_instance_uid}.dcm", data))
    return files


def _merge_part(
    result: StowResult,
    *,
    items: list[tuple[InstanceHeader | None, bytes]],
    existing: DicomIngestionRecord | None,
    files: list[tuple[str, bytes]],
    classified: Any,
    principal: AuthPrincipal,
    dicom_service: Any,
    repo: Any,
    study_uid: str,
    now: datetime,
    max_files: int | None,
    max_total_bytes: int | None,
) -> None:
    """Add one study's part to the inbox. The caller holds the study's lock."""
    first = items[0][0]
    assert first is not None
    new_refs = [(h.sop_class_uid, h.sop_instance_uid) for h, _ in items if h is not None]
    held_files = len(existing.quarantined_files) if existing is not None else 0
    held_bytes = sum(ref.size_bytes for ref in existing.quarantined_files) if existing is not None else 0
    too_many = max_files is not None and held_files + len(files) > max_files
    too_big = max_total_bytes is not None and held_bytes + sum(len(d) for _, d in files) > max_total_bytes
    if too_many or too_big:
        # The study as a whole would exceed the upload limits: refuse this part and
        # keep what the inbox already holds untouched.
        result.failed.extend(new_refs)
        if existing is not None:
            result.ingest_ids.append(existing.ingest_id)
        return
    if existing is not None and not files:
        # Only resent instances: nothing to add, the PACS still gets a success answer.
        result.ingest_ids.append(existing.ingest_id)
        result.stored.extend(new_refs)
        return

    # A later part is added to the entry (only the new files are processed); on a
    # failure the entry keeps exactly what it held before.
    upload_kwargs: dict[str, Any] = {"classified": classified} if classified is not None else {}
    response = dicom_service.upload(
        files=files,
        patient_name=(existing.patient_name if existing else first.patient_name) or "PACS çalışması",
        species=existing.species if existing else first.species,
        breed=existing.breed if existing else first.breed,
        principal=principal,
        source="pacs",
        created_at=existing.created_at if existing else None,
        received_parts=(existing.received_parts if existing else 0) + 1,
        append_to=existing,
        prescanned=True,
        **upload_kwargs,
    )
    result.ingest_ids.append(response.ingest_id)
    if existing is None:
        _link_to_earlier_case(repo, response.ingest_id, principal=principal, study_uid=study_uid, now=now)
    if response.blocked:
        result.failed.extend(new_refs)
    else:
        result.stored.extend(new_refs)


def _receive(
    *,
    instances: list[bytes],
    principal: AuthPrincipal,
    dicom_service: Any,
    repo: Any,
    quarantine: Any,
    max_files: int | None,
    max_total_bytes: int | None,
) -> StowResult:
    result = StowResult()
    groups: OrderedDict[str, list[tuple[InstanceHeader | None, bytes]]] = OrderedDict()
    for data in instances:
        header = read_header(data)
        if header is None or not header.sop_instance_uid:
            result.failed.append((header.sop_class_uid if header else "", header.sop_instance_uid if header else ""))
            continue
        groups.setdefault(header.study_uid, []).append((header, data))

    now = _now()
    owner = pacs_owner(principal)
    for study_uid, items in groups.items():
        # Slow, record-independent work first: the malware scan of every instance of
        # the part. Only the record steps and the merge hold the study's lock (#345).
        scan_uploads_or_raise(getattr(dicom_service, "_malware_scanner", None), [(f"{h.sop_instance_uid}.dcm", d) for h, d in items if h])
        key = inbox_key(clinic_id=principal.clinic_id, owner=owner, study_uid=study_uid, ingest_id=None)
        lock = getattr(dicom_service, "inbox_lock", _PROCESS_LOCK)
        classify = getattr(dicom_service, "classify_part", None)
        for attempt in range(_CLASSIFY_ATTEMPTS):
            # Reading and classifying the part is slow (and may ask a model): do it before
            # the lock, against the entry as it is now. Under the lock it is used only if the
            # entry has not changed meanwhile (a confirmation, another part); otherwise try
            # again. The last attempt classifies under the lock, so the part always lands.
            classified = None
            if classify is not None and attempt < _CLASSIFY_ATTEMPTS - 1:
                snapshot = _pending_pacs_ingestion(
                    repo, clinic_id=principal.clinic_id, owner=owner, study_uid=study_uid, now=now
                )
                snapshot_files = _new_files(snapshot, items)
                if snapshot_files:
                    classified = classify(snapshot_files, append_to=snapshot, principal=principal)
            with lock.hold(key):
                existing = _pending_pacs_ingestion(
                    repo, clinic_id=principal.clinic_id, owner=owner, study_uid=study_uid, now=now
                )
                files = _new_files(existing, items)
                if classified is not None and not dicom_service.part_still_fits(classified, existing, files):
                    continue  # the entry changed while the part was classified
                _merge_part(
                    result,
                    items=items,
                    existing=existing,
                    files=files,
                    classified=classified,
                    principal=principal,
                    dicom_service=dicom_service,
                    repo=repo,
                    study_uid=study_uid,
                    now=now,
                    max_files=max_files,
                    max_total_bytes=max_total_bytes,
                )
                break
    return result
