"""Findings of different models that say the same in other words (Models tab, regression set)."""

from __future__ import annotations

from itertools import permutations

import pytest

from app.llm.finding_match import same_finding, same_spot, spot_of
from app.orchestration.model_runs import conflicts_between_runs, matches_between_runs
from app.schemas.enums import ModelExecutionStatus
from app.schemas.findings import Finding
from app.schemas.model_runs import ModelRun, ModelRunOutcome
from tests.test_model_runs import A, B, _analyze, _runs, _wrap


def _f(code: str, place: str, text: str = "Bulgu izleniyor.", model: str = "m", **kw) -> Finding:
    return Finding(**{
        "finding_id": f"{model}-{code}-{place}", "finding_code": code, "description": text,
        "anatomical_location": place, "finding_status": "suspected", "source_model": model,
        "requires_review": True, "synthetic": True, **kw,
    })


@pytest.mark.parametrize(("a", "b", "same"), [
    (("IVDD", "C5-C6"), ("DISC_HERNIATION", "C5-6 disk aralığı"), True),
    (("IVDD", "Servikal omurga, C5–C6"), ("IVDD", "C5-C6 level"), True),
    (("IVDD", "C5-C6"), ("IVDD", "C6-C7"), False),  # neighbouring discs share a vertebra
    (("IVDD", "C5-C6"), ("IVDD", "Servikal omurga"), False),  # the second says no level: unsure
    (("IVDD", "Servikal omurga", "C5-C6 diskinde taşma."), ("IVDD", "C5-C6"), True),
    (("IVDD", "C5-C6"), ("FRACTURE", "C5-C6"), False),
    (("MENINGIOMA", "Sol frontal lob"), ("INTRACRANIAL_MASS", "frontal lob, solda"), True),
    (("MENINGIOMA", "Sol frontal lob"), ("INTRACRANIAL_MASS", "Sağ frontal lob"), False),
    (("MENINGIOMA", "Frontal lob"), ("INTRACRANIAL_MASS", "Serebellum"), False),
    (("MENINGIOMA", "Sol"), ("INTRACRANIAL_MASS", "Sol"), False),  # a side alone is no place
    (("MENINGIOMA", "Frontal lob"), ("INTRACRANIAL_MASS", "Frontal lob", "Kitle izlenmedi."), False),
    (("MENINGIOMA", "Frontal lob"), ("INTRACRANIAL_MASS", "Frontal lob", "No mass."), False),
    (("VENTRICULOMEGALY", "Lateral ventrikül"), ("VENTRICLE-STRUCTURE", "Lateral ventrikül"), False),  # opposite
    (("IMAGE-QUALITY", "Beyin"), ("TECHNIQUE", "Beyin"), False),
])
def test_same_finding(a, b, same) -> None:
    x, y = _f(*a), _f(*b)
    assert same_finding(x, y) is same and same_finding(y, x) is same


@pytest.mark.parametrize("text", [
    "Protrüzyon yoktur.", "Protrüzyon görünmemektedir.", "Protrüzyon dışlanmıştır.", "Protrüzyon ekarte edildi.",
    "Protrüzyon tespit edilmedi.", "Protrüzyon bulunamadı.", "Protrüzyon tanımlanmadı.", "Protrüzyon düşünülmemektedir.",
    "Protrüzyon mevcut değildir.", "Protrüzyon izlenmiyor.", "Protrüzyon saptanmamıştır.", "PROTRÜZYON İZLENMEDİ.",
    "Protrüzyon görülmez.", "Protrüzyon olmadığı görüldü.", "Disk normal.", "Disk yüksekliği korunmuş.",
    "Protrüzyon saptanmamaktadır.", "Protrüzyon bulunmamaktadır.", "Protrüzyon tanımlanmamaktadır.",
    "Protrüzyon bulunmayıp disk izlendi.", "Protrüzyon saptanmazken disk izlendi.", "Protrüzyon izlenmemekle birlikte.",
    "Protrüzyon açısından negatiftir.", "Protrüzyon hariç tutuldu.", "Protrüzyon gerilemiş.",
    "Fails to show protrusion.", "Lacking protrusion.", "Protrusion ruled-out.", "Protrusion has resolved.",
    "Protrusion excluded.", "Protrusion ruled out.", "Negative for protrusion.", "Protrusion cannot be seen.",
    "Protrusion isn't seen.", "NO PROTRUSION.", "Without protrusion.", "The disc is unremarkable.", "INTACT DISC.",
])
def test_a_text_that_denies_is_never_similar(text) -> None:
    there = _f("IVDD", "C5-C6", "Protrüzyon izleniyor.")
    assert not same_finding(there, _f("DISC_HERNIATION", "C5-6 disk", text))


@pytest.mark.parametrize("text", [
    "Protrüzyon izlenmektedir.", "Protrüzyon görülmüştür.", "Disk materyali taşmış.", "Belirgin daralma.",
    "Kord basısı yapmaktadır.", "Disk taşmaktadır.", "Kanalı daraltmakla birlikte ödem var.", "Sinyal artmış.",
    "Kord basısına neden olan kanamadır.", "Anormal sinyal.", "Disc protrusion is noted.", "Abnormal signal.",
])
def test_a_text_that_states_is_not_taken_for_a_denial(text) -> None:
    assert same_finding(_f("IVDD", "C5-C6", "Protrüzyon izleniyor."), _f("DISC_HERNIATION", "C5-6 disk", text))


def test_every_level_has_to_agree() -> None:
    both = _f("IVDD", "Omurga", "C5-C6 ve C6-C7 disklerinde protrüzyon.")
    assert not same_finding(both, _f("IVDD", "C6-C7"))
    assert same_finding(both, _f("DISC_HERNIATION", "C5-C6, C6-C7"))


def test_the_side_field_counts_when_the_text_names_none() -> None:
    left, right = (_f("MENINGIOMA", "Frontal lob", laterality=s) for s in ("LEFT", "RIGHT"))
    midline = _f("MENINGIOMA", "Frontal lob", laterality="MIDLINE")
    assert not same_finding(left, right) and not same_finding(left, midline)
    assert same_finding(left, _f("INTRACRANIAL_MASS", "Frontal lob"))


def test_neighbouring_discs_are_two_spots_for_the_regression_set_too() -> None:
    assert not same_spot(spot_of(_f("IVDD", "C5-C6")), spot_of(_f("IVDD", "C6-C7")))
    assert same_spot(spot_of(_f("IVDD", "C5-C6")), spot_of(_f("IVDD", "C4-C7")))


def _run(model: str, *findings: Finding, outcome=ModelRunOutcome.FINDINGS, base) -> ModelRun:
    output = base.model_copy(update={"findings": list(findings), "source_model_id": model})
    return ModelRun(run_id=f"run-{model}", job_id="j", case_id="c", model_id=model, outcome=outcome, output=output)


@pytest.fixture
def base(client, container):
    case_id, _ = _analyze(client)
    return next(iter(container.repo.list_model_runs(case_id).values()))[0].output


def _ids(matches) -> list[set[str]]:
    return [{f"{m.model_id}:{m.finding_id}" for m in x.members} for x in matches]


def test_a_finding_without_a_side_does_not_join_left_and_right(base) -> None:
    sides = {"a": "Sol frontal lob", "b": "Sağ frontal lob", "c": "Frontal lob"}
    for order in permutations(sides):
        runs = [_run(m, _f("MENINGIOMA", sides[m], model=m), base=base) for m in order]
        for found in _ids(matches_between_runs(runs, [])):
            assert not {"a:a-MENINGIOMA-Sol frontal lob", "b:b-MENINGIOMA-Sağ frontal lob"} <= found


def test_opposite_sides_under_the_same_location_text_do_not_join_a_third(base) -> None:
    runs = [
        _run("a", _f("IVDD", "C5-C6", "Sol foraminal protrüzyon.", model="a"), base=base),
        _run("b", _f("IVDD", "C5-C6", "Sağ foraminal protrüzyon.", model="b"), base=base),
        _run("c", _f("DISC_HERNIATION", "C5-6 disk aralığı", "Protrüzyon.", model="c"), base=base),
    ]
    assert all(matches_between_runs(list(order), []) == [] for order in permutations(runs))


def test_an_id_used_twice_by_a_model_is_not_matched(base) -> None:
    twice = [_f("IVDD", place, model="a", finding_id="1") for place in ("C5-C6", "C6-C7")]
    other = [_f("DISC_HERNIATION", place, model="b") for place in ("C5-6 disk", "C6-7 disk")]
    assert matches_between_runs([_run("a", *twice, base=base), _run("b", *other, base=base)], []) == []


def test_matches_need_two_models_and_a_model_that_answered(base) -> None:
    one = [_f("IVDD", "C5-C6", model="a"), _f("DISC_HERNIATION", "C5-6 disk aralığı", model="a")]
    assert matches_between_runs([_run("a", *one, base=base)], []) == []
    other = _f("DISC_HERNIATION", "C5-6 disk aralığı", model="b")
    assert len(matches_between_runs([_run("a", one[0], base=base), _run("b", other, base=base)], [])) == 1
    failed = _run("b", other, outcome=ModelRunOutcome.FAILED, base=base)
    assert matches_between_runs([_run("a", one[0], base=base), failed], []) == []


def test_a_finding_in_a_conflict_is_left_to_the_conflict(base) -> None:
    runs = [
        _run("a", _f("IVDD", "C5-C6", model="a", laterality="LEFT"), base=base),
        _run("b", _f("IVDD", "C5-C6", model="b", laterality="RIGHT"), base=base),
        _run("c", _f("DISC_HERNIATION", "C5-6 disk", model="c"), base=base),
    ]
    conflicts = conflicts_between_runs(runs)
    assert len(conflicts) == 1 and matches_between_runs(runs, conflicts) == []


def test_the_api_serves_matches_next_to_the_untouched_originals(client, container) -> None:
    for model, code, place in ((A, "IVDD", "C5-C6"), (B, "DISC_HERNIATION", "C5-6 disk aralığı")):
        def change(out, code=code, place=place, model=model):
            out.findings = [_f(code, place, model=model)]
        _wrap(container, model, mutate=change)
    case_id, _ = _analyze(client)
    entry = client.get(f"/api/v1/cases/{case_id}/model-runs").json()[0]
    assert entry["conflicts"] == []
    assert [{m["model_id"] for m in x["members"]} for x in entry["matches"]] == [{A, B}]
    runs = _runs(client, case_id)
    assert runs[A]["execution_status"] == ModelExecutionStatus.SUCCESS.value
    assert runs[B]["output"]["findings"][0]["anatomical_location"] == "C5-6 disk aralığı"
