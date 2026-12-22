#!/usr/bin/env python3
"""How fast is a vision model on this machine, how much memory does it take, and does its answer parse?

Sends drawn slices (no patient data) through the slice-reading step itself: same prompt, privacy
check, request and answer parser as an analysis. It says nothing about which model reads better;
that needs labelled cases (scripts/reference_eval.py).

  cd backend && python scripts/vlm_bench.py --models qwen3.5:9b,ministral-3:14b
  # a llama.cpp server (its address must be in VETMIND_TRUSTED_MODEL_ORIGINS); memory: nvidia-smi there
  python scripts/vlm_bench.py --provider openai-compatible --base-url http://<ip>:8082/v1 --models <alias>

Start Ollama with OLLAMA_NO_CLOUD=1, or the privacy check refuses every image. On Windows use
127.0.0.1, not localhost. The first batch of an Ollama model includes loading it.
Run it on the machine with the card: "Card GB" is what nvidia-smi gained here. Ollama's own figure
leaves out part of a model that brings a helper model (gemma4:12b: 1.5 GB reported). Times and
memory come only from batches with a readable answer; a model that fails has "-" there.
"""

from __future__ import annotations

import argparse
import json
import statistics
import subprocess
import sys
import tempfile
import time
from dataclasses import asdict, dataclass, field
from io import BytesIO
from pathlib import Path
from typing import Any

import httpx
import numpy as np
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from app.models import vlm_vision  # noqa: E402
from app.models.errors import ImagingAdapterError  # noqa: E402
from app.models.vlm_grounding import SentFrame  # noqa: E402
from app.schemas.case import CaseRecord  # noqa: E402
from app.schemas.enums import AnatomicalRegion, Modality, Species  # noqa: E402
from app.storage.quarantine import QuarantineStore  # noqa: E402

UNLOAD_WAIT_S = 3.0


@dataclass
class ModelResult:
    model: str
    load_s: float | None = None
    batch_s: list[float] = field(default_factory=list)  # readable ones, without the first, loading batch
    input_tokens: int = 0  # largest request
    output_tokens: list[int] = field(default_factory=list)
    batches: int = 0
    readable: int = 0
    errors: list[str] = field(default_factory=list)
    size_gb: float | None = None
    gpu_gb: float | None = None
    context: int | None = None
    card_gb: float | None = None  # nvidia-smi with the model loaded, minus before; Ollama only

    @property
    def batch_median_s(self) -> float | None:
        return statistics.median(self.batch_s) if self.batch_s else None

    @property
    def gpu_share(self) -> float | None:
        return self.gpu_gb / self.size_gb if self.size_gb and self.gpu_gb is not None else None


def drawn_slice(seed: int, edge: int) -> bytes:
    """A skull-like phantom with noise: the size and detail of a slice, no clinical content."""
    rng = np.random.default_rng(seed)
    img = Image.new("L", (edge, edge), 8)
    draw = ImageDraw.Draw(img)
    for scale, grey in ((0.44, 210), (0.40, 70), (0.36, 120), (0.10, 190)):
        rx, ry = edge * scale * rng.uniform(0.9, 1.0), edge * scale * rng.uniform(0.75, 0.9)
        draw.ellipse((edge / 2 - rx, edge / 2 - ry, edge / 2 + rx, edge / 2 + ry), fill=grey)
    pixels = np.asarray(img, dtype=np.float32) + rng.normal(0, 9, (edge, edge))
    out = BytesIO()
    Image.fromarray(np.clip(pixels, 0, 255).astype(np.uint8)).save(out, format="PNG")
    return out.getvalue()


def frames(batch: int, images: int, edge: int) -> list[SentFrame]:
    return [
        SentFrame(
            index=i + 1, png=drawn_slice(batch * 100 + i, edge), sop_instance_uid=f"1.2.3.{batch}.{i}",
            series_instance_uid="1.2.3", instance_number=batch * images + i + 1, frame_index=0,
            series_description="T2W TRA", is_localizer=False, width=edge, height=edge,
        )
        for i in range(images)
    ]


def _ollama(base_url: str, path: str, body: dict[str, Any] | None = None) -> dict[str, Any]:
    url = base_url.rstrip("/").removesuffix("/v1") + path
    response = httpx.post(url, json=body, timeout=60) if body is not None else httpx.get(url, timeout=10)
    response.raise_for_status()
    return response.json()


def card_used_gb() -> float | None:
    try:
        out = subprocess.run(
            ["nvidia-smi", "--query-gpu=memory.used", "--format=csv,noheader,nounits"],
            capture_output=True, text=True, timeout=20, check=True,
        ).stdout
        return sum(float(line) for line in out.split()) * 1048576 / 1e9
    except (OSError, ValueError, subprocess.SubprocessError):
        return None


def unload(base_url: str, model: str) -> None:
    _ollama(base_url, "/api/generate", {"model": model, "keep_alive": 0})


def loaded(base_url: str) -> dict[str, dict[str, Any]]:
    return {m["name"]: m for m in _ollama(base_url, "/api/ps").get("models", [])}


def measure(
    model: str, *, provider: str, base_url: str, batches: int, images: int, edge: int, timeout_s: float,
    reasoning_effort: str | None,
) -> ModelResult:
    result = ModelResult(model=model, batches=batches + 1)
    ollama = provider == "ollama"
    if ollama:
        try:
            unload(base_url, model)
        except httpx.HTTPError as exc:  # not installed, or no server: the other models still get their turn
            result.errors.append(f"not measured: {exc}"[:200])
            return result
        time.sleep(UNLOAD_WAIT_S)  # the card is freed a moment after the answer
    before = card_used_gb()
    calls: list[dict[str, Any]] = []
    original = vlm_vision.record_call
    vlm_vision.record_call = lambda **kw: calls.append(kw)  # read the token counts, keep them out of the ledger
    case = CaseRecord(
        case_id="vlm-bench", patient_name="-", species=Species.CANINE, modality=Modality.MR,
        anatomical_region=AnatomicalRegion.BRAIN,
    )
    try:
        with tempfile.TemporaryDirectory() as tmp:
            vlm = vlm_vision.OpenAiCompatibleVlmVisionModel(
                model_id="vlm-bench", chat_model_id=model, base_url=base_url, api_key=None,
                quarantine=QuarantineStore(Path(tmp)), timeout_s=timeout_s, max_images=images, provider=provider,
                reasoning_effort=reasoning_effort,
            )
            for batch in range(batches + 1):
                sent = frames(batch, images, edge)
                started = time.monotonic()
                try:
                    answer = vlm._call_vlm(case, sent, insist=False, batch_index=batch, batch_total=batches + 1)
                except ImagingAdapterError as exc:
                    result.errors.append(str(exc)[:200])
                    continue
                seconds = time.monotonic() - started
                if not answer.get("findings") and not answer.get("systematic_review"):
                    result.errors.append("empty answer: neither findings nor a systematic review")  # the app asks again
                    continue
                result.readable += 1
                if result.readable == 1:  # after a failed first batch, loading may fall into this one
                    result.load_s = seconds
                else:
                    result.batch_s.append(seconds)
    finally:
        vlm_vision.record_call = original
    result.input_tokens = max((c["input_tokens"] for c in calls), default=0)
    result.output_tokens = [c["output_tokens"] for c in calls]
    after = card_used_gb()
    if ollama and result.readable and before is not None and after is not None:
        result.card_gb = after - before
    if ollama:
        try:
            running = loaded(base_url)
            info = running.get(model) or running.get(f"{model}:latest")
            if info and result.readable:
                result.size_gb, result.gpu_gb = info["size"] / 1e9, info["size_vram"] / 1e9
                result.context = info.get("context_length")
            unload(base_url, model)  # the next model gets the whole card
        except httpx.HTTPError as exc:  # keep what was measured
            result.errors.append(f"memory not read: {exc}"[:200])
    return result


def render(results: list[ModelResult]) -> str:
    def num(value: float | None, digits: int = 1) -> str:
        return "-" if value is None else f"{value:.{digits}f}"

    rows = [
        "| Model | First batch s (with loading) | Batch s (median) | Card GB | Ollama GB | On GPU | Tokens in / context "
        "| Tokens out (median) | Readable |",
        "|---|---:|---:|---:|---:|---:|---:|---:|---:|",
    ]
    for r in results:
        share = "-" if r.gpu_share is None else f"{r.gpu_share:.0%}"
        out = num(statistics.median(r.output_tokens) if r.output_tokens else None, 0)
        rows.append(
            f"| {r.model} | {num(r.load_s)} | {num(r.batch_median_s)} | {num(r.card_gb)} | {num(r.size_gb)} | {share} "
            f"| {r.input_tokens} / {r.context or '-'} | {out} | {r.readable}/{r.batches} |"
        )
    return "\n".join(rows)


def main() -> int:
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    parser = argparse.ArgumentParser(description=(__doc__ or "").splitlines()[0])
    parser.add_argument("--models", required=True, help="comma-separated; must be installed already")
    parser.add_argument("--provider", default="ollama")
    parser.add_argument("--base-url", default="http://127.0.0.1:11434/v1")
    parser.add_argument("--batches", type=int, default=2, help="measured batches after the loading one")
    parser.add_argument("--images", type=int, default=6, help="slices per request, as VETMIND_VLM_MAX_IMAGES")
    parser.add_argument("--edge", type=int, default=1024, help="slice edge in pixels")
    parser.add_argument("--timeout", type=float, default=900.0)
    parser.add_argument("--reasoning-effort", default="none", help='"" leaves the field out of the request')
    parser.add_argument("--json", type=Path, help="also write the raw numbers here")
    args = parser.parse_args()
    if args.provider == "ollama":
        try:
            others = sorted(loaded(args.base_url))
        except httpx.HTTPError as exc:
            parser.error(f"no Ollama at {args.base_url}: {exc}")
        if others:
            print(f"Already loaded, sharing the memory: {', '.join(others)}", file=sys.stderr)
    results: list[ModelResult] = []
    for model in [m.strip() for m in args.models.split(",") if m.strip()]:
        print(f"{model} ...", file=sys.stderr, flush=True)
        results.append(measure(
            model, provider=args.provider, base_url=args.base_url, batches=args.batches, images=args.images,
            edge=args.edge, timeout_s=args.timeout, reasoning_effort=args.reasoning_effort or None,
        ))
        for error in results[-1].errors:
            print(f"   {error}", file=sys.stderr)
        if args.json:  # after every model: a stopped run keeps what it has
            args.json.write_text(json.dumps([asdict(r) for r in results], indent=1), encoding="utf-8")
    print(render(results))
    for r in results:
        if r.context and r.input_tokens + max(r.output_tokens, default=0) > 0.9 * r.context:
            print(f"{r.model}: request and answer fill the context of {r.context}; raise OLLAMA_CONTEXT_LENGTH.")
    return 0 if all(r.readable == r.batches for r in results) else 1


if __name__ == "__main__":
    raise SystemExit(main())
