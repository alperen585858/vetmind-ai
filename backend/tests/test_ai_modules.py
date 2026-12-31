"""The AI works on the open modules only, the cat's head on MR first (app/ai_modules.py)."""

from __future__ import annotations

from dataclasses import replace

import pytest
from fastapi.testclient import TestClient

from app.ai_modules import MODULES, parse_modules
from app.container import AppContainer
from app.demo_seed import seed_demo_cases
from app.dicom.fixtures import brain_mri_study_files
from app.dicom.parser import parse_dicom_bytes
from app.dicom.validator import validate_parsed_instances
from app.llm.lessons import LessonContext, LessonStore, RevisionLesson
from app.llm.style_examples import select_style_examples
from app.main import create_app
from app.rag.chroma_store import chroma_where
from app.rag.pgvector_store import sql_filter
from app.rag.relevance import RagFilter
from app.rag.retriever import LexicalRagRetriever
from app.routing.model_router import MANUAL_REVIEW_MODEL
from app.routing.module_scope import (
    OUTSIDE_AI_MODULE,
    TAG_REGION_MISMATCH,
    TAG_SPECIES_MISMATCH,
    outside_reasons,
)
from app.schemas.dicom import DicomSeriesMeta, DicomStudyMeta
from app.schemas.enums import AnatomicalRegion, CaseLifecycleStatus, JobStatus, MockScenario, Modality, Species
from app.services.repository import InMemoryCaseRepository
from tests.conftest import make_payload
from tests.test_style_examples import _case as style_case

OPEN = parse_modules("feline-brain-mr")
CAT = {"species": Species.FELINE, "breed": "Tekir"}
OUTSIDE = [
    {"species": Species.CANINE},
    {**CAT, "modality": Modality.CT, "scenario": None},
    {**CAT, "anatomical_region": AnatomicalRegion.CERVICAL, "scenario": None},
    {"species": Species.OTHER},
]


@pytest.fixture
def limited(settings_for_modules) -> AppContainer:
    return AppContainer(repo=InMemoryCaseRepository(), settings=settings_for_modules)


@pytest.fixture
def settings_for_modules(container: AppContainer):
    return replace(container.settings, ai_modules="feline-brain-mr")


def _study(description="CRANIAL MR", *, species=None, name=None, series="T2 TSE TRA", body=None) -> DicomStudyMeta:
    return DicomStudyMeta(
        study_instance_uid="1.2.3",
        study_description=description,
        patient_name_from_dicom=name,
        patient_species=species,
        series=[
            DicomSeriesMeta(
                series_instance_uid="1.2.3.1", modality=Modality.MR, series_description=series, body_part_examined=body
            )
        ],
    )


def test_the_default_is_the_cat_head_and_a_wrong_name_stops_start_up(monkeypatch) -> None:
    from app.settings import load_settings

    monkeypatch.delenv("VETMIND_AI_MODULES")
    assert parse_modules(load_settings().ai_modules) == {"feline-brain-mr"}
    assert parse_modules("all") is None
    for wrong in ("feline-brian-mr", "all,feline-brain-mr", ","):
        with pytest.raises(RuntimeError, match="VETMIND_AI_MODULES"):
            parse_modules(wrong)


def test_a_cat_head_mr_gets_a_draft(limited: AppContainer) -> None:
    case = limited.cases.create_case(make_payload(**CAT))
    result = limited.cases.analyze(case.case_id)
    assert result.report is not None
    assert limited.repo.get_case(case.case_id).status == CaseLifecycleStatus.AWAITING_REVIEW


@pytest.mark.parametrize("study", OUTSIDE)
@pytest.mark.parametrize("scenario", [None, MockScenario.CONFLICTING])
def test_every_other_study_goes_to_the_specialist_without_ai(limited: AppContainer, monkeypatch, study, scenario) -> None:
    def never(*_a, **_k):
        raise AssertionError("the AI ran")

    monkeypatch.setattr(limited.llm, "generate_draft", never)
    for name, model in limited.models.items():
        if name == MANUAL_REVIEW_MODEL:  # only answers "not supported"
            continue
        monkeypatch.setattr(model, "analyze", never)
    case = limited.cases.create_case(make_payload(**{**study, "scenario": scenario}))
    result = limited.cases.analyze(case.case_id)
    stored = limited.repo.get_case(case.case_id)
    assert result.report is None and stored.draft_report is None
    assert stored.status == CaseLifecycleStatus.MANUAL_REVIEW
    assert stored.not_analyzed_reasons == [OUTSIDE_AI_MODULE] == result.job.not_analyzed_reasons
    assert not stored.structured_findings.findings
    assert stored.model_input.prepared_for_models == []


def test_an_existing_draft_outside_the_module_is_kept_and_not_rewritten(limited: AppContainer) -> None:
    case = limited.cases.create_case(make_payload(**CAT))
    limited.cases.analyze(case.case_id)
    stored = limited.repo.get_case(case.case_id)
    stored.species = Species.CANINE  # as a dog's case from before the limit
    limited.repo.save_case(stored)
    before = stored.draft_report.model_dump()
    with TestClient(create_app(limited)) as http:
        base = f"/api/v1/cases/{case.case_id}"
        answers = [
            http.post(f"{base}/analyze"),
            http.post(f"{base}/report/regenerate", json={"note": "Sonuç bölümünü kısalt.", "reviewer_id": "expert"}),
            http.post(f"{base}/ai-chat", json={"message": "Ne görüyorsun?"}),
        ]
    assert [(a.status_code, a.json()["detail"]["code"]) for a in answers] == [(409, "ai_outside_module")] * 3
    assert limited.repo.get_case(case.case_id).draft_report.model_dump() == before


def test_the_screens_can_ask_which_studies_are_open(limited: AppContainer, client: TestClient) -> None:
    with TestClient(create_app(limited)) as http:
        assert http.get("/api/v1/ai-modules").json() == {
            "limited": True,
            "modules": [{"module_id": "feline-brain-mr", "species": "feline", "region": "BRAIN", "modality": "MR"}],
        }
    assert client.get("/api/v1/ai-modules").json() == {"limited": False, "modules": []}


@pytest.mark.parametrize(
    ("study", "expected"),
    [
        (_study(), ()),
        (_study(species="Feline"), ()),
        (_study(species="DSH"), ()),  # a breed is not a species word
        (_study("KRANIAL MR", name="DOGAN^KEDI"), ()),
        (_study("KRANIAL MR", name="DOG THORAX"), ()),  # the patient name decides nothing
        (_study(series="DOGAN PROTOKOL"), ()),
        (_study(body="KNEE"), ()),  # the coil's name, common on cat heads
        (_study(body="CERVICAL"), ()),  # the study names the head as well
        (_study(species="Canine"), (TAG_SPECIES_MISMATCH,)),
        (_study("KÖPEK KRANIAL MR"), (TAG_SPECIES_MISMATCH,)),
        (_study("DOG_BRAIN"), (TAG_SPECIES_MISMATCH,)),
        (_study(species="Human"), (TAG_SPECIES_MISMATCH,)),
        (_study("THORAX"), (TAG_REGION_MISMATCH,)),
        (_study("LUMBAR SPINE", species="CANINE"), (TAG_SPECIES_MISMATCH, TAG_REGION_MISMATCH)),
        (_study(species="Feline, Canine"), (TAG_SPECIES_MISMATCH,)),
        (_study("FELINE BRAIN", series="CANINE BRAIN T2"), (TAG_SPECIES_MISMATCH,)),
        (_study(species="Unknown"), ()),
        *[
            (_study(species=s), ())
            for s in ("Domestic Shorthair", "N/A", "D.S.H.", "European Shorthair", "Norwegian Forest", "Melez", "F", "Sarman / Male")
        ],
        *[
            (_study(species=s), (TAG_SPECIES_MISMATCH,))
            for s in ("Scottish Terrier", "British Bulldog", "Persian Greyhound", "Bengal Tiger", "Siberian Husky", "Feline/Canine")
        ],
        *[(_study(species=s), (TAG_SPECIES_MISMATCH,)) for s in ("Rabbit", "Equine", "Tavşan", "Meerkat", "Feline, Rat")],
        *[
            (_study(d), (TAG_REGION_MISMATCH,))
            for d in (
                "C SPINE", "C-SPINE", "SAG T2 L SPINE", "TSPINE", "T12-L3", "C1-C5", "SPINE", "ABDOMEN", "PELVIS", "STIFLE",
                "SHOULDER", "BOYUN MR", "BEL MR", "GÖĞÜS", "CRANIAL ABDOMEN", "FEMORAL HEAD",
                "CRANIAL CHEST", "CRANIAL PELVIS", "KRANIAL BATIN", "CRANIAL STIFLE", "FEMUR HEAD", "HEAD OF FEMUR",
                "VERTEBRA", "INTERVERTEBRAL DISC", "OMURİLİK", "T12L3", "L1L3", "T3-L3", "MEDIASTINUM", "FORELIMB", "SPLEEN",
            )
        ],
        (_study(series="T2 SAG C-SPINE"), (TAG_REGION_MISMATCH,)),  # one series elsewhere is enough
        (_study("MR", body="CHEST"), (TAG_REGION_MISMATCH,)),
        (_study("MR", body="KNEE"), ()),
        *[
            (_study(d, series=s), ())
            for d, s in (
                ("KRANIAL MR", "T1 TSE TRA +C"), ("KAFA", "T2 SPIN ECHO"), ("BRAIN", "AX T1 C 3D"), ("NEUROCRANIUM", "FLAIR"),
                ("HEAD NECK", "HIPPOCAMPUS"), ("KRANIYAL MR", "DWI B1000"), (None, "T2_TSE_TRA"),
            )
        ],
    ],
)
def test_files_that_name_another_animal_or_region_stop_the_ai(limited: AppContainer, study, expected) -> None:
    case = limited.cases.create_case(make_payload(**CAT))
    case.dicom_study = study
    assert outside_reasons(case, OPEN) == expected


def test_a_series_of_another_modality_does_not_hide_the_region(limited: AppContainer) -> None:
    case = limited.cases.create_case(make_payload(**CAT))
    study = _study("THORAX")
    study.series.append(DicomSeriesMeta(series_instance_uid="1.2.3.2", modality=Modality.CT))
    case.dicom_study = study
    assert outside_reasons(case, OPEN) == (TAG_REGION_MISMATCH,)


def test_the_file_words_belong_to_the_head_module() -> None:
    # module_scope.py knows only the cat's head; a new module must bring its own words.
    assert {(m.species, m.region) for m in MODULES.values()} == {("feline", "BRAIN")}


def test_a_queued_run_outside_the_module_keeps_the_draft(limited: AppContainer) -> None:
    from app.orchestration.orchestrator import AIOrchestrator

    case_id = limited.cases.create_case(make_payload(**CAT)).case_id
    limited.cases.analyze(case_id)
    stored = limited.repo.get_case(case_id)
    before = stored.draft_report.model_dump()
    job = AIOrchestrator.new_job(case_id)  # waiting when the species was corrected
    stored.species, stored.status, stored.latest_job_id = Species.CANINE, CaseLifecycleStatus.ANALYZING, job.job_id
    limited.repo.save_case(stored)
    limited.repo.save_job(job)
    limited.cases.run_queued_analyze(case_id, job.job_id)
    after = limited.repo.get_case(case_id)
    assert after.draft_report.model_dump() == before
    assert after.status == CaseLifecycleStatus.AWAITING_REVIEW
    assert limited.repo.get_job(job.job_id).status == JobStatus.FAILED


def test_the_species_tag_is_read_from_the_file() -> None:
    from io import BytesIO

    import pydicom

    files = []
    for (name, data), species in zip(brain_mri_study_files(2), ("Feline", "Canine"), strict=True):
        ds = pydicom.dcmread(BytesIO(data))
        ds.PatientSpeciesDescription = species
        out = BytesIO()
        ds.save_as(out)
        files.append(parse_dicom_bytes(out.getvalue(), filename=name))
    study = validate_parsed_instances(files).study
    assert study is not None and study.patient_species == "Feline, Canine"


SOURCES = [
    (["BRAIN"], ["feline"], True),
    (["BRAIN"], ["canine", "feline"], True),
    (["BRAIN"], ["canine"], False),
    (["BRAIN"], [], False),
    ([], ["feline"], False),
    ([], [], False),
    (["SPINE"], ["feline"], False),
]


@pytest.mark.parametrize(("regions", "species", "allowed"), SOURCES)
def test_only_sources_about_the_cat_head_reach_the_draft(regions, species, allowed) -> None:
    assert RagFilter(region="BRAIN", species="feline", modality="MR").allows(regions, species) is allowed


def test_the_databases_apply_the_same_source_rule() -> None:
    cat = RagFilter(region="BRAIN", species="feline", modality="MR")
    dog = RagFilter(region="BRAIN", species="canine", modality="MR")
    assert "cardinality" not in sql_filter(cat)[0] and "cardinality" in sql_filter(dog)[0]
    assert "has_species" not in str(chroma_where(cat)) and "has_species" in str(chroma_where(dog))
    assert "has_regions" not in str(chroma_where(cat)) and "has_regions" in str(chroma_where(dog))


def test_the_bundled_cat_sources_are_still_found() -> None:
    cat = RagFilter(region="BRAIN", species="feline", modality="MR")
    hits = LexicalRagRetriever().retrieve("kedi nöbet beyin menenjiyom kitle", top_k=10, filters=cat)
    assert {h.source_id for h in hits} == {"kb-5", "kb-6"}


def test_a_dog_report_is_no_example_for_a_cat() -> None:
    brain = AnatomicalRegion.BRAIN
    cat = style_case("case-cat", "Mia", region=brain, species=Species.FELINE)
    dog = style_case("case-dog", "Karabaş", region=brain)
    other_cat = style_case("case-cat-2", "Pamuk", region=brain, species=Species.FELINE, marked=5)
    assert select_style_examples([dog], cat) == []
    assert [i for i, _ in select_style_examples([dog, other_cat], cat)] == ["case-cat-2"]


def test_a_lesson_of_another_animal_or_modality_is_not_used() -> None:
    ctx = LessonContext(region="BRAIN", species="feline", modality="MR", finding_codes=[])
    store = LessonStore()
    for species, modality in (("other", "MR"), ("canine", "MR"), ("feline", "CT"), ("feline", "MR")):
        store.import_lesson(
            RevisionLesson(
                lesson_id=f"{species}-{modality}", instruction="Kısa yaz.", region="BRAIN",
                species=species, modality=modality, created_by="expert",
            )
        )
    assert [m.lesson_id for m in store.match(ctx, clinic_id=None)] == ["feline-MR"]


def test_the_demo_cases_load_with_the_limit(limited: AppContainer) -> None:
    cases = [limited.repo.get_case(i) for i in seed_demo_cases(limited)]
    by_ai = {
        (c.species.value, c.anatomical_region.value, c.modality.value)
        for c in cases
        if c.draft_report is not None and c.draft_report.generation.provider_id != "manual-radiologist"
    }
    assert by_ai == {("feline", "BRAIN", "MR")}
    dog = next(c for c in cases if c.patient_name == "Zeytin")
    assert dog.status == CaseLifecycleStatus.APPROVED and "elle yazdığı" in dog.draft_report.findings.text
    assert all(c.status == CaseLifecycleStatus.MANUAL_REVIEW for c in cases if c.patient_name in {"Karamel", "Paşa"})
