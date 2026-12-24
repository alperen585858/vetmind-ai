"""F2: exclusive real vs explicit mixed Vision execution policy."""

from dataclasses import replace
from pathlib import Path

from app.container import AppContainer
from app.routing.capabilities import ModelCapability, default_capabilities
from app.routing.execution_policy import ModelExecutionPolicy, VisionExecutionMode
from app.routing.model_router import ModelRouter, RouteDecision
from app.routing.scenario_policy import ScenarioRoutingPolicy
from app.schemas.case import CaseRecord
from app.schemas.enums import AnatomicalRegion, CaseLifecycleStatus, MockScenario, Modality, SourceKind, Species
from app.schemas.jobs import AnalysisJob
from app.services.repository import InMemoryCaseRepository
from app.settings import Settings
from tests.conftest import make_payload
from tests.test_phase6_e2e_journey import _auth_client, _hdr, _token


def _case(**kwargs) -> CaseRecord:
    base = dict(
        case_id="case-exec",
        patient_name="Pax",
        species=Species.CANINE,
        modality=Modality.MR,
        anatomical_region=AnatomicalRegion.BRAIN,
    )
    base.update(kwargs)
    return CaseRecord(**base)


def _remote_cap(model_id: str = "remote-vision-v1") -> ModelCapability:
    return ModelCapability(
        model_id=model_id,
        modalities=frozenset({Modality.MR, Modality.CT, Modality.XR}),
        regions=frozenset(
            {AnatomicalRegion.BRAIN, AnatomicalRegion.CERVICAL, AnatomicalRegion.THORAX}
        ),
        species=frozenset({Species.CANINE, Species.FELINE}),
        priority=1,
        description="test remote",
        source_kind=SourceKind.REAL,
    )


def test_mock_only_when_no_remote_endpoint(tmp_path: Path) -> None:
    settings = Settings(
        storage_backend="memory",
        sqlite_path=Path("unused.sqlite3"),
        quarantine_root=tmp_path / "q",
        vision_endpoint=None,
        async_analyze_delay_ms=0,
    )
    container = AppContainer(repo=InMemoryCaseRepository(), settings=settings)
    decision = container.execution_policy.apply(container.router.route(_case()))
    assert decision.supported is True
    assert decision.model_ids == ["mock-brain-mri-v1"]
    assert all(
        c.source_kind == SourceKind.MOCK
        for c in container.router.list_capabilities()
        if c.model_id in decision.model_ids
    )


def test_exclusive_real_drops_overlapping_mocks() -> None:
    caps = [_remote_cap(), *default_capabilities()]
    router = ModelRouter(capabilities=caps)
    policy = ModelExecutionPolicy(mode=VisionExecutionMode.EXCLUSIVE_REAL, capabilities=caps)
    decision = policy.apply(router.route(_case()))
    assert decision.model_ids == ["remote-vision-v1"]
    assert "mock-brain-mri-v1" not in decision.model_ids
    assert "exclusive_real" in decision.reason


def test_mixed_policy_allows_real_and_mock_overlap() -> None:
    caps = [_remote_cap(), *default_capabilities()]
    router = ModelRouter(capabilities=caps)
    policy = ModelExecutionPolicy(mode=VisionExecutionMode.MIXED, capabilities=caps)
    decision = policy.apply(router.route(_case()))
    assert "remote-vision-v1" in decision.model_ids
    assert "mock-brain-mri-v1" in decision.model_ids


def test_exclusive_keeps_mocks_when_no_real_match() -> None:
    """Remote covers brain/cervical/thorax — multimodal OTHER stays mock-only."""
    caps = [_remote_cap(), *default_capabilities()]
    router = ModelRouter(capabilities=caps)
    policy = ModelExecutionPolicy(mode=VisionExecutionMode.EXCLUSIVE_REAL, capabilities=caps)
    decision = policy.apply(
        router.route(
            _case(modality=Modality.OTHER, anatomical_region=AnatomicalRegion.UNKNOWN)
        )
    )
    assert decision.supported is True
    assert decision.model_ids == ["mock-multimodal-vlm-v1"]


def test_unsupported_still_manual_review_with_remote() -> None:
    caps = [_remote_cap(), *default_capabilities()]
    router = ModelRouter(capabilities=caps)
    policy = ModelExecutionPolicy(mode=VisionExecutionMode.EXCLUSIVE_REAL, capabilities=caps)
    decision = policy.apply(
        router.route(_case(species=Species.OTHER, modality=Modality.MR))
    )
    assert decision.supported is False
    assert decision.model_ids == ["manual-review"]


def test_container_default_exclusive_when_remote_configured(tmp_path: Path) -> None:
    settings = Settings(
        storage_backend="memory",
        sqlite_path=Path("unused.sqlite3"),
        quarantine_root=tmp_path / "q",
        vision_endpoint="http://127.0.0.1:9/infer",
        vision_model_id="remote-vision-v1",
        vision_modalities=("MR", "CT", "XR"),
        vision_regions=("BRAIN", "CERVICAL", "THORAX"),
        vision_species=("canine", "feline"),
        vision_execution_policy="exclusive_real",
        async_analyze_delay_ms=0,
    )
    container = AppContainer(repo=InMemoryCaseRepository(), settings=settings)
    assert container.vision_execution_mode == VisionExecutionMode.EXCLUSIVE_REAL
    routed = container.execution_policy.apply(container.router.route(_case()))
    assert routed.model_ids == ["remote-vision-v1"]


def test_container_mixed_setting_allows_overlap(tmp_path: Path) -> None:
    settings = Settings(
        storage_backend="memory",
        sqlite_path=Path("unused.sqlite3"),
        quarantine_root=tmp_path / "q",
        vision_endpoint="http://127.0.0.1:9/infer",
        vision_model_id="remote-vision-v1",
        vision_modalities=("MR", "CT", "XR"),
        vision_regions=("BRAIN", "CERVICAL", "THORAX"),
        vision_species=("canine", "feline"),
        vision_execution_policy="mixed",
        async_analyze_delay_ms=0,
    )
    container = AppContainer(repo=InMemoryCaseRepository(), settings=settings)
    assert container.vision_execution_mode == VisionExecutionMode.MIXED
    routed = container.execution_policy.apply(container.router.route(_case()))
    assert "remote-vision-v1" in routed.model_ids
    assert "mock-brain-mri-v1" in routed.model_ids


def test_execution_policy_noop_on_unsupported() -> None:
    policy = ModelExecutionPolicy(mode=VisionExecutionMode.EXCLUSIVE_REAL, capabilities=[])
    decision = RouteDecision(
        supported=False,
        model_ids=["manual-review"],
        reason="unsupported",
        rule_id="fallback.manual_review",
    )
    assert policy.apply(decision) is decision or policy.apply(decision).model_ids == ["manual-review"]


def _vlm_cap() -> ModelCapability:
    return replace(_remote_cap("vlm-real"), adapter_kind="vlm", allows_pixel_analysis=True)


def test_a_mock_does_not_stand_in_for_a_real_model_without_consent() -> None:
    caps = [_vlm_cap(), *default_capabilities()]
    case = _case(classification_confirmed=True, imaging_source_permission_verified=True)
    routed = ModelRouter(capabilities=caps).route(case)
    assert routed.model_ids == ["mock-brain-mri-v1"]
    decision = ModelExecutionPolicy(capabilities=caps).apply(routed)
    assert (decision.supported, decision.model_ids) == (False, ["manual-review"])
    assert "DENIED_CONSENT_UNVERIFIED" in decision.blocked_reasons
    assert "DENIED_SOURCE_PERMISSION_UNVERIFIED" not in decision.blocked_reasons
    mixed = ModelExecutionPolicy(mode=VisionExecutionMode.MIXED, capabilities=caps).apply(routed)
    assert mixed.model_ids == ["mock-brain-mri-v1"]


def test_a_blocked_case_waits_for_a_reader_without_example_findings(tmp_path: Path) -> None:
    settings = Settings(
        storage_backend="memory",
        sqlite_path=Path("unused.sqlite3"),
        quarantine_root=tmp_path / "q",
        async_analyze_delay_ms=0,
    )
    container = AppContainer(repo=InMemoryCaseRepository(), settings=settings)
    caps = [_vlm_cap(), *container.router.list_capabilities()]
    container.router.replace_capabilities(caps)
    container.execution_policy.replace_capabilities(caps)
    case = _case()
    result = container.orchestrator.run(case, AnalysisJob(job_id="job-1", case_id=case.case_id))
    assert case.status == CaseLifecycleStatus.MANUAL_REVIEW
    assert case.draft_report is None and result.report is None
    assert case.structured_findings is not None
    assert case.structured_findings.findings == []
    assert "DENIED_CONSENT_UNVERIFIED" in case.not_analyzed_reasons
    assert result.job.not_analyzed_reasons == case.not_analyzed_reasons
    assert not any("desteklenmiyor" in w for w in case.structured_findings.warnings)


def test_the_conflict_scenario_does_not_get_past_a_blocked_real_model() -> None:
    caps = [_vlm_cap(), *default_capabilities()]
    case = _case(scenario=MockScenario.CONFLICTING)
    routed = ScenarioRoutingPolicy().apply(case, ModelRouter(capabilities=caps).route(case))
    assert ModelExecutionPolicy(capabilities=caps).apply(routed).model_ids == ["manual-review"]
    mocks = default_capabilities()
    routed = ScenarioRoutingPolicy().apply(case, ModelRouter(capabilities=mocks).route(case))
    assert len(ModelExecutionPolicy(capabilities=mocks).apply(routed).model_ids) == 2


def test_the_vet_who_can_fix_it_reads_the_reason(tmp_path: Path) -> None:
    client = _auth_client(tmp_path)
    container = client.app.state.container
    caps = [_vlm_cap(), *container.router.list_capabilities()]
    container.router.replace_capabilities(caps)
    container.execution_policy.replace_capabilities(caps)
    vet = _hdr(_token(client, "vet@demo.local"))
    created = client.post("/api/v1/cases", json=make_payload().model_dump(mode="json"), headers=vet)
    assert created.status_code == 201, created.text
    case_id = created.json()["case_id"]
    job = client.post(f"/api/v1/cases/{case_id}/analyze", headers=vet)
    assert job.status_code == 200, job.text
    assert "DENIED_CONSENT_UNVERIFIED" in job.json()["job"]["not_analyzed_reasons"]
    seen = client.get(f"/api/v1/cases/{case_id}", headers=vet).json()
    assert seen["status"] == "manual_review" and seen["structured_findings"] is None
    assert "DENIED_CONSENT_UNVERIFIED" in seen["not_analyzed_reasons"]
    # A later analysis that may read the case leaves no old reason behind.
    container.router.replace_capabilities(caps[1:])
    container.execution_policy.replace_capabilities(caps[1:])
    assert client.post(f"/api/v1/cases/{case_id}/analyze", headers=vet).status_code == 200
    assert client.get(f"/api/v1/cases/{case_id}", headers=vet).json()["not_analyzed_reasons"] == []
