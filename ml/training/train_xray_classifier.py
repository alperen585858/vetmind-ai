#!/usr/bin/env python3
"""Offline XR classifier training (CPU-safe tiny loop).

Multi-label: one image can carry several findings at once, so each label gets its
own sigmoid and the loss is binary cross-entropy per label (not softmax / cross-
entropy, which would force exactly one finding per image). This matches inference,
which applies sigmoid and judges every label on its own cut.

Export rows are one per evidence mark; they are grouped per image (SOP instance +
frame, else case) into a multi-hot target. ``label_value=0`` rows (a mark the expert
rejected) are explicit negatives. Labels nobody mentioned for an image are negatives
by default (the radiologist read the whole image) or ignored with
``--unmentioned ignore``. Patients are split train/val/test (never frames); per-label
cuts are tuned on val and stored as ``label_thresholds`` in the checkpoint.

Requires: pip install -r backend/requirements-vision.txt

This script does NOT run inside FastAPI and never auto-promotes into the
production Gemini VLM path. Checkpoints are always clinically_approved=false.

Pixels: ``--pixels synthetic`` (default) generates deterministic tensors per image
so the train→checkpoint→LocalTorch wiring can be verified on CPU without data.
``--pixels dicom --dicom-root <folder>`` reads the real images: files are matched
to export rows by study/SOP UID (``ml/training/dicom_dataset.py``); images that
cannot be found or decoded are left out before the patient split and listed in
the checkpoint and run manifest as ``skipped_images`` (evidence ids + reason).
"""

from __future__ import annotations

import argparse
import hashlib
import json
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any


def _repo_root() -> Path:
    return Path(__file__).resolve().parents[2]


def _load_jsonl(path: Path) -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = []
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line:
            continue
        rows.append(json.loads(line))
    return rows


def _label_of(row: dict[str, Any]) -> str | None:
    for key in ("finding_code", "label", "label_name"):
        val = row.get(key)
        if isinstance(val, str) and val.strip():
            return val.strip()
    return None


def _label_value(row: dict[str, Any]) -> int:
    """1 = finding present on this image, 0 = expert rejected it here."""
    val = row.get("label_value", 1)
    return 0 if val in (0, "0", False) else 1


def _image_key(row: dict[str, Any]) -> str:
    """Rows of the same image share one target vector."""
    sop = row.get("sop_instance_uid")
    if isinstance(sop, str) and sop.strip():
        return f"{sop.strip()}#{row.get('frame_index') or 0}"
    return str(row.get("case_id") or row.get("evidence_id") or row.get("finding_id") or "")


def build_multilabel_targets(
    labeled: list[tuple[dict[str, Any], str]],
    label_names: list[str],
    *,
    unmentioned: str = "negative",
) -> list[dict[str, Any]]:
    """Group rows per image into multi-hot targets + a mask of labels we know about.

    A positive beats a rejection of the same label on the same image (the radiologist
    may reject the AI box and draw their own).
    """
    idx = {name: i for i, name in enumerate(label_names)}
    images: dict[str, dict[str, Any]] = {}
    for row, lab in labeled:
        key = _image_key(row)
        img = images.setdefault(
            key,
            {
                "key": key,
                "patient_id": str(row.get("patient_id") or key),
                "pos": set(),
                "neg": set(),
                "ref": {
                    "study_uid": row.get("study_instance_uid"),
                    "sop_uid": row.get("sop_instance_uid"),
                    "frame_index": row.get("frame_index") or 0,
                    "evidence_ids": set(),
                },
            },
        )
        if row.get("evidence_id"):
            img["ref"]["evidence_ids"].add(str(row["evidence_id"]))
        (img["pos"] if _label_value(row) == 1 else img["neg"]).add(idx[lab])
    out: list[dict[str, Any]] = []
    for img in images.values():
        target = [0.0] * len(label_names)
        mask = [1.0 if unmentioned == "negative" else 0.0] * len(label_names)
        for j in img["neg"]:
            mask[j] = 1.0
        for j in img["pos"]:
            target[j] = 1.0
            mask[j] = 1.0
        ref = {**img["ref"], "evidence_ids": sorted(img["ref"]["evidence_ids"])}
        out.append({**img, "ref": ref, "target": target, "mask": mask})
    return sorted(out, key=lambda r: r["key"])


def _synthetic_chw(image_key: str, positive: list[int], size: int = 32):
    """Deterministic synthetic image so training works without DICOM pixels."""
    import numpy as np

    digest = hashlib.sha256(image_key.encode("utf-8")).digest()
    seed = int.from_bytes(digest[:8], "little") % (2**32 - 1)
    rng = np.random.default_rng(seed)
    img = rng.random((1, size, size), dtype=np.float32)
    # Paint a weak cue per present finding so the tiny net can fit in a few epochs.
    for label_index in positive:
        band = (label_index * 3) % size
        img[:, band : band + 2, :] = 0.9
    return img


def _write_experiment_manifest(path: Path, payload: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")


def main() -> int:
    parser = argparse.ArgumentParser(description="Train tiny XR classifier from export JSONL (offline)")
    parser.add_argument("--out", required=True, help="Output .pt checkpoint path")
    parser.add_argument("--jsonl", default="", help="Training export JSONL (preferred)")
    parser.add_argument("--manifest", default="", help="Optional dataset manifest JSON with label_names")
    parser.add_argument("--epochs", type=int, default=3)
    parser.add_argument("--seed", type=int, default=0)
    parser.add_argument("--lr", type=float, default=1e-2)
    parser.add_argument(
        "--unmentioned",
        choices=("negative", "ignore"),
        default="negative",
        help="Labels not marked on an image: treat as absent (default) or leave out of the loss",
    )
    parser.add_argument(
        "--pixels",
        choices=("synthetic", "dicom"),
        default="synthetic",
        help="synthetic: deterministic fake images (contract runs); dicom: real pixels from --dicom-root",
    )
    parser.add_argument("--dicom-root", default="", help="Folder of .dcm files, matched to the export by UID")
    parser.add_argument("--image-size", type=int, default=64, help="Square input size for --pixels dicom")
    parser.add_argument("--split-salt", default="vetmind-ml", help="Patient split salt (match the export)")
    parser.add_argument("--run-dir", default="", help="Optional ml/runs/<id> directory for experiment manifest")
    parser.add_argument(
        "--allow-empty-fallback",
        action="store_true",
        help="If JSONL missing/empty, emit random-init checkpoint (integration only)",
    )
    args = parser.parse_args()

    repo = _repo_root()
    sys.path.insert(0, str(repo / "backend"))
    sys.path.insert(0, str(repo))

    from app.models.entrypoints._common import require_torch
    from app.models.entrypoints.xray_monai import TinyXRClassifier, save_tiny_checkpoint

    torch = require_torch()
    device = "cuda" if torch.cuda.is_available() else "cpu"

    rows: list[dict[str, Any]] = []
    if args.jsonl:
        jsonl_path = Path(args.jsonl)
        if not jsonl_path.is_file():
            raise SystemExit(f"JSONL not found: {jsonl_path}")
        rows = _load_jsonl(jsonl_path)

    label_names: list[str] | None = None
    if args.manifest:
        raw = json.loads(Path(args.manifest).read_text(encoding="utf-8"))
        label_names = list(raw.get("label_names") or []) or None

    labeled = [(r, _label_of(r)) for r in rows]
    labeled = [(r, lab) for r, lab in labeled if lab]
    if not labeled:
        if not args.allow_empty_fallback and args.jsonl:
            raise SystemExit(
                "No labeled rows (need finding_code/label). Refusing silent random checkpoint. "
                "Pass --allow-empty-fallback only for wiring smoke tests."
            )
        out = save_tiny_checkpoint(args.out, label_names=label_names, seed=args.seed)
        print(f"Wrote non-clinical fallback checkpoint (clinically_approved=false): {out}")
        return 0

    labels_sorted = sorted({lab for _, lab in labeled})
    if label_names:
        # Keep declared order; append any extras from data.
        for lab in labels_sorted:
            if lab not in label_names:
                label_names.append(lab)
    else:
        label_names = labels_sorted

    from ml.evaluation.metrics import best_f1_threshold, binary_auroc, macro_f1, score_held_out
    from ml.evaluation.patient_split import assert_no_patient_leakage, split_patients
    from ml.training.reproducibility import reproducibility_block

    images = build_multilabel_targets(labeled, label_names, unmentioned=args.unmentioned)
    pixels: dict[str, Any] = {}
    skipped: list[dict[str, Any]] = []
    dicom_index_meta: dict[str, int] | None = None
    if args.pixels == "dicom":
        if not args.dicom_root:
            raise SystemExit("--pixels dicom needs --dicom-root")
        from ml.training.dicom_dataset import build_index, load_images

        index = build_index(args.dicom_root)
        dicom_index_meta = {
            "files": len(index.files),
            "unreadable_files": index.unreadable,
            "duplicate_files": index.duplicates,
        }
        kept, skipped_items = load_images(images, index, size=args.image_size)
        skipped = [s.as_dict() for s in skipped_items]
        for s in skipped:
            print(f"skipped image evidence={','.join(s['evidence_ids']) or '-'} reason={s['reason']}")
        pixels = {im["key"]: chw for im, chw in kept}
        images = [im for im, _ in kept]
        if not images:
            raise SystemExit(
                f"No image could be loaded from --dicom-root ({len(skipped)} skipped). "
                "Check that the files are the exported studies and are not encrypted."
            )
    splits = split_patients([im["patient_id"] for im in images], salt=args.split_salt)
    assert_no_patient_leakage(splits)
    part = {pid: name for name, pids in splits.items() for pid in pids}
    train_imgs = [im for im in images if part[im["patient_id"]] == "train"]
    val_imgs = [im for im in images if part[im["patient_id"]] == "val"]
    test_imgs = [im for im in images if part[im["patient_id"]] == "test"]
    if not train_imgs:
        # Too few patients for a split (fixtures, smoke runs): train on all, no val metrics.
        train_imgs, val_imgs, test_imgs = images, [], []

    def _tensors(group: list[dict[str, Any]]):
        x = torch.stack(
            [
                torch.from_numpy(
                    pixels[im["key"]]
                    if args.pixels == "dicom"
                    else _synthetic_chw(im["key"], [j for j, t in enumerate(im["target"]) if t == 1.0])
                )
                for im in group
            ]
        ).to(device)
        y = torch.tensor([im["target"] for im in group], dtype=torch.float32, device=device)
        m = torch.tensor([im["mask"] for im in group], dtype=torch.float32, device=device)
        return x, y, m

    torch.manual_seed(args.seed)
    module = TinyXRClassifier(num_classes=len(label_names)).to(device)
    module.net.train()
    opt = torch.optim.Adam(module.net.parameters(), lr=args.lr)
    x, y, m = _tensors(train_imgs)
    # Rare findings: weight positives by negatives/positives per label (clipped).
    n_pos = (y * m).sum(dim=0)
    n_neg = ((1 - y) * m).sum(dim=0)
    pos_weight = (n_neg / n_pos.clamp_min(1.0)).clamp(1.0, 50.0)
    loss_fn = torch.nn.BCEWithLogitsLoss(reduction="none", pos_weight=pos_weight)

    started = time.time()
    last_loss = None
    for epoch in range(max(1, args.epochs)):
        opt.zero_grad(set_to_none=True)
        logits = module.forward(x)
        loss = (loss_fn(logits, y) * m).sum() / m.sum().clamp_min(1.0)
        loss.backward()
        opt.step()
        last_loss = float(loss.detach().cpu().item())
        print(f"epoch={epoch + 1}/{args.epochs} loss={last_loss:.4f} device={device}")

    def _predict(group: list[dict[str, Any]]):
        module.net.eval()
        gx, gy, gm = _tensors(group)
        with torch.no_grad():
            probs = torch.sigmoid(module.forward(gx)).cpu().tolist()
        return probs, gy.cpu().tolist(), gm.cpu().tolist()

    label_thresholds: dict[str, float] = {}
    val_metrics: dict[str, Any] = {"n_images": len(val_imgs)}
    if val_imgs:
        probs, truth, mask = _predict(val_imgs)
        per_label: dict[str, Any] = {}
        for j, name in enumerate(label_names):
            ps = [probs[i][j] for i in range(len(probs)) if mask[i][j] == 1.0]
            ys = [int(truth[i][j]) for i in range(len(probs)) if mask[i][j] == 1.0]
            cut, f1 = best_f1_threshold(ps, ys)
            if any(ys):
                label_thresholds[name] = round(cut, 4)
            per_label[name] = {"n": len(ys), "n_pos": sum(ys), "auroc": binary_auroc(ps, ys), "f1": f1}
        cuts = [label_thresholds.get(n, 0.5) for n in label_names]
        preds = [[1 if p >= c else 0 for p, c in zip(row, cuts)] for row in probs]
        val_metrics.update(
            {
                "macro_f1_tuned": macro_f1([[int(t) for t in row] for row in truth], preds),
                "per_label": per_label,
            }
        )
        print(f"val images={len(val_imgs)} macro_f1={val_metrics['macro_f1_tuned']:.3f}")

    # Held-out test: scored once, with the thresholds chosen on val (never tuned on test).
    test_metrics: dict[str, Any] = {"n_images": len(test_imgs)}
    if test_imgs:
        probs, truth, mask = _predict(test_imgs)
        cuts = [label_thresholds.get(n, 0.5) for n in label_names]
        test_metrics.update(
            score_held_out(
                probs, truth, mask, cuts, label_names,
                patients=[im["patient_id"] for im in test_imgs], seed=args.seed,
            )
        )
        print(f"test images={len(test_imgs)} macro_f1={test_metrics['macro_f1']:.3f}")

    out_path = Path(args.out)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    payload = {
        "model_id": "vet-xr-thorax-v1",
        "version": "0.0.2-cpu-train",
        "architecture": "tiny_xr_classifier",
        "label_names": label_names,
        "num_classes": len(label_names),
        "task": "multi_label",
        "label_thresholds": label_thresholds,
        "clinically_approved": False,
        "state_dict": module.state_dict(),
        "train_meta": {
            "epochs": args.epochs,
            "final_loss": last_loss,
            "n_rows": len(labeled),
            "n_images": {"train": len(train_imgs), "val": len(val_imgs), "test": len(test_imgs)},
            "loss": "bce_with_logits_masked",
            "unmentioned": args.unmentioned,
            "device": device,
            "synthetic_pixels": args.pixels == "synthetic",
            "pixels": args.pixels,
            "skipped_images": skipped,
            "dicom_index": dicom_index_meta,
            "source_jsonl": Path(args.jsonl).name if args.jsonl else None,
        },
    }
    torch.save(payload, str(out_path))

    run_dir = Path(args.run_dir) if args.run_dir else (repo / "ml" / "runs" / datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ"))
    manifest = {
        "schema": "vetmind.experiment_manifest.v1",
        "created_at": datetime.now(timezone.utc).isoformat(),
        "framework": "pytorch",
        "device": device,
        "checkpoint_path": str(out_path.resolve()),
        "clinically_approved": False,
        "promotable_to_production": False,
        "production_routing": "never_auto_promote_gemini_path",
        "n_rows": len(labeled),
        "label_names": label_names,
        "task": "multi_label",
        "n_images": {"train": len(train_imgs), "val": len(val_imgs), "test": len(test_imgs)},
        "val_metrics": val_metrics,
        "test_metrics": test_metrics,
        "label_thresholds": label_thresholds,
        "reproducibility": reproducibility_block(
            seed=args.seed,
            split_salt=args.split_salt,
            inputs=[Path(args.jsonl)] if args.jsonl else [],
            checkpoint=out_path,
            repo=repo,
        ),
        "epochs": args.epochs,
        "final_loss": last_loss,
        "duration_s": round(time.time() - started, 3),
        "pixels": args.pixels,
        "synthetic_pixels": args.pixels == "synthetic",
        "skipped_images": skipped,
        "dicom_index": dicom_index_meta,
        "notes": (
            "CPU-safe contract train on synthetic pixels from export labels. Not clinical."
            if args.pixels == "synthetic"
            else "Tiny CPU train on real DICOM pixels from export labels. Not clinical."
        ),
    }
    _write_experiment_manifest(run_dir / "manifest.json", manifest)
    print(f"Wrote non-clinical checkpoint (clinically_approved=false): {out_path}")
    print(f"Experiment manifest: {run_dir / 'manifest.json'}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
