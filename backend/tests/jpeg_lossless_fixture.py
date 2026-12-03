"""Tiny JPEG Lossless (Process 14, Selection Value 1) encoder for test fixtures.

pydicom cannot encode this transfer syntax and its bundled test files do not include one,
while GE MR exports commonly use it. This writes a small synthetic image so tests can check
the decode path without real patient data.
"""

from __future__ import annotations

from io import BytesIO

import numpy as np
from pydicom.dataset import Dataset, FileMetaDataset
from pydicom.encaps import encapsulate
from pydicom.uid import JPEGLosslessSV1, MRImageStorage, generate_uid

_CATEGORIES = 17  # SSSS 0..16
_CODE_LEN = 5  # every category gets a 5-bit code: 17 of 32 codes, never all ones


class _Bits:
    def __init__(self) -> None:
        self.out = bytearray()
        self.acc = 0
        self.n = 0

    def put(self, value: int, length: int) -> None:
        for i in range(length - 1, -1, -1):
            self.acc = (self.acc << 1) | ((value >> i) & 1)
            self.n += 1
            if self.n == 8:
                self.out.append(self.acc)
                if self.acc == 0xFF:
                    self.out.append(0x00)  # byte stuffing
                self.acc, self.n = 0, 0

    def flush(self) -> bytes:
        if self.n:
            self.put((1 << (8 - self.n)) - 1, 8 - self.n)  # pad with ones
        return bytes(self.out)


def encode_jpeg_lossless(img: np.ndarray, precision: int = 16) -> bytes:
    """Encode a 2D unsigned array as a baseline lossless JPEG (predictor 1)."""
    rows, cols = img.shape
    px = img.astype(np.int64)
    bits = _Bits()
    mod = 1 << 16
    for r in range(rows):
        for c in range(cols):
            if r == 0 and c == 0:
                pred = 1 << (precision - 1)
            elif r == 0:
                pred = px[r, c - 1]
            elif c == 0:
                pred = px[r - 1, c]
            else:
                pred = px[r, c - 1]  # selection value 1: Ra
            diff = int(px[r, c] - pred) % mod
            if diff >= 1 << 15:
                diff -= mod
            ssss = 0 if diff == 0 else abs(diff).bit_length()
            bits.put(ssss, _CODE_LEN)  # canonical code == symbol index
            if 0 < ssss < 16:
                bits.put(diff if diff > 0 else diff - 1 + (1 << ssss), ssss)
    data = bits.flush()

    def seg(marker: int, payload: bytes) -> bytes:
        return bytes([0xFF, marker]) + (len(payload) + 2).to_bytes(2, "big") + payload

    sof3 = bytes([precision]) + rows.to_bytes(2, "big") + cols.to_bytes(2, "big") + bytes([1, 1, 0x11, 0])
    counts = [0] * 16
    counts[_CODE_LEN - 1] = _CATEGORIES
    dht = bytes([0x00]) + bytes(counts) + bytes(range(_CATEGORIES))
    sos = bytes([1, 1, 0x00, 1, 0, 0])  # 1 component, table 0, Ss=1 (predictor), Se=0, Ah/Al=0
    return b"\xff\xd8" + seg(0xC3, sof3) + seg(0xC4, dht) + seg(0xDA, sos) + data + b"\xff\xd9"


def jpeg_lossless_dicom(img: np.ndarray) -> bytes:
    """Part-10 MR DICOM bytes whose PixelData is the image above, JPEG Lossless SV1."""
    rows, cols = img.shape
    meta = FileMetaDataset()
    meta.MediaStorageSOPClassUID = MRImageStorage
    meta.MediaStorageSOPInstanceUID = generate_uid()
    meta.TransferSyntaxUID = JPEGLosslessSV1
    ds = Dataset()
    ds.file_meta = meta
    ds.SOPClassUID = MRImageStorage
    ds.SOPInstanceUID = meta.MediaStorageSOPInstanceUID
    ds.Modality = "MR"
    ds.PatientName = "ANON"
    ds.PatientID = "ANON"
    ds.Rows, ds.Columns = rows, cols
    ds.SamplesPerPixel = 1
    ds.PhotometricInterpretation = "MONOCHROME2"
    ds.BitsAllocated = 16
    ds.BitsStored = 16
    ds.HighBit = 15
    ds.PixelRepresentation = 0
    ds.PixelData = encapsulate([encode_jpeg_lossless(img)])
    ds["PixelData"].VR = "OB"
    buf = BytesIO()
    ds.save_as(buf, enforce_file_format=True)
    return buf.getvalue()


def sample_image() -> np.ndarray:
    """6x5 gradient with a bright spot and a zero, covering small and large differences."""
    img = (np.arange(30, dtype=np.uint16).reshape(6, 5) * 37 + 100).astype(np.uint16)
    img[2, 3] = 4000
    img[4, 1] = 0
    return img
