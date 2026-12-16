"""The typing-only host contract (app/services/case_host.py) must match CaseService."""

from __future__ import annotations

import inspect

from app.container import AppContainer
from app.services.case_host import CaseHostMembers
from app.services.case_service import CaseService


def _own_methods() -> list[str]:
    return [
        name
        for name, value in vars(CaseHostMembers).items()
        if inspect.isfunction(value) and not name.startswith("__")
    ]


def _shape(fn: object) -> list[tuple[str, object, object]]:
    sig = inspect.signature(fn)  # type: ignore[arg-type]
    return [(p.name, p.kind, p.default) for p in sig.parameters.values()]


def test_every_declared_method_exists_on_the_facade_with_the_same_parameters() -> None:
    names = _own_methods()
    assert names, "contract lists no methods"
    for name in names:
        real = getattr(CaseService, name, None)
        assert real is not None, f"CaseService has no {name}"
        assert _shape(real) == _shape(getattr(CaseHostMembers, name)), name


def test_every_declared_attribute_is_set_on_a_wired_facade(container: AppContainer) -> None:
    cases = container.cases
    hints = CaseHostMembers.__annotations__
    assert hints, "contract lists no attributes"
    for name in hints:
        assert hasattr(cases, name), f"CaseService instance has no {name}"


def test_contract_bases_are_typing_only() -> None:
    from app.services.analysis_application import AnalysisApplication
    from app.services.case_collaboration import CaseCollaborationService
    from app.services.case_evidence import CaseEvidenceMixin
    from app.services.case_lifecycle import CaseLifecycleMixin
    from app.services.case_listing import CaseListingMixin
    from app.services.report_application import ReportApplication

    for cls in (
        AnalysisApplication,
        ReportApplication,
        CaseCollaborationService,
        CaseEvidenceMixin,
        CaseLifecycleMixin,
        CaseListingMixin,
    ):
        assert CaseHostMembers not in cls.__mro__, cls.__name__
