"""Does the automatic revision round help? First draft vs final draft of the same generation.

Each case runs once through ``LLMGateway`` with ``auto_revise=True``. The first draft is kept
before the revision round, so both drafts come from the same call and are scored the same way:
self-check issues (app/llm/self_check.py), the llm_eval score, and the time the round adds.
Pairing removes the run-to-run noise of small models that two separate runs would carry.
"""

from __future__ import annotations

import time
from dataclasses import asdict, dataclass, field
from statistics import mean

from app.evaluation.llm_eval import EvalSet, score_report, to_pipeline_inputs
from app.llm.gateway import LLMGateway
from app.llm.interfaces import LLMProvider, LLMRequest, LLMResponse
from app.llm.self_check import draft_issues, issue_score
from app.rag.retriever import RagRetriever


@dataclass
class PairResult:
    case_id: str
    attempt: int
    ok: bool = True
    error: str = ""
    first_issues: list[str] = field(default_factory=list)
    final_issues: list[str] = field(default_factory=list)
    first_weight: int = 0
    final_weight: int = 0
    round_ran: bool = False
    kept: str | None = None  # "revised" | "original" | None (no fixable issue)
    round_error: str = ""
    first_score: float | None = None
    final_score: float | None = None
    calls: int = 0
    first_call_s: float = 0.0
    total_s: float = 0.0


class _TimedProvider:
    """Wraps a provider and records how long each call takes."""

    def __init__(self, inner: LLMProvider) -> None:
        self._inner = inner
        self.provider_id, self.model_id = inner.provider_id, inner.model_id
        self.model_version = getattr(inner, "model_version", "")
        self.times: list[float] = []

    def generate(self, request: LLMRequest) -> LLMResponse:
        started = time.perf_counter()
        try:
            return self._inner.generate(request)
        finally:
            self.times.append(time.perf_counter() - started)


class _RecordingGateway(LLMGateway):
    """Keeps a copy of the first draft before the revision round."""

    first = None

    def _self_revise(self, case, findings, report, generation, **kwargs):  # noqa: ANN001, ANN003
        self.first = report.model_copy(deep=True)
        return super()._self_revise(case, findings, report, generation, **kwargs)


def run_pairs(
    eval_set: EvalSet,
    provider: LLMProvider,
    *,
    rag: RagRetriever | None = None,
    repeats: int = 1,
    on_result=None,  # noqa: ANN001
) -> list[PairResult]:
    timed = _TimedProvider(provider)
    gateway = _RecordingGateway(timed, rag=rag, auto_revise=True)
    out: list[PairResult] = []
    for attempt in range(1, max(1, repeats) + 1):
        for ec in eval_set.cases:
            case, findings = to_pipeline_inputs(ec)
            timed.times.clear()
            gateway.first = None
            started = time.perf_counter()
            try:
                final = gateway.generate_draft(case, findings)
            except Exception as exc:  # noqa: BLE001 — one failed case must not stop the run
                res = PairResult(case_id=ec.id, attempt=attempt, ok=False, error=str(exc)[:300])
            else:
                first = gateway.first or final
                fi, li = draft_issues(first, findings, case), draft_issues(final, findings, case)
                ar = final.generation.auto_revision
                res = PairResult(
                    case_id=ec.id,
                    attempt=attempt,
                    first_issues=[i.kind for i in fi],
                    final_issues=[i.kind for i in li],
                    first_weight=issue_score(fi),
                    final_weight=issue_score(li),
                    round_ran=ar is not None,
                    kept=ar.kept if ar else None,
                    round_error=ar.error if ar else "",
                    first_score=score_report(ec, first, 0.0).score,
                    final_score=score_report(ec, final, 0.0).score,
                    calls=len(timed.times),
                    first_call_s=round(timed.times[0], 1) if timed.times else 0.0,
                    total_s=round(time.perf_counter() - started, 1),
                )
            out.append(res)
            if on_result:
                on_result(res)
    return out


def summarize_pairs(results: list[PairResult]) -> dict:
    ok = [r for r in results if r.ok]
    ran = [r for r in ok if r.round_ran]
    first_scores = [r.first_score for r in ok if r.first_score is not None]
    final_scores = [r.final_score for r in ok if r.final_score is not None]
    return {
        "drafts": len(results),
        "failed": len(results) - len(ok),
        "with_fixable_issues": len(ran),
        "revised_kept": sum(r.kept == "revised" for r in ran),
        "round_errors": sum(bool(r.round_error) for r in ran),
        "issues_first": round(mean(r.first_weight for r in ok), 2) if ok else None,
        "issues_final": round(mean(r.final_weight for r in ok), 2) if ok else None,
        "score_first": round(mean(first_scores), 1) if first_scores else None,
        "score_final": round(mean(final_scores), 1) if final_scores else None,
        # Only drafts where the round ran pay for it.
        "seconds_first_call": round(mean(r.first_call_s for r in ran), 1) if ran else None,
        "seconds_with_round": round(mean(r.total_s for r in ran), 1) if ran else None,
    }


# (summary key, label, lower is better)
_COMPARED = (
    ("issues_final", "Ağırlıklı sorun, son taslak", True),
    ("score_final", "llm_eval skoru, son taslak", False),
    ("revised_kept", "Düzeltilmiş hâli kullanılan taslak", False),
    ("round_errors", "Düzeltme çağrısı hata veren", True),
    ("failed", "Üretim hatası", True),
    ("seconds_with_round", "Süre, tur çalıştığında (sn)", True),
)


def compare_lines(previous: dict | None, current: dict, *, previous_name: str = "") -> list[str]:
    """Markdown table: this run's summary next to an earlier run's (``to_json`` output)."""
    if not previous or "summary" not in previous:
        return []
    old = previous["summary"]
    lines = [
        "",
        f"## Önceki ölçümle karşılaştırma ({previous_name or 'önceki'}, model {previous.get('model', '?')})",
        "",
        "| | Önceki | Şimdi | |",
        "|---|---|---|---|",
    ]
    for key, label, lower_better in _COMPARED:
        a, b = old.get(key), current.get(key)
        if a is None or b is None:
            mark = ""
        elif a == b:
            mark = "aynı"
        else:
            mark = "daha iyi" if (b < a) == lower_better else "daha kötü"
        lines.append(f"| {label} | {'—' if a is None else a} | {'—' if b is None else b} | {mark} |")
    if old.get("drafts") != current.get("drafts"):
        lines += ["", f"Taslak sayısı farklı ({old.get('drafts')} → {current.get('drafts')}): karşılaştırma kaba okunmalı."]
    return lines


def render_pairs_markdown(
    results: list[PairResult],
    *,
    model: str,
    set_name: str,
    previous: dict | None = None,
    previous_name: str = "",
) -> str:
    s = summarize_pairs(results)

    def fmt(v: object) -> str:
        return "—" if v is None else str(v)

    lines = [
        "# Otomatik düzeltme turu — ilk taslak / son taslak",
        "",
        f"Model: **{model}** · Set: **{set_name}** · {s['drafts']} taslak ({s['failed']} hata)",
        "",
        "| | İlk taslak | Son taslak |",
        "|---|---|---|",
        f"| Ağırlıklı sorun (düşük iyi) | {fmt(s['issues_first'])} | {fmt(s['issues_final'])} |",
        f"| llm_eval skoru (0–100) | {fmt(s['score_first'])} | {fmt(s['score_final'])} |",
        "",
        f"- Düzeltilebilir sorunu olan taslak: {s['with_fixable_issues']}; düzeltilmiş hâli kullanılan: {s['revised_kept']}"
        f"; düzeltme çağrısı hata veren: {s['round_errors']}",
        f"- Süre (tur çalıştığında): ilk çağrı {fmt(s['seconds_first_call'])} sn → toplam {fmt(s['seconds_with_round'])} sn",
        "",
        "| Vaka | # | İlk sorunlar | Son sorunlar | Sonuç | Skor ilk → son | Süre (sn) |",
        "|---|---|---|---|---|---|---|",
    ]
    for r in results:
        if not r.ok:
            lines.append(f"| {r.case_id} | {r.attempt} | hata: {r.error[:60]} | | | | |")
            continue
        kept = {"revised": "düzeltilmiş", "original": "ilk kaldı"}.get(r.kept or "", "tur yok")
        lines.append(
            f"| {r.case_id} | {r.attempt} | {', '.join(r.first_issues) or '—'} | {', '.join(r.final_issues) or '—'} "
            f"| {kept} | {fmt(r.first_score)} → {fmt(r.final_score)} | {r.total_s} |"
        )
    lines += ["", "Skor ve sorunlar aynı üretimin iki hâlinden hesaplanır; tekrarlar arası oynama ayrıca görülür."]
    lines += compare_lines(previous, s, previous_name=previous_name)
    return "\n".join(lines) + "\n"


def to_json(results: list[PairResult], *, model: str, set_name: str) -> dict:
    return {"model": model, "set": set_name, "summary": summarize_pairs(results), "results": [asdict(r) for r in results]}
