"""#485 before/after on the same cases: drafts gemma4:12b wrote for the synthetic conflict case
(lateral ventricles read symmetric in one slice group, asymmetric in another), recorded on
2026-12-23 and replayed here. Before: what the model wrote. After: what the code makes of it.
Synthetic case only; no patient data."""

from __future__ import annotations

import pytest

from app.llm.gateway import LLMGateway
from tests.test_llm_grounding import _report
from tests.test_llm_self_check import ScriptedProvider
from tests.test_reading_conflict_wording import ALIASES, FIXED, HEDGE, _findings
from tests.test_reading_consistency import _case

RECORDED = [
    (
        "- Lateral ventrikül simetrisi kesitler arasında farklı değerlendirilmiştir: bazı kesitlerde sağ taraf "
        "daha geniş bir asimetri [F2], diğerlerinde simetrik [F1] görünüm; uzman kontrolü önerilir.\n"
        "- Beyin sapında T2 hiperintensite şüphesi [F3].",
        "Lateral ventrikül simetrisi ile ilgili çelişkili bulgular şüphesi mevcuttur [F1, F2]. "
        "Beyin sapında saptanan T2 hiperintensite, çeşitli patolojilerle uyumlu olabilir [F3].",
    ),
    (
        "- Lateral ventrikül simetrisi kesitler arasında farklı değerlendirilmiştir: bazı kesitlerde sağ taraf "
        "daha geniş/hafif asimetrik [F2], diğerlerinde simetrik [F1]; uzman kontrolü önerilir.\n"
        "- Beyin sapında T2 hiperintensite şüphesi [F3].",
        "Lateral ventriküllerdeki asimetri durumu kesitler arasında çelişkili bulunmuştur [F1, F2]. "
        "Beyin sapında saptanan T2 hiperintensite, çeşitli patolojilerle uyumlu olabilir [F3].",
    ),
]


@pytest.mark.parametrize(("findings", "impression"), RECORDED)
def test_recorded_drafts_before_and_after(findings: str, impression: str) -> None:
    after = LLMGateway(ScriptedProvider(_report(findings, impression, ALIASES)), auto_revise=False).generate_draft(
        _case(), _findings()
    )
    # After: the code's wording, once, with both readings; the other finding untouched.
    assert after.findings.text.count(FIXED) == 1
    assert "- Beyin sapında T2 hiperintensite şüphesi [F3]." in after.findings.text
    assert "Lateral ventrikül simetrisi kesitler arasında farklı değerlendirilmiştir" not in after.findings.text
    assert after.impression.text.count(HEDGE) == 1
    assert "Beyin sapında saptanan T2 hiperintensite, çeşitli patolojilerle uyumlu olabilir [F3]." in after.impression.text
    assert after.generation.fixed_reading_conflicts == ["lateral_ventricle_symmetry"]
