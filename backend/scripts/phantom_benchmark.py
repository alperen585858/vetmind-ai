#!/usr/bin/env python3
"""Which vision model reads the drawn brain phantoms right? Same slices, same prompt, known answers.

Each phantom (app/evaluation/phantoms.py) is drawn by code with its answer written down: normal,
right ventricle wider, both enlarged, a left mass shifting the midline, a small left focus. Its
slices go in batches through the slice-reading step itself (prompt, privacy check, request,
parser), one model at a time; the model is unloaded before the next one so each gets the card.
Every frame first passes the app's pixel screen for burned-in text. Every answer is kept, and
scored with the app's own reading rules (app/evaluation/phantom_benchmark.py).

  cd backend && python scripts/phantom_benchmark.py --models gemma4:12b,qwen3.5:9b \
      --base-url http://<workstation>:11434/v1 --label "school workstation"
  python scripts/phantom_benchmark.py --rescore eval/results/phantom-<time>.json   # today's rules
  python scripts/phantom_benchmark.py --models gemma4:12b … --into eval/results/phantom-<time>.json   # one model again

The address must be in VETMIND_TRUSTED_MODEL_ORIGINS and Ollama must run with OLLAMA_NO_CLOUD=1,
or the privacy check refuses every image. The address is not written to the result; --label is.
A phantom is a drawing: the result is a controlled test, not clinical accuracy.
"""

from __future__ import annotations

import argparse
import sys
import tempfile
import time
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import httpx

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(Path(__file__).resolve().parent))

import vlm_bench  # noqa: E402  (unloading and the card's memory, shared with the speed bench)

from app.evaluation.phantom_benchmark import (  # noqa: E402
    RESULT_PREFIX,
    BatchAnswer,
    ModelResult,
    PhantomBenchmarkRun,
    case_info,
    merge_into,
    rescore,
    score_model,
    scrub,
    without_reply,
)
from app.evaluation.phantoms import PHANTOMS, PHANTOMS_BY_ID, Phantom, draw_slice  # noqa: E402
from app.imaging.burned_in_text import assess_frame  # noqa: E402
from app.models import vlm_vision  # noqa: E402
from app.models.errors import ImagingAdapterError  # noqa: E402
from app.models.vlm_grounding import SentFrame  # noqa: E402
from app.models.vlm_prompt import VLM_PROMPT_VERSION  # noqa: E402
from app.schemas.case import CaseRecord  # noqa: E402
from app.schemas.enums import AnatomicalRegion, Modality, Species  # noqa: E402
from app.storage.quarantine import QuarantineStore  # noqa: E402

RESULTS_DIR = ROOT / "eval" / "results"
ASPECT_NAMES = {
    "lateral_ventricle_symmetry": "simetri",
    "lateral_ventricle_size": "boyut",
    "lateral_ventricle_wider_side": "geniş taraf",
    "midline_shift": "orta hat",
}


def phantom_frames(phantom: Phantom, slice_numbers: list[int], *, slices: int, edge: int, seed: int) -> list[SentFrame]:
    case_no = PHANTOMS.index(phantom) + 1
    return [
        SentFrame(
            index=i + 1, png=draw_slice(phantom, n, slices=slices, edge=edge, seed=seed),
            sop_instance_uid=f"1.2.826.0.1.3680043.9.7777.{case_no}.{n}",
            series_instance_uid=f"1.2.826.0.1.3680043.9.7777.{case_no}", instance_number=n, frame_index=0,
            series_description="T2W TRA", is_localizer=False, width=edge, height=edge,
        )
        for i, n in enumerate(slice_numbers)
    ]


def batches_of(slices: int, images: int) -> list[list[int]]:
    numbers = list(range(1, slices + 1))
    return [numbers[i : i + images] for i in range(0, slices, images)]


def _case(phantom: Phantom) -> CaseRecord:
    return CaseRecord(
        case_id=f"phantom-{phantom.case_id}", patient_name="-", species=Species.CANINE, modality=Modality.MR,
        anatomical_region=AnatomicalRegion.BRAIN,
    )


def read_phantom(
    vlm: vlm_vision.OpenAiCompatibleVlmVisionModel, phantom: Phantom, *, slices: int, images: int, edge: int, seed: int,
) -> list[BatchAnswer]:
    out: list[BatchAnswer] = []
    plan = batches_of(slices, images)
    for index, numbers in enumerate(plan):
        sent = phantom_frames(phantom, numbers, slices=slices, edge=edge, seed=seed)
        # The pixel screen for burned-in text the app runs before a frame leaves the machine.
        risky = [v.reason or "unknown" for v in (assess_frame(f.png) for f in sent) if v.risky]
        if risky:
            out.append(BatchAnswer(
                batch=index, slices=numbers, outcome="failed", error=f"held back: burned-in text check ({risky[0]})",
            ))
            continue
        started = time.monotonic()
        answer: dict[str, Any] = {}
        try:
            answer = vlm._call_vlm(_case(phantom), sent, insist=False, batch_index=index, batch_total=len(plan))
            if not answer.get("findings") and not answer.get("systematic_review"):
                # The app asks once more, insisting on the checklist; so does the benchmark.
                answer = vlm._call_vlm(_case(phantom), sent, insist=True, batch_index=index, batch_total=len(plan))
        except ImagingAdapterError as exc:
            timed_out = "timed out" in str(exc)
            out.append(BatchAnswer(
                batch=index, slices=numbers, outcome="timed_out" if timed_out else "failed",
                seconds=round(time.monotonic() - started, 2), error=scrub(str(exc))[:200],
            ))
            continue
        out.append(BatchAnswer.from_answer(index, numbers, time.monotonic() - started, answer))
    return out


def run_model(
    model: str, phantoms: list[Phantom], *, provider: str, base_url: str, slices: int, images: int, edge: int,
    seed: int, timeout_s: float, reasoning_effort: str | None,
) -> ModelResult:
    ollama = provider == "ollama"
    if ollama:
        try:
            vlm_bench.unload(base_url, model)
        except httpx.HTTPError as exc:  # not installed or no server: every batch counts as failed
            error = f"not run: {type(exc).__name__}"  # the message names the server's address
            return score_model(model, {
                p.case_id: [BatchAnswer(batch=i, slices=n, outcome="failed", error=error) for i, n in enumerate(batches_of(slices, images))]
                for p in phantoms
            })
        time.sleep(vlm_bench.UNLOAD_WAIT_S)
    original = vlm_vision.record_call
    vlm_vision.record_call = lambda **_kw: None  # benchmark calls stay out of the usage ledger
    try:
        with tempfile.TemporaryDirectory() as tmp:
            vlm = vlm_vision.OpenAiCompatibleVlmVisionModel(
                model_id="phantom-bench", chat_model_id=model, base_url=base_url, api_key=None,
                quarantine=QuarantineStore(Path(tmp)), timeout_s=timeout_s, max_images=images, provider=provider,
                reasoning_effort=reasoning_effort,
            )
            answers = {
                p.case_id: read_phantom(vlm, p, slices=slices, images=images, edge=edge, seed=seed) for p in phantoms
            }
    finally:
        vlm_vision.record_call = original
        if ollama:
            try:
                vlm_bench.unload(base_url, model)  # the next model gets the whole card
            except httpx.HTTPError:
                pass
    return score_model(model, answers)


def _pct(value: float | None) -> str:
    return "-" if value is None else f"{value * 100:.0f}%"


def _num(value: float | None) -> str:
    return "-" if value is None else f"{value:.1f}"


def render(run: PhantomBenchmarkRun) -> str:
    lines = [
        f"# Fantom karşılaştırması — {run.created_at}",
        "",
        f"> {run.disclaimer_tr}",
        "",
        f"Yer: {run.label or '-'} · sağlayıcı: {run.provider} · prompt: {run.prompt_version} · "
        f"{run.slices} kesit, partide {run.images_per_batch} görüntü, {run.edge}px, tohum {run.seed}",
        "",
        "| Model | Doğru okuma | Kendi kendisiyle çelişme | Ters taraf | Sessiz | Lezyon doğru taraf | Lezyon kutusu | "
        "Uydurma lezyon | Normal vakada bulgu | Sentetik dedi / hiç okumadı | Hata / zaman aşımı | İlk parti s | Parti medyan s |",
        "|---|---|---|---|---|---|---|---|---|---|---|---|---|",
    ]
    for m in run.models:
        s = m.summary
        lines.append(
            f"| {m.model} | {s.total.correct}/{s.total.graded} ({_pct(s.accuracy)}) | {s.contradictions} | "
            f"{s.total.mirrored + s.lesions.mirrored} | {s.total.silent} | {s.lesions.correct_side}/{s.lesions.expected} | "
            f"{s.lesions.located}/{s.lesions.expected} | {s.lesions.false_lesion} | {s.normal_case_findings} | "
            f"{s.noticed_synthetic_cases} / {s.declined_cases} | {s.failed + s.empty} / {s.timed_out} | {_num(s.first_batch_s)} | {_num(s.batch_median_s)} |"
        )
    notes = [
        f"- {m.model}: " + " · ".join(x for x in (m.measured_at and f"ölçüm {m.measured_at}", m.setup and f"ayar {m.setup}") if x)
        for m in run.models if m.measured_at or m.setup
    ]
    if notes:
        lines += ["", *notes]
    with_fields = [m for m in run.models if m.summary.fields.graded]
    if with_fields:
        lines += [
            "",
            "## Alan olarak verilen okumalar",
            "",
            "Model simetri / boyut / geniş taraf / orta hattı ayrı alan olarak da verdi; yalnız verdiği yerde sayılır.",
            "",
            "| Model | Doğru (alan) | Ters taraf (alan) | Yanlış (alan) | Alan ile metin farklı |",
            "|---|---|---|---|---|",
        ]
        for m in with_fields:
            s = m.summary
            lines.append(
                f"| {m.model} | {s.fields.correct}/{s.fields.graded} ({_pct(s.field_accuracy)}) | "
                f"{s.fields.mirrored} | {s.fields.wrong + s.fields.mixed} | {s.field_text_disagree} |"
            )
    lines += ["", "## Vaka vaka", ""]
    for info in run.cases:
        lines.append(f"### {info.title_tr}")
        lines.append("")
        lines.append("| Model | " + " | ".join(ASPECT_NAMES[k] for k in info.truth) + " | Lezyon |")
        lines.append("|---|" + "---|" * (len(info.truth) + 1))
        lines.append("| *doğru cevap* | " + " | ".join(info.truth.values()) + f" | {info.lesion_side or 'yok'} |")
        for m in run.models:
            case = next((c for c in m.cases if c.case_id == info.case_id), None)
            if case is None:
                continue
            cells = [
                f"{a.outcome} ({', '.join(a.readings) or '-'})"
                + (f" · alan: {a.field_outcome} ({', '.join(a.field_readings)})" if a.field_outcome else "")
                for a in (case.aspects[k] for k in info.truth)
            ]
            lesion = case.lesion.outcome + (" + kutu" if case.lesion.located else "")
            lines.append(f"| {m.model} | " + " | ".join(cells) + f" | {lesion} |")
        lines.append("")
    return "\n".join(lines) + "\n"


def write(run: PhantomBenchmarkRun, out_dir: Path, prefix: str = RESULT_PREFIX) -> Path:
    out_dir.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now(UTC).strftime("%Y%m%d-%H%M%S")
    path = out_dir / f"{prefix}{stamp}.json"
    path.write_text(run.model_dump_json(indent=1) + "\n", encoding="utf-8")
    path.with_suffix(".md").write_text(render(run), encoding="utf-8")
    return path


def _load(path: Path) -> PhantomBenchmarkRun:
    return PhantomBenchmarkRun.model_validate_json(path.read_text(encoding="utf-8"))


def write_into(base: PhantomBenchmarkRun, run: PhantomBenchmarkRun, out_dir: Path) -> int:
    """Merge ``run`` into ``base``. What cannot be merged took long to get: it is kept under a name the page does not read."""
    refused, merged = "", None
    try:
        merged = merge_into(base, run)
        if silent := without_reply(base, run):
            refused = f"no reply from {', '.join(silent)}, their saved rows stay"
    except ValueError as exc:
        refused = str(exc)
    if refused:
        path = write(run, out_dir, prefix=f"unmerged-{RESULT_PREFIX}")
        print(f"--into refused, {refused}; the answers are in {path}", file=sys.stderr)
    if merged:
        path = write(merged, out_dir)
        print(render(merged))
        print(path)
    return 1 if refused else 0


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n", 1)[0])
    parser.add_argument("--models", help="comma-separated model names")
    parser.add_argument("--provider", default="ollama", choices=["ollama", "openai-compatible"])
    parser.add_argument("--base-url", default="http://127.0.0.1:11434/v1")
    parser.add_argument("--cases", default=",".join(p.case_id for p in PHANTOMS), help="phantom ids")
    parser.add_argument("--slices", type=int, default=8)
    parser.add_argument("--images", type=int, default=4, help="images per batch")
    parser.add_argument("--edge", type=int, default=512)
    parser.add_argument("--seed", type=int, default=0)
    parser.add_argument("--timeout", type=float, default=900.0)
    parser.add_argument("--reasoning-effort", default=None)
    parser.add_argument("--setup", default="", help="server setting the models needed, in words; never an address")
    parser.add_argument("--label", default="", help="where it ran, in words; never an address")
    parser.add_argument("--out", type=Path, default=RESULTS_DIR)
    parser.add_argument("--rescore", type=Path, help="score a saved run again with today's rules")
    parser.add_argument(
        "--into", type=Path, help="saved run whose other models are kept: the page shows the newest file only",
    )
    args = parser.parse_args()
    if args.into and args.models and not args.label:
        parser.error("--into needs --label: it tells whether both runs are from the same machine")
    base = _load(args.into) if args.into else None  # a wrong path fails before the long run

    if args.rescore:
        run = rescore(_load(args.rescore))
        if base:
            return write_into(base, run, args.out)
        print(write(run, args.out))
        return 0
    if not args.models:
        parser.error("--models is required")
    unknown = [c for c in args.cases.split(",") if c not in PHANTOMS_BY_ID]
    if unknown:
        parser.error(f"unknown phantom(s): {', '.join(unknown)}")
    if not 1 <= args.images <= args.slices:
        parser.error("--images must be between 1 and --slices")
    phantoms = [PHANTOMS_BY_ID[c] for c in args.cases.split(",")]
    results = []
    for model in [m.strip() for m in args.models.split(",") if m.strip()]:
        print(f"{model} …", file=sys.stderr, flush=True)
        results.append(run_model(
            model, phantoms, provider=args.provider, base_url=args.base_url, slices=args.slices, images=args.images,
            edge=args.edge, seed=args.seed, timeout_s=args.timeout, reasoning_effort=args.reasoning_effort,
        ))
    results = [m.model_copy(update={"setup": scrub(args.setup)[:120]}) for m in results]
    run = PhantomBenchmarkRun(
        created_at=datetime.now(UTC).strftime("%Y-%m-%dT%H:%M:%SZ"), provider=args.provider, label=args.label[:80],
        prompt_version=VLM_PROMPT_VERSION, slices=args.slices, images_per_batch=args.images, edge=args.edge,
        seed=args.seed, reasoning_effort=args.reasoning_effort,
        timeout_s=args.timeout, cases=[case_info(p) for p in phantoms], models=results,
    )
    if base:
        return write_into(base, run, args.out)
    path = write(run, args.out)
    print(render(run))
    print(path)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
