#!/usr/bin/env python3
"""Start several analyses at once on a running app and measure what sharing the models costs.

  python scripts/bench_concurrent_analyses.py --base-url http://localhost:8082 --count 4 --label "limit 2"

The limit under test is a setting of the app (``VETMIND_MAX_CONCURRENT_ANALYZE``): start it with another
value and run this again. Sends drawn slices only, no patient data, and leaves its cases on the app, so use
a throwaway demo-mode stack (auth off) with the real models. The app must be otherwise idle.
"""

from __future__ import annotations

import argparse
import json
import subprocess
import sys
import tempfile
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from io import BytesIO
from pathlib import Path
from typing import Any

import httpx
import numpy as np
from PIL import Image
from pydicom.dataset import FileDataset, FileMetaDataset
from pydicom.uid import ExplicitVRLittleEndian, MRImageStorage, generate_uid

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from app.evaluation.pipeline_cases import DEMO_ROLE_HEADER, run_case  # noqa: E402
from app.evaluation.reference_eval import ReferenceCase  # noqa: E402
from scripts.vlm_bench import drawn_slice  # noqa: E402


def write_study(folder: Path, seed: int, images: int, edge: int) -> list[Path]:
    """One MR series of drawn slices; every study differs, so no answer comes from a cache."""
    study, series, files = generate_uid(), generate_uid(), []
    for i in range(images):
        meta = FileMetaDataset()
        meta.TransferSyntaxUID, meta.MediaStorageSOPClassUID = ExplicitVRLittleEndian, MRImageStorage
        meta.MediaStorageSOPInstanceUID = generate_uid()
        path = folder / f"{seed}-{i:03d}.dcm"
        ds = FileDataset(str(path), {}, file_meta=meta, preamble=b"\0" * 128)
        ds.SOPClassUID, ds.SOPInstanceUID = MRImageStorage, meta.MediaStorageSOPInstanceUID
        ds.StudyInstanceUID, ds.SeriesInstanceUID = study, series
        ds.PatientName, ds.PatientID, ds.Modality = "BENCH", f"BENCH-{seed}", "MR"
        ds.SeriesDescription, ds.SeriesNumber, ds.InstanceNumber = "T2W TRA", 1, i + 1
        ds.ImagePositionPatient, ds.ImageOrientationPatient = [0, 0, i * 4], [1, 0, 0, 0, 1, 0]
        ds.PixelSpacing, ds.SliceThickness = [0.2, 0.2], 4
        ds.Rows = ds.Columns = edge
        ds.SamplesPerPixel, ds.PhotometricInterpretation, ds.PixelRepresentation = 1, "MONOCHROME2", 0
        ds.BitsAllocated, ds.BitsStored, ds.HighBit = 16, 12, 11
        grey = np.asarray(Image.open(BytesIO(drawn_slice(seed * 100 + i, edge))), dtype=np.uint16) * 16
        ds.PixelData = grey.tobytes()
        ds.save_as(path, enforce_file_format=True)
        files.append(path)
    return files


class CardWatch(threading.Thread):
    """Highest use of this machine's card, and of each Ollama: models in memory, and any part off the card."""

    def __init__(self, ollamas: list[str]) -> None:
        super().__init__(daemon=True)
        self.ollamas, self.stop, self.local_gb = ollamas, threading.Event(), 0.0
        self.models: dict[str, dict[str, float]] = {u: {} for u in ollamas}
        self.together = dict.fromkeys(ollamas, 0)

    def run(self) -> None:
        while not self.stop.wait(2):
            try:
                out = subprocess.run(
                    ["nvidia-smi", "--query-gpu=memory.used", "--format=csv,noheader,nounits"],
                    capture_output=True, text=True, timeout=10,
                ).stdout
                self.local_gb = max(self.local_gb, float(out.split()[0]) / 1024)
            except (OSError, ValueError, IndexError, subprocess.TimeoutExpired):
                pass
            for url in self.ollamas:
                try:
                    rows = httpx.get(f"{url}/api/ps", timeout=5).json()["models"]
                except (httpx.HTTPError, KeyError, ValueError):
                    continue
                self.together[url] = max(self.together[url], len(rows))
                for m in rows:
                    share = m["size_vram"] / m["size"] if m["size"] else 1.0
                    self.models[url][m["name"]] = min(share, self.models[url].get(m["name"], 1.0))


def _seconds(start: str | None, end: str | None) -> float | None:
    if not start or not end:
        return None
    return round((datetime.fromisoformat(end) - datetime.fromisoformat(start)).total_seconds(), 1)


def one(base_url: str, seed: int, files: list[Path]) -> dict[str, Any]:
    case = ReferenceCase.model_validate(
        {"id": f"BENCH-{seed}", "species": "canine", "modality": "MR", "region": "BRAIN",
         "clinical_history": "Synthetic drawing for a load test.",
         "reference_report": None, "study_dir": "."}
    )
    with httpx.Client(base_url=base_url, headers=DEMO_ROLE_HEADER, timeout=300) as client:
        try:
            run = run_case(client, case, files, poll_s=2)
        except Exception as exc:  # noqa: BLE001 - one lost analysis is a result, not the end of the measurement
            return {"status": "error", "error": f"{type(exc).__name__}: {exc}"[:300]}
        latest = client.get(f"/api/v1/cases/{run.app_case_id}").json()["latest_job_id"]
        job = client.get(f"/api/v1/jobs/{latest}").json()
    return {
        "status": run.status, "error": run.error, "draft": run.draft is not None,
        "waited_s": _seconds(job.get("queued_at"), job.get("started_at")),
        "ran_s": _seconds(job.get("started_at"), job.get("completed_at")),
        "models": {r["model_id"]: r["outcome"] for r in run.readings}, "warnings": run.warnings,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=(__doc__ or "").splitlines()[0])
    parser.add_argument("--base-url", required=True)
    parser.add_argument("--count", type=int, default=4, help="analyses started at the same time")
    parser.add_argument("--images", type=int, default=6)
    parser.add_argument("--edge", type=int, default=512)
    parser.add_argument("--ollama", action="append", default=[], help="Ollama URL to watch (repeatable)")
    parser.add_argument("--label", default="")
    parser.add_argument("--json", type=Path)
    args = parser.parse_args()
    watch = CardWatch([u.rstrip("/") for u in args.ollama])
    with tempfile.TemporaryDirectory() as tmp:
        seeds = [int(time.time()) % 1_000_000 + i for i in range(args.count)]
        studies = [write_study(Path(tmp), s, args.images, args.edge) for s in seeds]
        watch.start()
        started = time.monotonic()
        with ThreadPoolExecutor(args.count) as pool:
            rows = list(pool.map(lambda sf: one(args.base_url, *sf), zip(seeds, studies)))
        total = round(time.monotonic() - started, 1)
    watch.stop.set()
    result = {
        "label": args.label, "count": args.count, "images": args.images, "total_s": total,
        "per_analysis_s": round(total / args.count, 1), "local_card_gb": round(watch.local_gb, 1),
        "smallest_share_on_card": watch.models, "models_together": watch.together, "analyses": rows,
    }
    text = json.dumps(result, ensure_ascii=False, indent=1)
    print(text)
    if args.json:
        args.json.write_text(text, encoding="utf-8")
    return 0 if all(r["status"] == "completed" and r["draft"] for r in rows) else 1


if __name__ == "__main__":
    raise SystemExit(main())
