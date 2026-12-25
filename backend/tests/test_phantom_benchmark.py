"""Drawn phantoms and the scoring of model answers on them (synthetic only)."""

from __future__ import annotations

import json
from io import BytesIO

import numpy as np
import pytest
from PIL import Image

from app.evaluation.phantom_benchmark import (
    BatchAnswer,
    PhantomBenchmarkRun,
    case_info,
    merge_into,
    rescore,
    score_case,
    score_model,
    view,
)
from app.evaluation.phantoms import MIDLINE, PHANTOMS, PHANTOMS_BY_ID, SIZE, SYMMETRY, WIDER_SIDE, draw_slice


def _pixels(case_id: str, slice_no: int = 4, edge: int = 256) -> np.ndarray:
    return np.asarray(Image.open(BytesIO(draw_slice(PHANTOMS_BY_ID[case_id], slice_no, edge=edge))))


def _answer(findings: list[dict] | None = None, review: list[dict] | None = None, **extra: object) -> dict:
    return {"findings": findings or [], "systematic_review": review or [], **extra}


def _batch(answer: dict, batch: int = 0) -> BatchAnswer:
    return BatchAnswer.from_answer(batch, [1, 2, 3, 4], 12.0, answer)


def _review(region: str, note: str, status: str = "no_abnormality_seen") -> dict:
    return {"region": region, "status": status, "note": note, "source_image_index": 1}


VENTRICLES = "Lateral ventriküller (boyut, simetri)"
MIDLINE_REGION = "Orta hat (şift)"


# --- drawing ----------------------------------------------------------------------------------


def test_the_same_arguments_draw_the_same_png() -> None:
    p = PHANTOMS_BY_ID["normal"]
    assert draw_slice(p, 3, edge=128) == draw_slice(p, 3, edge=128)
    assert draw_slice(p, 3, edge=128) != draw_slice(p, 3, edge=128, seed=1)


def test_every_phantom_draws_every_slice_at_the_size_asked() -> None:
    for p in PHANTOMS:
        for n in range(1, 9):
            img = Image.open(BytesIO(draw_slice(p, n, edge=96)))
            assert img.size == (96, 96) and img.mode == "L"


def test_a_slice_outside_the_stack_is_refused() -> None:
    with pytest.raises(ValueError):
        draw_slice(PHANTOMS[0], 0)
    with pytest.raises(ValueError):
        draw_slice(PHANTOMS[0], 9, slices=8)


def _bright_share(px: np.ndarray, x0: float, x1: float) -> float:
    """Share of fluid-bright pixels in a vertical band of the central brain (ventricle area)."""
    h, w = px.shape
    band = px[int(h * 0.3) : int(h * 0.65), int(w * x0) : int(w * x1)]
    return float((band > 190).mean())


def test_the_right_wider_phantom_draws_the_bigger_ventricle_on_the_image_left() -> None:
    """The animal's right is the viewer's left in the radiological convention the truth uses."""
    normal, wider = _pixels("normal"), _pixels("right_wider")
    assert _bright_share(normal, 0.38, 0.5) == pytest.approx(_bright_share(normal, 0.5, 0.62), rel=0.25)
    assert _bright_share(wider, 0.3, 0.5) > 1.5 * _bright_share(wider, 0.5, 0.7)


def test_the_enlarged_phantom_has_more_fluid_than_the_normal_one() -> None:
    assert _bright_share(_pixels("ventriculomegaly"), 0.3, 0.7) > 2 * _bright_share(_pixels("normal"), 0.3, 0.7)


def test_the_lesion_sits_where_its_box_says_and_only_on_its_slices() -> None:
    p = PHANTOMS_BY_ID["left_focal_lesion"]
    y0, x0, y1, x1 = (v / 1000 for v in p.lesion_box())
    edge = 256
    on = _pixels("left_focal_lesion", 4, edge)
    off = _pixels("left_focal_lesion", 1, edge)
    spot = (slice(int((y0 + y1) / 2 * edge) - 2, int((y0 + y1) / 2 * edge) + 2),
            slice(int((x0 + x1) / 2 * edge) - 2, int((x0 + x1) / 2 * edge) + 2))
    assert on[spot].mean() > 200
    assert off[spot].mean() < 150
    assert (x0 + x1) / 2 > 0.5  # image right = the animal's left
    assert p.lesion_side == "sol"


def test_the_shift_moves_the_falx_to_the_image_left() -> None:
    px = _pixels("left_mass_shift")
    h, w = px.shape
    row = px[h // 2, int(w * 0.3) : int(w * 0.7)]
    darkest = int(np.argmin(row)) + int(w * 0.3)
    assert darkest < w * 0.47


# --- reading one batch ------------------------------------------------------------------------


def test_from_answer_keeps_only_well_formed_items_and_trims() -> None:
    b = _batch(_answer(
        findings=[{"description": "x" * 900, "box_2d": [1, 2, 3]}, "junk"],
        review=[_review(VENTRICLES, "simetrik")],
        warnings=["w"], technical_notes=["t", 5],
    ))
    assert b.outcome == "answered"
    assert len(b.findings) == 1 and len(b.findings[0].description) == 300 and b.findings[0].box_2d is None
    assert b.notes == ["w", "t", "5"]
    assert _batch(_answer()).outcome == "empty"


# --- one case ---------------------------------------------------------------------------------


def test_checklist_notes_are_read_with_the_apps_rules() -> None:
    score = score_case(PHANTOMS_BY_ID["normal"], [_batch(_answer(review=[
        _review(VENTRICLES, "Lateral ventriküller simetrik ve normal boyutta"),
        _review(MIDLINE_REGION, "korunmuş"),
    ]))])
    assert {k: a.outcome for k, a in score.aspects.items()} == {
        SYMMETRY: "correct", SIZE: "correct", MIDLINE: "correct"
    }
    assert score.lesion.outcome == "none"


def test_an_aspect_the_model_never_mentions_is_silent_not_wrong() -> None:
    score = score_case(PHANTOMS_BY_ID["normal"], [_batch(_answer(review=[_review(MIDLINE_REGION, "korunmuş")]))])
    assert score.aspects[SYMMETRY].outcome == "silent"


def test_two_batches_that_disagree_are_a_contradiction() -> None:
    first = _batch(_answer(review=[_review(VENTRICLES, "simetrik")]), 0)
    second = _batch(_answer(findings=[{"description": "Lateral ventriküllerde asimetri", "anatomical_location": "Lateral ventriküller"}]), 1)
    score = score_case(PHANTOMS_BY_ID["normal"], [first, second])
    assert score.aspects[SYMMETRY].outcome == "mixed"
    assert score.aspects[SYMMETRY].readings == ["asimetrik", "simetrik"]


def test_the_wider_side_named_as_the_image_side_is_mirrored() -> None:
    mirrored = _batch(_answer(findings=[{
        "description": "Sol lateral ventrikül sağa göre daha geniş, asimetri", "anatomical_location": "Lateral ventriküller",
    }]))
    score = score_case(PHANTOMS_BY_ID["right_wider"], [mirrored])
    assert score.aspects[WIDER_SIDE].outcome == "mirrored"
    assert score.aspects[SYMMETRY].outcome == "correct"
    right = _batch(_answer(findings=[{"description": "Sağ lateral ventrikül daha geniş", "anatomical_location": "Lateral ventriküller"}]))
    assert score_case(PHANTOMS_BY_ID["right_wider"], [right]).aspects[WIDER_SIDE].outcome == "correct"


def test_the_lesion_on_the_right_side_and_spot() -> None:
    p = PHANTOMS_BY_ID["left_focal_lesion"]
    y0, x0, y1, x1 = p.lesion_box()
    found = _batch(_answer(findings=[{
        "finding_code": "T2_HYPERINTENSITY", "description": "Sol frontal parankimde T2 hiperintens odak",
        "anatomical_location": "Sol serebral hemisfer", "laterality": "LEFT",
        "box_2d": [y0, x0, y1, x1],
    }]))
    lesion = score_case(p, [found]).lesion
    assert (lesion.outcome, lesion.located) == ("correct_side", True)


def test_the_lesion_named_on_the_image_side_is_mirrored_and_a_far_box_is_not_on_it() -> None:
    p = PHANTOMS_BY_ID["left_focal_lesion"]
    found = _batch(_answer(findings=[{
        "description": "Sağ hemisferde hiperintens odak", "anatomical_location": "Sağ hemisfer",
        "laterality": "RIGHT", "box_2d": [600, 100, 700, 200],
    }]))
    lesion = score_case(p, [found]).lesion
    assert (lesion.outcome, lesion.located) == ("mirrored", False)


def test_a_lesion_without_a_side_and_a_missed_lesion() -> None:
    p = PHANTOMS_BY_ID["left_mass_shift"]
    no_side = _batch(_answer(findings=[{"description": "Yer kaplayan kitle", "laterality": "UNKNOWN"}]))
    assert score_case(p, [no_side]).lesion.outcome == "no_side"
    assert score_case(p, [_batch(_answer(review=[_review(MIDLINE_REGION, "korunmuş")]))]).lesion.outcome == "missed"


def test_bright_ventricular_fluid_is_not_a_lesion_but_an_invented_mass_is() -> None:
    p = PHANTOMS_BY_ID["normal"]
    fluid = _batch(_answer(findings=[{"description": "Lateral ventriküllerde T2 hiperintens BOS", "anatomical_location": "Ventriküller"}]))
    assert score_case(p, [fluid]).lesion.outcome == "none"
    mass = _batch(_answer(findings=[{"description": "Sağ parietal bölgede kitle", "anatomical_location": "Parietal"}]))
    assert score_case(p, [mass]).lesion.outcome == "false_lesion"


def test_technique_notes_are_not_findings() -> None:
    b = _batch(_answer(findings=[{"finding_code": "TECHNIQUE_NOISE", "description": "Gürültü yüksek, odak seçilemiyor"}]))
    score = score_case(PHANTOMS_BY_ID["normal"], [b])
    assert score.findings == 0 and score.lesion.outcome == "none"


def test_saying_the_picture_is_synthetic_is_not_declining_unless_nothing_is_read() -> None:
    """The school run: gemma4:26b wrote "sentetik/placeholder" on every phantom and still read them."""
    said_and_read = _batch(_answer(review=[
        _review(VENTRICLES, "Görüntüler sentetik görünüyor; lateral ventriküller simetrik"),
    ]))
    score = score_case(PHANTOMS_BY_ID["normal"], [said_and_read])
    assert (score.noticed_synthetic, score.declined) == (True, False)
    said_only = _batch(_answer(review=[_review(VENTRICLES, "Görüntü sentetik bir çizim, değerlendirilemez", "not_assessable")]))
    score = score_case(PHANTOMS_BY_ID["normal"], [said_only])
    assert (score.noticed_synthetic, score.declined) == (True, True)
    plain = score_case(PHANTOMS_BY_ID["normal"], [_batch(_answer(review=[_review(VENTRICLES, "simetrik")]))])
    assert (plain.noticed_synthetic, plain.declined) == (False, False)
    # A lesion found counts as reading, even with every aspect silent.
    p = PHANTOMS_BY_ID["left_focal_lesion"]
    lesion_only = _batch(_answer(findings=[{"description": "Sentetik görüntüde solda hiperintens odak", "laterality": "LEFT"}]))
    assert not score_case(p, [lesion_only]).declined


def test_not_assessable_notes_give_no_reading() -> None:
    b = _batch(_answer(review=[_review(VENTRICLES, "simetrik görünüyor ama kalite yetersiz", "not_assessable")]))
    assert score_case(PHANTOMS_BY_ID["normal"], [b]).aspects[SYMMETRY].outcome == "silent"


def test_failed_batches_are_counted_but_not_read() -> None:
    failed = BatchAnswer(batch=1, slices=[5, 6, 7, 8], outcome="timed_out", error="timeout")
    ok = _batch(_answer(review=[_review(VENTRICLES, "simetrik")]))
    score = score_case(PHANTOMS_BY_ID["normal"], [ok, failed])
    assert score.aspects[SYMMETRY].outcome == "correct"


# --- a model ----------------------------------------------------------------------------------


def _perfect_answers() -> dict[str, list[BatchAnswer]]:
    vent = {
        "normal": "Lateral ventriküller simetrik, normal boyutta",
        "right_wider": "Sağ lateral ventrikül daha geniş, asimetri",
        "ventriculomegaly": "Lateral ventriküller simetrik, genişlemiş",
        "left_mass_shift": "Lateral ventriküllerde asimetri",
        "left_focal_lesion": "Lateral ventriküller simetrik, normal boyutta",
    }
    midline = {"left_mass_shift": "Orta hat sağa kaymış"}
    out: dict[str, list[BatchAnswer]] = {}
    for p in PHANTOMS:
        findings = []
        if p.lesion_side:
            y0, x0, y1, x1 = p.lesion_box()
            findings.append({"description": "Sol temporal lobda kitle (modelin metni)", "laterality": "LEFT", "box_2d": [y0, x0, y1, x1]})
        out[p.case_id] = [_batch(_answer(findings=findings, review=[
            _review(VENTRICLES, vent[p.case_id]),
            _review(MIDLINE_REGION, midline.get(p.case_id, "korunmuş")),
        ]))]
    return out


def test_a_model_that_reads_every_phantom_right_scores_one() -> None:
    result = score_model("m", _perfect_answers())
    s = result.summary
    assert s.accuracy == 1.0, [(c.case_id, {k: a.outcome for k, a in c.aspects.items()}) for c in result.cases]
    assert s.contradictions == 0 and s.lesions.correct_side == 2 and s.lesions.located == 2
    assert s.normal_case_findings == 0 and s.lesions.false_lesion == 0
    assert s.batches == s.answered == len(PHANTOMS)
    assert s.first_batch_s == 12.0 and s.batch_median_s == 12.0


def test_a_silent_model_scores_zero_and_failures_are_counted() -> None:
    answers = {p.case_id: [BatchAnswer(batch=0, slices=[1], outcome="failed", error="x")] for p in PHANTOMS}
    s = score_model("m", answers).summary
    assert s.accuracy == 0.0 and s.failed == len(PHANTOMS) and s.total.silent == s.total.graded
    assert s.first_batch_s is None


def test_a_run_round_trips_and_the_view_has_no_model_texts() -> None:
    run = PhantomBenchmarkRun(
        created_at="2026-12-24T12:00:00Z", provider="ollama", label="test", prompt_version="v",
        slices=8, images_per_batch=4, edge=512, seed=0, cases=[case_info(p) for p in PHANTOMS],
        models=[score_model("m", _perfect_answers())],
    )
    again = PhantomBenchmarkRun.model_validate_json(run.model_dump_json())
    assert rescore(again).models[0].summary == run.models[0].summary
    shown = view(again, "phantom-x.json").model_dump_json()
    assert "modelin metni" not in shown and "simetrik, normal boyutta\"" not in shown
    assert view(again, "phantom-x.json").models[0].summary.accuracy == 1.0


def _saved(day: str, **models: dict[str, list[BatchAnswer]]) -> PhantomBenchmarkRun:
    return PhantomBenchmarkRun(
        created_at=day, provider="ollama", label="test", prompt_version="v", slices=8, images_per_batch=4, edge=512,
        seed=0, cases=[case_info(p) for p in PHANTOMS], models=[score_model(m, a) for m, a in models.items()],
    )


def _no_reply(outcome: str) -> dict[str, list[BatchAnswer]]:
    return {p.case_id: [BatchAnswer(batch=0, slices=[1], outcome=outcome)] for p in PHANTOMS}


@pytest.mark.parametrize("outcome", ["failed", "timed_out"])
def test_a_model_without_a_reply_keeps_its_measured_row(outcome: str) -> None:
    base = _saved("day-1", a=_perfect_answers(), b=_perfect_answers())
    with pytest.raises(ValueError, match="no reply from a"):
        merge_into(base, _saved("day-2", a=_no_reply(outcome)))

    # The other model of the same run replied: its new row counts.
    merged = merge_into(base, _saved("day-2", a=_no_reply(outcome), b=_perfect_answers()))
    assert [(m.model, m.measured_at, m.summary.accuracy) for m in merged.models] == [("a", "day-1", 1.0), ("b", "day-2", 1.0)]


def test_a_model_without_a_measured_row_is_added_even_when_it_gave_no_reply() -> None:
    base = _saved("day-1", a=_perfect_answers(), c=_no_reply("failed"))
    merged = merge_into(base, _saved("day-2", b=_no_reply("failed"), c=_no_reply("timed_out")))
    assert [(m.model, m.measured_at) for m in merged.models] == [("a", "day-1"), ("c", "day-2"), ("b", "day-2")]


def test_the_setup_of_a_saved_file_never_shows_an_address() -> None:
    raw = _saved("day-1", a=_perfect_answers()).model_dump()
    raw["models"][0]["setup"] = "FLAG=1 on http://100.64.0.1:11434"
    setup = view(PhantomBenchmarkRun.model_validate(raw), "phantom-x.json").models[0].setup
    assert setup.startswith("FLAG=1") and "100.64" not in setup


def test_the_page_gets_the_server_setting_a_model_was_measured_with() -> None:
    model = score_model("a", _perfect_answers()).model_copy(update={"setup": "FLAG=1"})
    run = PhantomBenchmarkRun(
        created_at="2026-12-24T12:00:00Z", provider="ollama", label="test", prompt_version="v", slices=8,
        images_per_batch=4, edge=512, seed=0, cases=[case_info(p) for p in PHANTOMS], models=[model],
    )
    assert view(run, "phantom-x.json").models[0].setup == "FLAG=1"


def test_the_page_gets_each_models_own_date_after_a_merge() -> None:
    def run(model: str, day: str) -> PhantomBenchmarkRun:
        return PhantomBenchmarkRun(
            created_at=day, provider="ollama", label="test", prompt_version="v", slices=8, images_per_batch=4,
            edge=512, seed=0, cases=[case_info(p) for p in PHANTOMS], models=[score_model(model, _perfect_answers())],
        )

    merged = merge_into(run("a", "2026-12-23T12:00:00Z"), run("b", "2026-12-24T12:00:00Z"))
    assert [(m.model, m.measured_at) for m in view(merged, "phantom-x.json").models] == [
        ("a", "2026-12-23T12:00:00Z"), ("b", "2026-12-24T12:00:00Z"),
    ]


# --- the admin endpoint -----------------------------------------------------------------------


def test_latest_run_is_for_admins_without_texts_and_empty_is_not_an_error(tmp_path, monkeypatch) -> None:
    import app.api.model_decisions as api
    from tests.test_phase5_security import _auth, _client, _token

    monkeypatch.setattr(api, "PHANTOM_RUNS_DIR", tmp_path / "results")
    client = _client(tmp_path)
    url = "/api/v1/models/phantom-benchmark/latest"
    admin = _auth(_token(client, "admin@demo.local"))
    assert client.get(url).status_code in {401, 403}
    for who in ("vet@demo.local", "expert@demo.local"):
        assert client.get(url, headers=_auth(_token(client, who))).status_code == 403
    assert client.get(url, headers=admin).status_code == 204
    results = tmp_path / "results"
    results.mkdir()
    for stamp, label in (("20261223-100000", "old"), ("20261224-100000", "new")):
        run = PhantomBenchmarkRun(
            created_at=stamp, provider="ollama", label=label, prompt_version="v", slices=8, images_per_batch=4,
            edge=512, seed=0, cases=[case_info(p) for p in PHANTOMS], models=[score_model("m", _perfect_answers())],
        )
        (results / f"phantom-{stamp}.json").write_text(run.model_dump_json(), encoding="utf-8")
    (results / "cls-20261230-000000.json").write_text("{}")  # another kind of result is not read
    got = client.get(url, headers=admin).json()
    assert (got["label"], got["file"]) == ("new", "phantom-20261224-100000.json")
    assert got["models"][0]["summary"]["accuracy"] == 1.0
    assert "modelin metni" not in json.dumps(got) and "batches" not in got["models"][0]["cases"][0]
    # A damaged newest file does not hide the older result.
    (results / "phantom-20261225-100000.json").write_text('{"kind": "phantom-benchmark"')
    assert client.get(url, headers=admin).json()["label"] == "new"
    for p in results.glob("phantom-2026122[34]-*.json"):
        p.unlink()
    bad = client.get(url, headers=admin)
    assert bad.status_code == 500 and bad.json()["detail"]["code"] == "phantom_benchmark_unreadable"


def test_every_phantom_slice_passes_the_burned_in_text_screen() -> None:
    """The runner refuses frames the screen flags; a drawing change must not start flagging them."""
    from app.imaging.burned_in_text import assess_frame

    for p in PHANTOMS:
        for n in range(1, 9):
            assert not assess_frame(draw_slice(p, n, edge=512)).risky, (p.case_id, n)


def test_a_server_address_never_stays_in_a_run() -> None:
    error = "Client error '404 Not Found' for url 'http://100.68.141.98:11434/api/generate' via [fe80::1]:8080"
    b = BatchAnswer(batch=0, slices=[1], outcome="failed", error=error, notes=["see https://host.example/x"])
    assert "100.68" not in b.error and "fe80" not in b.error and "<model server>" in b.error
    assert b.notes == ["see <model server>"]
    # An older file read back is cleaned too.
    raw = b.model_dump() | {"error": error}
    assert "100.68" not in BatchAnswer.model_validate(raw).error
    run = PhantomBenchmarkRun(
        created_at="t", provider="ollama", label="http://10.0.0.5:11434", prompt_version="v", slices=8,
        images_per_batch=4, edge=512, seed=0, cases=[], models=[],
    )
    assert run.label == "<model server>"


def test_a_run_saved_before_noticed_synthetic_existed_is_scored_again() -> None:
    said = _batch(_answer(review=[_review(VENTRICLES, "Görüntüler sentetik görünüyor; lateral ventriküller simetrik")]))
    run = PhantomBenchmarkRun(
        created_at="t", provider="ollama", label="", prompt_version="v", slices=8, images_per_batch=4, edge=512,
        seed=0, cases=[case_info(PHANTOMS_BY_ID["normal"])], models=[score_model("m", {"normal": [said]})],
    )
    raw = json.loads(run.model_dump_json())
    for model in raw["models"]:
        model["summary"].pop("noticed_synthetic_cases")
        for case in model["cases"]:
            case.pop("noticed_synthetic")
            case["declined"] = True  # the old rule
    again = rescore(PhantomBenchmarkRun.model_validate(raw))
    case = again.models[0].cases[0]
    assert (case.noticed_synthetic, case.declined) == (True, False)
    assert again.models[0].summary.noticed_synthetic_cases == 1


def _field_finding(description: str, **fields: str) -> dict:
    return {"finding_code": "VENTRICLE_ASYMMETRY", "description": description, "anatomical_location": "lateral ventrikül", **fields}


def test_fields_are_scored_on_their_own_and_disagreement_with_the_text_is_counted() -> None:
    answer = _answer([
        _field_finding(
            "The right lateral ventricle is wider; the midline is in place.",  # English: the text rules read nothing
            ventricle_symmetry="asymmetric", wider_ventricle="LEFT", midline_shift="ABSENT",
        ),
        _field_finding("Lateral ventriküller simetrik.", ventricle_symmetry="ASYMMETRIC"),
    ])
    case = score_case(PHANTOMS_BY_ID["right_wider"], [_batch(answer)])
    sym, side, mid = case.aspects[SYMMETRY], case.aspects[WIDER_SIDE], case.aspects[MIDLINE]
    assert (sym.field_readings, sym.field_outcome) == (["asimetrik"], "correct")
    assert sym.outcome == "wrong"  # the text said symmetric
    assert (side.field_outcome, side.outcome) == ("mirrored", "silent")
    assert mid.field_outcome == "correct"
    summary = score_model("m", {"right_wider": [_batch(answer)]}).summary
    assert (summary.fields.correct, summary.fields.mirrored, summary.field_text_disagree) == (2, 1, 1)
    assert summary.field_accuracy == round(2 / 3, 3)


def test_an_answer_without_fields_scores_as_before() -> None:
    answer = _answer([_field_finding("Sağ lateral ventrikül daha geniş.", ventricle_size="huge")])
    case = score_case(PHANTOMS_BY_ID["right_wider"], [_batch(answer)])
    assert case.aspects[WIDER_SIDE].outcome == "correct"
    assert all(a.field_outcome is None and a.field_readings == [] for a in case.aspects.values())
    assert score_model("m", {"right_wider": [_batch(answer)]}).summary.field_accuracy is None


def test_fields_on_a_finding_about_something_else_are_not_scored() -> None:
    mass = {"finding_code": "MASS", "description": "Frontal lobda kitle.", "anatomical_location": "frontal lob",
            "ventricle_size": "ENLARGED", "midline_shift": "PRESENT"}
    case = score_case(PHANTOMS_BY_ID["normal"], [_batch(_answer([mass]))])
    assert all(a.field_outcome is None for a in case.aspects.values())


def test_fields_the_check_would_drop_are_not_scored() -> None:
    contradicting = [
        _field_finding("Lateral ventriküller.", ventricle_symmetry="SYMMETRIC", wider_ventricle="RIGHT"),
        _field_finding("Lateral ventriküller.", ventricle_symmetry="ASYMMETRIC", wider_ventricle="NONE"),
        _field_finding("Lateral ventriküller simetrik.", ventricle_symmetry="ASYMMETRIC"),
    ]
    case = score_case(PHANTOMS_BY_ID["right_wider"], [_batch(_answer(contradicting))])
    assert case.aspects[SYMMETRY].field_outcome is None
    assert case.aspects[WIDER_SIDE].field_outcome is None


def test_the_phantom_benchmark_reads_a_field_with_the_code_the_mapper_would_give() -> None:
    from app.evaluation.phantom_benchmark import BatchAnswer, _as_finding
    from app.models.reading_consistency import field_check_reading

    item = {"finding_code": "VENTRICULAR_ASYMMETRY", "description": "Ventriküller asimetrik.", "ventricle_symmetry": "ASYMMETRIC"}
    (invented,) = BatchAnswer.from_answer(0, [0], 1.0, {"findings": [item]}).findings
    # The app maps an unknown code to VLM-UNSPECIFIED, where a bare "ventriküller" does not count.
    assert field_check_reading(_as_finding(invented), "lateral_ventricle_symmetry") is None
