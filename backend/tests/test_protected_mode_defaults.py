"""Protected mode: admins need a second factor by default, and clinic isolation cannot be
switched off. Demo mode keeps its settings."""

from __future__ import annotations

import pytest

from app.settings import load_settings

_PROTECTED = {
    "VETMIND_DEPLOYMENT_MODE": "protected",
    "VETMIND_AUTH_ENABLED": "1",
    "VETMIND_JWT_SECRET": "x" * 64,
}


@pytest.fixture
def env(monkeypatch):
    for name in ("VETMIND_MFA_REQUIRED_ROLES", "VETMIND_TENANT_ISOLATION", "VETMIND_DEPLOYMENT_MODE"):
        monkeypatch.delenv(name, raising=False)

    def apply(**values: str) -> None:
        for key, value in values.items():
            monkeypatch.setenv(key, value)

    return apply


def test_protected_requires_admin_mfa_unless_set_explicitly(env) -> None:
    env(**_PROTECTED)
    assert load_settings().mfa_required_roles == ("admin",)
    env(VETMIND_MFA_REQUIRED_ROLES="admin,expert")
    assert load_settings().mfa_required_roles == ("admin", "expert")
    env(VETMIND_MFA_REQUIRED_ROLES="")
    assert load_settings().mfa_required_roles == ()


def test_demo_mode_does_not_require_mfa(env) -> None:
    env(VETMIND_DEPLOYMENT_MODE="demo")
    assert load_settings().mfa_required_roles == ()


def test_protected_refuses_switching_isolation_off(env) -> None:
    env(**_PROTECTED, VETMIND_TENANT_ISOLATION="0")
    with pytest.raises(RuntimeError, match="TENANT_ISOLATION"):
        load_settings()


def test_protected_isolation_is_on_by_default(env) -> None:
    env(**_PROTECTED)
    assert load_settings().tenant_isolation is True
