"""CPU-safe train contract: export JSONL → tiny loop → checkpoint metadata."""

from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[2]
TRAIN_SCRIPT = REPO / "ml" / "training" / "train_xray_classifier.py"
FIXTURE = REPO / "ml" / "datasets" / "fixtures" / "tiny_export.jsonl"


def _torch_available() -> bool:
    try:
        import torch  # noqa: F401

        return True
    except Exception:
        return False


pytestmark = pytest.mark.skipif(not _torch_available(), reason="torch not installed (vision extras optional)")


def test_train_script_writes_nonclinical_checkpoint_and_manifest(tmp_path: Path) -> None:
    out = tmp_path / "model.pt"
    run_dir = tmp_path / "run"
    proc = subprocess.run(
        [
            sys.executable,
            str(TRAIN_SCRIPT),
            "--jsonl",
            str(FIXTURE),
            "--out",
            str(out),
            "--epochs",
            "2",
            "--seed",
            "1",
            "--run-dir",
            str(run_dir),
        ],
        cwd=str(REPO),
        capture_output=True,
        text=True,
        check=False,
    )
    assert proc.returncode == 0, proc.stdout + proc.stderr
    assert out.is_file()

    import torch

    payload = torch.load(out, map_location="cpu", weights_only=False)
    assert payload.get("clinically_approved") is False
    assert payload.get("architecture") == "tiny_xr_classifier"
    assert len(payload.get("label_names") or []) >= 2
    assert (run_dir / "manifest.json").is_file()
    manifest = json.loads((run_dir / "manifest.json").read_text(encoding="utf-8"))
    assert manifest["schema"] == "vetmind.experiment_manifest.v1"
    assert manifest["promotable_to_production"] is False
    assert manifest["clinically_approved"] is False
    # Reproducible: seed, code version and the hashes of what went in and came out.
    repro = manifest["reproducibility"]
    assert repro["seed"] == 1 and repro["checkpoint_sha256"] and len(repro["checkpoint_sha256"]) == 64
    assert all(len(i["sha256"]) == 64 for i in repro["inputs"]) and repro["packages"]["torch"]
    assert "test_metrics" in manifest and "n_images" in manifest["test_metrics"]


def test_train_script_refuses_unlabeled_jsonl_without_fallback(tmp_path: Path) -> None:
    empty = tmp_path / "empty.jsonl"
    empty.write_text(
        json.dumps(
            {
                "case_id": "c1",
                "patient_id": "anon-x",
                "finding_id": "f1",
                "evidence_id": "e1",
                "expert_verification_status": "verified",
            }
        )
        + "\n",
        encoding="utf-8",
    )
    out = tmp_path / "model.pt"
    proc = subprocess.run(
        [sys.executable, str(TRAIN_SCRIPT), "--jsonl", str(empty), "--out", str(out), "--epochs", "1"],
        cwd=str(REPO),
        capture_output=True,
        text=True,
        check=False,
    )
    assert proc.returncode != 0
    assert "No labeled rows" in (proc.stderr + proc.stdout)
    assert not out.exists()


ML_FIXTURE = REPO / "ml" / "datasets" / "fixtures" / "tiny_export_multilabel.jsonl"


def test_train_script_is_multi_label_with_val_cuts(tmp_path: Path) -> None:
    out = tmp_path / "ml.pt"
    run_dir = tmp_path / "run"
    proc = subprocess.run(
        [sys.executable, str(TRAIN_SCRIPT), "--jsonl", str(ML_FIXTURE), "--out", str(out),
         "--epochs", "30", "--seed", "0", "--run-dir", str(run_dir)],
        cwd=str(REPO), capture_output=True, text=True, check=False,
    )
    assert proc.returncode == 0, proc.stdout + proc.stderr

    import torch

    payload = torch.load(out, map_location="cpu", weights_only=False)
    assert payload["task"] == "multi_label"
    assert payload["train_meta"]["loss"] == "bce_with_logits_masked"
    assert len(payload["label_names"]) == 3
    n = payload["train_meta"]["n_images"]
    assert n["train"] > 0 and n["val"] > 0
    assert n["train"] + n["val"] + n["test"] == 40  # one target per image, not per mark
    assert all(0.0 < v < 1.0 for v in payload["label_thresholds"].values())
    manifest = json.loads((run_dir / "manifest.json").read_text(encoding="utf-8"))
    assert manifest["val_metrics"]["n_images"] == n["val"]
    assert "per_label" in manifest["val_metrics"]

    # The checkpoint loads in the inference entrypoint and can report several findings.
    sys.path.insert(0, str(REPO / "backend"))
    from app.models.entrypoints._common import checkpoint_label_thresholds

    assert checkpoint_label_thresholds(payload, payload["label_names"]) == payload["label_thresholds"]


def test_train_script_trains_on_real_dicom_pixels_and_reports_skips(tmp_path: Path) -> None:
    """#350: --pixels dicom reads the exported images from disk; one missing image is listed, not fatal."""
    import io

    import numpy as np
    import pydicom

    from app.dicom.fixtures import build_synthetic_instance

    root = tmp_path / "dicom"
    rows = []
    for i in range(24):
        study, sop = f"1.2.826.0.1.350.{i}", f"1.2.826.0.1.350.{i}.1"
        positive = i % 2 == 0
        if i < 23:  # the last image is exported but never copied to the training machine
            ds = pydicom.dcmread(io.BytesIO(build_synthetic_instance(modality="DX", study_uid=study, sop_uid=sop)))
            img = np.full((32, 32), 100 + i, dtype=np.uint16)
            if positive:
                img[10:14, :] = 4000
            ds.Rows, ds.Columns = 32, 32
            ds.PixelData = img.tobytes()
            (root / f"s{i}").mkdir(parents=True)
            ds.save_as(str(root / f"s{i}" / "img.dcm"), enforce_file_format=True)
        rows.append(
            {
                "case_id": f"case-{i}",
                "patient_id": f"anon-{i:04d}",
                "finding_id": f"f{i}",
                "evidence_id": f"ev-{i}",
                "study_instance_uid": study,
                "sop_instance_uid": sop,
                "frame_index": 0,
                "finding_code": "PULMONARY_OPACITY" if positive else "CARDIOMEGALY_SUSPECTED",
                "label_value": 1,
            }
        )
    jsonl = tmp_path / "export.jsonl"
    jsonl.write_text("".join(json.dumps(r) + "\n" for r in rows), encoding="utf-8")
    out, run_dir = tmp_path / "real.pt", tmp_path / "run"

    proc = subprocess.run(
        [sys.executable, str(TRAIN_SCRIPT), "--jsonl", str(jsonl), "--out", str(out), "--epochs", "1",
         "--pixels", "dicom", "--dicom-root", str(root), "--image-size", "32", "--run-dir", str(run_dir)],
        cwd=str(REPO), capture_output=True, text=True, check=False,
    )
    assert proc.returncode == 0, proc.stdout + proc.stderr

    import torch

    meta = torch.load(out, map_location="cpu", weights_only=False)["train_meta"]
    assert meta["synthetic_pixels"] is False
    assert meta["pixels"] == "dicom"
    assert meta["skipped_images"] == [
        {"image_key": "1.2.826.0.1.350.23.1#0", "evidence_ids": ["ev-23"], "reason": "file_not_found"}
    ]
    assert sum(meta["n_images"].values()) == 23
    manifest = json.loads((run_dir / "manifest.json").read_text(encoding="utf-8"))
    assert manifest["synthetic_pixels"] is False
    assert manifest["dicom_index"]["files"] == 23
    assert str(root) not in json.dumps(manifest["skipped_images"])


def test_train_script_refuses_dicom_pixels_without_a_root(tmp_path: Path) -> None:
    proc = subprocess.run(
        [sys.executable, str(TRAIN_SCRIPT), "--jsonl", str(FIXTURE), "--out", str(tmp_path / "m.pt"),
         "--pixels", "dicom"],
        cwd=str(REPO), capture_output=True, text=True, check=False,
    )
    assert proc.returncode != 0
    assert "--dicom-root" in (proc.stderr + proc.stdout)
