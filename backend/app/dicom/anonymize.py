"""DICOM identity scrub for quarantine writes (PHI minimization).

Removes the identity attributes of the patient, the owner (veterinary ``ResponsiblePerson``),
staff and institution at every nesting level, and all private (vendor) tags. Kept on purpose:
UIDs (study/series merging), dates (prior-study comparison), series descriptions (region and
MR sequence detection) and the pixels. Burned-in text in the pixels is the separate gate of
``imaging/burned_in_text.py``. Does not claim full DICOM de-identification (PS3.15 Annex E /
Supplement 142). Protected deployments should require this.
"""

from __future__ import annotations

import logging
from io import BytesIO
from typing import Iterable

from pydicom import dcmread
from pydicom.dataset import Dataset

_log = logging.getLogger(__name__)

# Replaced, not removed: the study graph and the parsers expect these to exist.
_REPLACED: dict[str, str] = {"PatientName": "ANONYMIZED", "PatientID": "ANON"}

# Removed wherever they appear. The veterinary owner is ``ResponsiblePerson``; the list is the
# union of the earlier scrub and ``evaluation/deid_check.IDENTITY_TAGS``.
_IDENTITY_ATTRS: frozenset[str] = frozenset(
    {
        "PatientBirthDate",
        "PatientBirthTime",
        "PatientSex",
        "OtherPatientIDs",
        "OtherPatientIDsSequence",
        "OtherPatientNames",
        "PatientAddress",
        "PatientTelephoneNumbers",
        "PatientMotherBirthName",
        "IssuerOfPatientID",
        "EthnicGroup",
        "Occupation",
        "AdditionalPatientHistory",
        "PatientComments",
        "ResponsiblePerson",
        "ResponsiblePersonRole",
        "ResponsibleOrganization",
        "ReferringPhysicianName",
        "ReferringPhysicianAddress",
        "ReferringPhysicianTelephoneNumbers",
        "PerformingPhysicianName",
        "NameOfPhysiciansReadingStudy",
        "PhysiciansOfRecord",
        "RequestingPhysician",
        "ScheduledPerformingPhysicianName",
        "OperatorsName",
        "InstitutionName",
        "InstitutionAddress",
        "InstitutionalDepartmentName",
        "StationName",
        "DeviceSerialNumber",
        "AccessionNumber",
        "ImageComments",
        "RequestedProcedureComments",
        "ImagingServiceRequestComments",
    }
)


class ScrubError(ValueError):
    """The bytes could not be scrubbed; with ``strict`` they must not be stored as they are."""


# File meta (group 0002) elements that can name the sending station, the site or a vendor
# payload. The UIDs and the transfer syntax stay: readers need them.
_FILE_META_IDENTITY = (
    "SourceApplicationEntityTitle",
    "SendingApplicationEntityTitle",
    "ReceivingApplicationEntityTitle",
    "SourcePresentationAddress",
    "SendingPresentationAddress",
    "ReceivingPresentationAddress",
    "PrivateInformationCreatorUID",
    "PrivateInformation",
)


def _scrub_file_meta(ds: Dataset) -> None:
    meta = getattr(ds, "file_meta", None)
    if meta is None:
        return
    for name in _FILE_META_IDENTITY:
        if name in meta:
            delattr(meta, name)


def _scrub_dataset(ds: Dataset, replacement_patient_id: str) -> None:
    ds.remove_private_tags()
    for name in _IDENTITY_ATTRS:
        if name in ds:
            delattr(ds, name)
    for name, value in _REPLACED.items():
        if name in ds:
            setattr(ds, name, replacement_patient_id if name == "PatientID" else value)
    for element in list(ds.values()):
        if getattr(element, "VR", None) == "SQ" and element.value:
            for item in element.value:
                if isinstance(item, Dataset):
                    _scrub_dataset(item, replacement_patient_id)


def scrub_dicom_bytes(
    data: bytes,
    *,
    replacement_patient_id: str = "ANON",
    keep_uids: bool = True,  # UIDs are always kept (study merging); no remint exists
    strict: bool = False,
) -> bytes:
    """Return DICOM bytes with identity attributes cleared, in the format they came in.

    A dataset without the Part-10 preamble is scrubbed too. When the bytes cannot be read or
    written as DICOM: ``strict`` raises :class:`ScrubError` (the caller must not store the
    original); otherwise the original bytes are returned unchanged, as before.
    """
    del keep_uids
    part10 = bool(data) and len(data) >= 132 and data[128:132] == b"DICM"
    try:
        ds = dcmread(BytesIO(data), force=True)
        # ``force`` turns almost any bytes into "elements": DICOM has an instance identity.
        if not any(k in ds for k in ("SOPInstanceUID", "SOPClassUID", "StudyInstanceUID", "PixelData")):
            raise ScrubError("not a DICOM dataset")
    except Exception as exc:
        if strict:
            raise ScrubError(f"DICOM could not be read for identity scrub: {type(exc).__name__}") from exc
        return data
    try:
        _scrub_dataset(ds, replacement_patient_id)
        _scrub_file_meta(ds)
        buf = BytesIO()
        if part10:
            # Devices (and synthetic uploads) may leave the file meta incomplete: fill it from the
            # dataset where it can be, else keep the file meta exactly as it came in.
            meta = ds.file_meta
            if not meta.get("MediaStorageSOPClassUID") and ds.get("SOPClassUID"):
                meta.MediaStorageSOPClassUID = ds.SOPClassUID
            if not meta.get("MediaStorageSOPInstanceUID") and ds.get("SOPInstanceUID"):
                meta.MediaStorageSOPInstanceUID = ds.SOPInstanceUID
            complete = all(meta.get(k) for k in ("MediaStorageSOPClassUID", "MediaStorageSOPInstanceUID", "TransferSyntaxUID"))
            ds.save_as(buf, enforce_file_format=complete)
        else:
            ds.save_as(
                buf,
                enforce_file_format=False,
                implicit_vr=ds.original_encoding[0] if ds.original_encoding[0] is not None else True,
                little_endian=ds.original_encoding[1] if ds.original_encoding[1] is not None else True,
            )
    except Exception as exc:
        _log.debug("scrub_dicom_bytes: could not scrub", exc_info=True)
        if strict:
            raise ScrubError(f"DICOM identity scrub failed: {type(exc).__name__}") from exc
        return data
    return buf.getvalue()


def scrub_dicom_files(
    files: Iterable[tuple[str, bytes]],
    *,
    enabled: bool = True,
    strict: bool = False,
) -> list[tuple[str, bytes]]:
    if not enabled:
        return list(files)
    return [(name, scrub_dicom_bytes(data, strict=strict)) for name, data in files]
