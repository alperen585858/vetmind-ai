"""Pre-ingest de-identification check for the VRM reference set (#130, TD-12).

``app/dicom/anonymize.py`` is a scrub, not certified de-identification. Before any external
case enters the repository or a server, this walks the delivery folder and lists what still
looks identifying:

- DICOM: non-empty identity tags (patient/owner, people, institution, accession), burned-in
  annotation, private tags (vendors hide names there).
- Text / JSON reports: e-mail, phone, Turkish national ID (TC kimlik, checksum-verified) and
  15-digit animal microchip numbers (they lead to the owner).

``error`` findings block ingest; ``warning`` findings need a human look. It is a safety net,
not a certificate: passing it does not make a dataset anonymous.
"""

from __future__ import annotations

import json
import re
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Iterable, Literal

from pydicom import dcmread
from pydicom.errors import InvalidDicomError

# Placeholders our own scrub (and common tools) leave behind.
_PLACEHOLDERS = {"", "ANON", "ANONYMIZED", "ANONYMOUS", "REMOVED", "XXX", "NONE"}

IDENTITY_TAGS: tuple[str, ...] = (
    "PatientName",
    "PatientID",
    "PatientBirthDate",
    "OtherPatientIDs",
    "OtherPatientNames",
    "PatientAddress",
    "PatientTelephoneNumbers",
    "PatientMotherBirthName",
    "ResponsiblePerson",  # veterinary: the owner
    "ResponsibleOrganization",
    "AdditionalPatientHistory",
    "PatientComments",
    "ReferringPhysicianName",
    "PerformingPhysicianName",
    "NameOfPhysiciansReadingStudy",
    "PhysiciansOfRecord",
    "RequestingPhysician",
    "OperatorsName",
    "InstitutionName",
    "InstitutionAddress",
    "InstitutionalDepartmentName",
    "StationName",
    "AccessionNumber",
    "DeviceSerialNumber",
)

TEXT_SUFFIXES = {".txt", ".md", ".json", ".csv", ".tsv"}
_EMAIL = re.compile(r"[\w.+-]+@[\w-]+\.[\w.-]+")
_PHONE = re.compile(r"(?<!\d)(?:\+?90[\s-]?)?0?5\d{2}[\s-]?\d{3}[\s-]?\d{2}[\s-]?\d{2}(?!\d)")
_ELEVEN = re.compile(r"(?<!\d)[1-9]\d{10}(?!\d)")
_CHIP = re.compile(r"(?<!\d)\d{15}(?!\d)")


@dataclass
class DeidFinding:
    path: str
    level: Literal["error", "warning"]
    kind: str
    detail: str


def is_tc_kimlik(digits: str) -> bool:
    """Official TC kimlik checksum (10th and 11th digits)."""
    if len(digits) != 11 or not digits.isdigit() or digits[0] == "0":
        return False
    d = [int(c) for c in digits]
    tenth = ((d[0] + d[2] + d[4] + d[6] + d[8]) * 7 - (d[1] + d[3] + d[5] + d[7])) % 10
    return d[9] == tenth and d[10] == sum(d[:10]) % 10


def _mask(value: str) -> str:
    """Never echo the identifier itself into logs / reports."""
    return f"{value[:2]}…({len(value)} karakter)" if len(value) > 2 else "…"


def check_dicom(path: Path, rel: str) -> list[DeidFinding]:
    try:
        ds = dcmread(path, stop_before_pixels=True)
    except (InvalidDicomError, OSError, ValueError) as exc:
        return [DeidFinding(rel, "warning", "unreadable_dicom", type(exc).__name__)]
    out: list[DeidFinding] = []
    for tag in IDENTITY_TAGS:
        value = str(ds.get(tag, "") or "").strip()
        if value.upper() not in _PLACEHOLDERS:
            out.append(DeidFinding(rel, "error", "identity_tag", f"{tag} = {_mask(value)}"))
    if str(ds.get("BurnedInAnnotation", "")).upper() == "YES":
        out.append(DeidFinding(rel, "error", "burned_in_annotation", "BurnedInAnnotation = YES"))
    private = sum(1 for el in ds if el.tag.is_private)
    if private:
        out.append(DeidFinding(rel, "warning", "private_tags", f"{private} private tag"))
    return out


def check_text(text: str, rel: str) -> list[DeidFinding]:
    out: list[DeidFinding] = []
    for m in _EMAIL.finditer(text):
        out.append(DeidFinding(rel, "error", "email", _mask(m.group())))
    for m in _PHONE.finditer(text):
        out.append(DeidFinding(rel, "error", "phone", _mask(m.group())))
    for m in _ELEVEN.finditer(text):
        if is_tc_kimlik(m.group()):
            out.append(DeidFinding(rel, "error", "tc_kimlik", _mask(m.group())))
    for m in _CHIP.finditer(text):
        out.append(DeidFinding(rel, "warning", "microchip_like_number", _mask(m.group())))
    return out


def _is_dicom(path: Path) -> bool:
    if path.suffix.lower() in {".dcm", ".dicom"}:
        return True
    try:
        with path.open("rb") as fh:
            head = fh.read(132)
        return len(head) == 132 and head[128:132] == b"DICM"
    except OSError:
        return False


def check_tree(root: Path) -> list[DeidFinding]:
    root = Path(root)
    files: Iterable[Path] = [root] if root.is_file() else sorted(p for p in root.rglob("*") if p.is_file())
    out: list[DeidFinding] = []
    for path in files:
        rel = path.name if root.is_file() else str(path.relative_to(root))
        if path.suffix.lower() in TEXT_SUFFIXES:
            out += check_text(path.read_text(encoding="utf-8", errors="replace"), rel)
        elif _is_dicom(path):
            out += check_dicom(path, rel)
    return out


def summarize(findings: list[DeidFinding]) -> dict:
    return {
        "errors": sum(f.level == "error" for f in findings),
        "warnings": sum(f.level == "warning" for f in findings),
        "findings": [asdict(f) for f in findings],
    }


def to_json(findings: list[DeidFinding]) -> str:
    return json.dumps(summarize(findings), ensure_ascii=False, indent=2)
