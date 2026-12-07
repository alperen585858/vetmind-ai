"""Shared helpers for Vision entrypoints (no torch import at module level)."""

from __future__ import annotations

from pathlib import Path
from typing import Any

import numpy as np

from app.models.entrypoint import InferenceRequest, PreparedTensorBundle
from app.models.errors import InferenceFailedError, ModelUnavailableError
from app.schemas.enums import FindingStatus, ModelExecutionStatus, SourceKind
from app.schemas.model_outputs import (
    ClassificationLabel,
    ClassificationOutput,
    ModelTaskOutputs,
)


def load_prepared_array(prepared: PreparedTensorBundle | None) -> np.ndarray:
    """Load float32 array from in-memory tensor or ``.npy`` artifact path."""
    if prepared is None:
        raise InferenceFailedError("Inference requires PreparedTensorBundle (pixels).")
    if prepared.tensor is not None:
        arr = np.asarray(prepared.tensor)
        if arr.size == 0:
            raise InferenceFailedError("Prepared tensor is empty.")
        return arr.astype(np.float32, copy=False)
    if prepared.artifact_path:
        path = Path(prepared.artifact_path)
        if not path.is_file():
            raise InferenceFailedError(f"Prepared artifact missing: {path}")
        if path.suffix == ".npy" or path.name.endswith(".npy"):
            arr = np.load(str(path))
            return np.asarray(arr).astype(np.float32, copy=False)
        raise InferenceFailedError(
            f"Unsupported prep artifact type for inference: {path.name}"
        )
    raise InferenceFailedError(
        "PreparedTensorBundle has neither in-memory tensor nor .npy artifact."
    )


def empty_outputs(
    request: InferenceRequest,
    *,
    warnings: list[str],
    status: ModelExecutionStatus = ModelExecutionStatus.UNSUPPORTED,
    meta: dict[str, str] | None = None,
) -> ModelTaskOutputs:
    return ModelTaskOutputs(
        model_id=request.model_id,
        model_version=request.model_version,
        case_id=request.case_id,
        execution_status=status,
        source_kind=SourceKind.REAL,
        warnings=list(warnings),
        processing_metadata={
            "calibrated": "false",
            "clinically_validated": "false",
            **(meta or {}),
        },
    )


def scores_to_classification(
    *,
    label_names: list[str],
    scores: list[float],
    threshold: float = 0.5,
    label_thresholds: dict[str, float] | None = None,
) -> ClassificationOutput:
    """Multi-label: each label is judged on its own (sigmoid score vs. its own cut).

    ``label_thresholds`` are per-label cuts tuned on a validation split (stored in the
    checkpoint by the training script); a label without one uses ``threshold``.
    """
    cuts = label_thresholds or {}
    labels: list[ClassificationLabel] = []
    above: list[ClassificationLabel] = []
    for name, score in zip(label_names, scores):
        cut = cuts.get(name, threshold)
        status = (
            FindingStatus.SUSPECTED
            if score >= cut
            else FindingStatus.UNCERTAIN
        )
        labels.append(
            ClassificationLabel(
                label=name,
                score=float(max(0.0, min(1.0, score))),
                finding_status=status,
            )
        )
        if status == FindingStatus.SUSPECTED:
            above.append(labels[-1])
    # Only labels over their cut are reported; none over → empty (no invented findings).
    top = max(above, key=lambda lab: lab.score or 0.0).label if above else None
    return ClassificationOutput(labels=above, top_label=top)


def checkpoint_label_thresholds(payload: Any, label_names: list[str]) -> dict[str, float]:
    """Per-label cuts from a checkpoint (``label_thresholds``); bad values are dropped."""
    if not isinstance(payload, dict):
        return {}
    raw = payload.get("label_thresholds")
    if not isinstance(raw, dict):
        return {}
    out: dict[str, float] = {}
    for name in label_names:
        val = raw.get(name)
        if isinstance(val, (int, float)) and 0.0 < float(val) < 1.0:
            out[name] = float(val)
    return out


def checkpoint_label_names(payload: Any, default: list[str]) -> list[str]:
    if isinstance(payload, dict):
        names = payload.get("label_names")
        if isinstance(names, (list, tuple)) and names:
            return [str(n) for n in names]
        n = payload.get("num_classes")
        if isinstance(n, int) and n > 0:
            return [f"CLASS_{i}" for i in range(n)]
    return list(default)


def require_torch():
    try:
        import torch  # type: ignore[import-not-found]

        return torch
    except Exception as exc:  # noqa: BLE001
        raise ModelUnavailableError(
            "PyTorch unavailable. Install backend/requirements-vision.txt "
            f"({type(exc).__name__})."
        ) from exc
