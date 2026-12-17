# VetMind offline ML (training / evaluation)

This tree is **not** imported by the FastAPI app by default.

Use it on GPU workstations to collect governed veterinary datasets, train/fine-tune
PyTorch+MONAI models, evaluate with patient-level splits, and publish model cards
before copying approved weights into `artifacts/` for production inference.

## Layout

```text
ml/
  datasets/       # manifests, licenses, patient splits
  training/       # train scripts (require requirements-vision.txt)
    spine_seg/    # spine MRI segmentation on SPIDER (see its README)
  evaluation/     # metrics + leakage checks
  model_cards/    # versioned approval docs
  tests/          # CPU tests on synthetic data (run in CI)
  configs/        # YAML train/infer configs
  remote/         # run training on the Windows GPU workstation over SSH (see its README)
```

## Rules

- Split by **patient/animal ID** (never by frame).
- Human radiology weights are initialization only — not clinically reliable for veterinary use.
- Do not mark `clinically_approved=true` without external validation + human sign-off.
- Production loads weights via `VETMIND_LOCAL_TORCH_*` entrypoints under `backend/app/models/entrypoints/`.
- **Never auto-promote** checkpoints into the routed analysis path (default is mock; VLM and LocalTorch are opt-in) — see [docs/MODEL_PROMOTION.md](../docs/MODEL_PROMOTION.md).

## CPU-safe train contract

```bash
# from repo root, with backend/requirements-vision.txt installed
python ml/training/train_xray_classifier.py \
  --jsonl ml/datasets/fixtures/tiny_export.jsonl \
  --out /tmp/vet-xr-tiny.pt \
  --epochs 3 \
  --run-dir ml/runs/local-smoke
```

- Reads training-export JSONL (`finding_code` required for a real loop).
- Uses **synthetic pixels** when DICOM pixel paths are absent (software gate only).
- Writes `clinically_approved=false` checkpoint + `ml/runs/*/manifest.json`.
- Refuses unlabeled JSONL unless `--allow-empty-fallback` (wiring smoke only).
- **Multi-label.** One image can have several findings, so each label has its own sigmoid and the loss is
  masked binary cross-entropy (`BCEWithLogitsLoss`, `pos_weight` for rare findings). Softmax / cross-entropy
  would force exactly one finding per image and would not match inference, which applies sigmoid.
- Export rows (one per mark) are grouped per image (SOP instance + frame, else case) into a multi-hot target.
  Export with `include_negatives: true` to get rejected marks as `label_value: 0` rows (hard negatives).
  Labels not mentioned for an image count as absent; `--unmentioned ignore` leaves them out of the loss.
- Patients are split train / val / test (never frames). Per-label cuts are tuned on val (best F1) and stored
  as `label_thresholds` in the checkpoint; the entrypoints use them instead of a flat 0.5. Val AUROC / F1 per
  label go into the run manifest. Fixture with several findings per image:
  `ml/datasets/fixtures/tiny_export_multilabel.jsonl`.
