"""A prompt's text, not only its hand-kept name, identifies a draft or a model run."""

from __future__ import annotations

import types

from app.llm.prompt_fingerprint import module_fingerprint
from app.llm.prompts import PROMPT_FINGERPRINT
from app.models.vlm_prompt import VLM_PROMPT_ID, VLM_PROMPT_VERSION


def test_fingerprint_follows_the_text(monkeypatch) -> None:
    import inspect

    a, b = types.ModuleType("a"), types.ModuleType("b")
    texts = {"a": "PROMPT = 'Write findings.'\n", "b": "PROMPT = 'Write findings!'\n"}
    monkeypatch.setattr(inspect, "getsource", lambda m: texts[m.__name__])
    assert module_fingerprint(a) == module_fingerprint(a)
    assert module_fingerprint(a) != module_fingerprint(b)
    assert len(module_fingerprint(a)) == 12


def test_report_and_vlm_prompts_carry_a_fingerprint() -> None:
    assert len(PROMPT_FINGERPRINT) == 12 and int(PROMPT_FINGERPRINT, 16) >= 0
    name, _, fp = VLM_PROMPT_ID.partition("+")
    assert name == VLM_PROMPT_VERSION and len(fp) == 8


def test_a_prompt_built_draft_records_the_fingerprint() -> None:
    from app.llm.structured_output import _prompt_fingerprint

    assert _prompt_fingerprint() == PROMPT_FINGERPRINT

