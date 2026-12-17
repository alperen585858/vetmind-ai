"""Local quarantine object store for uploaded study/document bytes.

Files land under ``backend/data/quarantine/{ingest_id}/`` before any model sees them.
Not production object storage. Encrypted on disk when VETMIND_ENCRYPTION_AT_REST=aes-gcm (#126);
sha256 and sizes always describe the plaintext.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import threading
from collections import OrderedDict
from dataclasses import asdict, dataclass
from pathlib import Path

from app.storage.encryption import BlobEncryptor, NullEncryptor, blob_encryptor_from_env

_SAFE_NAME = re.compile(r"[^A-Za-z0-9._-]+")
_SAFE_INGEST = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$")
# Parsed manifests kept per process: the viewer asks for every file of a study one by one.
_MANIFEST_CACHE_MAX = 256


class DeidentificationError(ValueError):
    """A DICOM file could not be de-identified, so it was not stored (scrub required)."""


class DamagedManifestError(ValueError):
    """manifest.json exists but cannot be read (cut-off write, disk error)."""


def _write_atomic(path: Path, text: str) -> None:
    """Replace ``path`` in one step: a crash leaves the old file or the new one, never half."""
    tmp = path.with_name(f".{path.name}.{os.getpid()}.{threading.get_ident()}.tmp")
    tmp.write_text(text, encoding="utf-8")
    os.replace(tmp, path)


@dataclass(frozen=True)
class QuarantineFileRef:
    """Pointer to a quarantined blob. Models load via this path when authorized."""

    original_filename: str
    stored_filename: str
    relative_path: str
    absolute_path: str
    size_bytes: int
    sha256: str
    content_kind: str = "unknown"


def _safe_filename(name: str, index: int) -> str:
    base = Path(name).name.strip() or f"file-{index}"
    cleaned = _SAFE_NAME.sub("_", base)[:180]
    return f"{index:04d}_{cleaned}"


def _sidecar_name(name: str) -> str:
    if not re.fullmatch(r"[a-z_]{1,40}", name):
        raise ValueError("Invalid sidecar name.")
    return f"_{name}.bin"  # stored names are "0000_…": no clash with a DICOM file


def validate_ingest_id(ingest_id: str) -> str:
    """Reject path traversal and unsafe ingest identifiers."""
    if not ingest_id or not _SAFE_INGEST.match(ingest_id):
        raise ValueError("Invalid ingest_id.")
    if ".." in ingest_id or "/" in ingest_id or "\\" in ingest_id:
        raise ValueError("Invalid ingest_id.")
    return ingest_id


class QuarantineStore:
    def __init__(
        self,
        root: Path,
        *,
        max_file_bytes: int | None = None,
        scrub_identity: bool = False,
        encryptor: BlobEncryptor | None = None,
    ) -> None:
        self.encryptor = encryptor if encryptor is not None else blob_encryptor_from_env()
        self.root = root.resolve()
        self.root.mkdir(parents=True, exist_ok=True)
        self.max_file_bytes = max_file_bytes
        self.scrub_identity = scrub_identity
        # Serialises manifest read-modify-write (a study arriving in parts appends to it).
        self._manifest_lock = threading.Lock()
        self._manifest_cache: OrderedDict[str, tuple[tuple[int, int], list[QuarantineFileRef]]] = OrderedDict()

    def ingest_dir(self, ingest_id: str, *, create: bool = True) -> Path:
        safe = validate_ingest_id(ingest_id)
        path = (self.root / safe).resolve()
        try:
            path.relative_to(self.root)
        except ValueError as exc:
            raise ValueError("Ingest path escapes store root.") from exc
        if create:
            path.mkdir(parents=True, exist_ok=True)
        return path

    @staticmethod
    def _read_manifest(path: Path) -> dict:
        try:
            return json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError) as exc:
            raise DamagedManifestError(f"Quarantine manifest of {path.parent.name} cannot be read.") from exc

    def store_files(
        self,
        ingest_id: str,
        files: list[tuple[str, bytes]],
        *,
        content_kinds: list[str] | None = None,
        scrub_identity: bool | None = None,
        append: bool = False,
    ) -> list[QuarantineFileRef]:
        """Write bytes to quarantine and return stable refs. Empty list is a no-op.

        ``append`` adds the files to an ingest that already holds some (a PACS study
        arriving in parts): earlier files stay untouched, the manifest lists all of them,
        and only the new refs are returned.
        """
        if not files:
            return []
        with self._manifest_lock:
            return self._store_files_locked(ingest_id, files, content_kinds, scrub_identity, append)

    def _store_files_locked(
        self,
        ingest_id: str,
        files: list[tuple[str, bytes]],
        content_kinds: list[str] | None,
        scrub_identity: bool | None,
        append: bool,
    ) -> list[QuarantineFileRef]:
        directory = self.ingest_dir(ingest_id)
        earlier: list[dict] = []
        manifest_path = directory / "manifest.json"
        if append and manifest_path.is_file():
            earlier = list(self._read_manifest(manifest_path).get("files") or [])
        offset = len(earlier)
        refs: list[QuarantineFileRef] = []
        do_scrub = self.scrub_identity if scrub_identity is None else scrub_identity
        for index, (filename, data) in enumerate(files, start=offset):
            if self.max_file_bytes is not None and len(data) > self.max_file_bytes:
                raise ValueError(f"File exceeds quarantine max_file_bytes ({self.max_file_bytes}).")
            kind_hint = "unknown"
            if content_kinds is not None and index - offset < len(content_kinds):
                kind_hint = content_kinds[index - offset]
            if do_scrub and (kind_hint == "dicom" or filename.lower().endswith((".dcm", ".dicom"))):
                from app.dicom.anonymize import ScrubError, scrub_dicom_bytes

                try:
                    # Fail closed: an unscrubbable file is refused, never stored as it came.
                    data = scrub_dicom_bytes(data, strict=True)
                except ScrubError as exc:
                    raise DeidentificationError(f"File {index + 1} could not be de-identified ({exc}).") from exc
            stored = _safe_filename(filename, index)
            target = directory / stored
            target.write_bytes(self.encryptor.encrypt(data))
            kind = "unknown"
            if content_kinds is not None and index - offset < len(content_kinds):
                kind = content_kinds[index - offset]
            digest = hashlib.sha256(data).hexdigest()
            rel = f"{ingest_id}/{stored}"
            refs.append(
                QuarantineFileRef(
                    original_filename=filename,
                    stored_filename=stored,
                    relative_path=rel,
                    absolute_path=str(target),
                    size_bytes=len(data),
                    sha256=digest,
                    content_kind=kind,
                )
            )
        # No owner e-mail or clinic here: the manifest is not encrypted, and access is decided
        # by the case / ingestion record, never by this file.
        manifest = {
            "ingest_id": ingest_id,
            "root": str(self.root),
            "files": earlier + [asdict(r) for r in refs],
            "note": "Quarantine store — bytes retained for future authorized adapters. Not clinical PACS.",
            "encryption": "none" if isinstance(self.encryptor, NullEncryptor) else "aes-256-gcm",
        }
        _write_atomic(manifest_path, json.dumps(manifest, indent=2))
        self._manifest_cache.pop(ingest_id, None)
        return refs

    def save_sidecar(self, ingest_id: str, name: str, payload: object) -> None:
        """Small JSON next to an ingest's files, encrypted like them (it may hold headers)."""
        data = json.dumps(payload, separators=(",", ":")).encode("utf-8")
        (self.ingest_dir(ingest_id) / _sidecar_name(name)).write_bytes(self.encryptor.encrypt(data))

    def load_sidecar(self, ingest_id: str, name: str) -> object | None:
        path = self.ingest_dir(ingest_id, create=False) / _sidecar_name(name)
        if not path.is_file():
            return None
        try:
            return json.loads(self.encryptor.decrypt(path.read_bytes()).decode("utf-8"))
        except Exception:  # noqa: BLE001 — a damaged cache is rebuilt by the caller
            return None

    def resolve(self, relative_path: str) -> Path:
        """Resolve a relative quarantine path; reject traversal outside the store root."""
        if not relative_path or relative_path.startswith("/") or ".." in Path(relative_path).parts:
            raise ValueError("Quarantine path escapes store root.")
        path = (self.root / relative_path).resolve()
        try:
            path.relative_to(self.root)
        except ValueError as exc:
            raise ValueError("Quarantine path escapes store root.") from exc
        return path

    def cleanup_temp_dir(self, temp_dir: Path) -> None:
        """Remove a temporary prep directory if it stays under the quarantine root."""
        resolved = temp_dir.resolve()
        try:
            resolved.relative_to(self.root)
        except ValueError as exc:
            raise ValueError("Refusing to delete path outside quarantine root.") from exc
        if resolved.is_dir():
            for child in sorted(resolved.rglob("*"), reverse=True):
                if child.is_file():
                    child.unlink(missing_ok=True)
                elif child.is_dir():
                    child.rmdir()
            resolved.rmdir()

    def remove_ingest(self, ingest_id: str) -> None:
        """Delete an ingest's quarantined bytes + manifest (demo seed cleanup)."""
        path = (self.root / validate_ingest_id(ingest_id)).resolve()
        if path != self.root and path.is_dir():
            self.cleanup_temp_dir(path)
        with self._manifest_lock:
            self._manifest_cache.pop(ingest_id, None)

    def list_files(self, ingest_id: str) -> list[QuarantineFileRef]:
        """Return quarantined file refs for an ingest (from manifest when present)."""
        validate_ingest_id(ingest_id)
        directory = self.root / ingest_id
        manifest_path = directory / "manifest.json"
        try:
            st = manifest_path.stat()
        except FileNotFoundError:
            st = None
        if st is not None:
            stamp = (st.st_mtime_ns, st.st_size)
            with self._manifest_lock:
                hit = self._manifest_cache.get(ingest_id)
                if hit is not None and hit[0] == stamp:
                    self._manifest_cache.move_to_end(ingest_id)
                    return list(hit[1])
            raw = self._read_manifest(manifest_path)
            refs: list[QuarantineFileRef] = []
            for item in raw.get("files") or []:
                refs.append(
                    QuarantineFileRef(
                        original_filename=str(item.get("original_filename") or "unnamed.dcm"),
                        stored_filename=str(item.get("stored_filename") or ""),
                        relative_path=str(item.get("relative_path") or ""),
                        absolute_path=str(item.get("absolute_path") or ""),
                        size_bytes=int(item.get("size_bytes") or 0),
                        sha256=str(item.get("sha256") or ""),
                        content_kind=str(item.get("content_kind") or "unknown"),
                    )
                )
            with self._manifest_lock:
                self._manifest_cache[ingest_id] = (stamp, refs)
                while len(self._manifest_cache) > _MANIFEST_CACHE_MAX:
                    self._manifest_cache.popitem(last=False)
            return list(refs)
        if not directory.is_dir():
            return []
        # Fallback: directory scan without manifest
        refs = []
        for path in sorted(directory.iterdir()):
            # Skip the manifest, sidecars ("_name.bin") and half-written temp files (".x.tmp").
            if not path.is_file() or path.name == "manifest.json" or path.name.startswith(("_", ".")):
                continue
            data = self.encryptor.decrypt(path.read_bytes())
            refs.append(
                QuarantineFileRef(
                    original_filename=path.name,
                    stored_filename=path.name,
                    relative_path=f"{ingest_id}/{path.name}",
                    absolute_path=str(path.resolve()),
                    size_bytes=len(data),
                    sha256=hashlib.sha256(data).hexdigest(),
                    content_kind="dicom",
                )
            )
        return refs

    def read_file(self, relative_path: str, *, expected_sha256: str | None = None) -> tuple[str, bytes]:
        """Read quarantined bytes; optionally verify integrity against expected sha256."""
        path = self.resolve(relative_path)
        if not path.is_file():
            raise FileNotFoundError(relative_path)
        data = self.encryptor.decrypt(path.read_bytes())
        if expected_sha256:
            digest = hashlib.sha256(data).hexdigest()
            if digest != expected_sha256:
                raise ValueError("Quarantine integrity check failed.")
        return path.name, data
