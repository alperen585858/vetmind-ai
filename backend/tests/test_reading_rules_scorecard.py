"""The reading-rules scorecard: sentence file, outcomes, tallies. Synthetic sentences only."""

from __future__ import annotations

import pytest

from app.evaluation.reading_rules import (
    SentenceFileError,
    outcome,
    parse_sentences,
    read,
    render,
    score,
)

FILE = """
# a comment
# group: negation
Orta hat kayması izlenmedi. | orta=yok
Lateral ventriküller simetrik ve normal boyutta. | simetri=simetrik boyut=normal

# group: side
Lateral ventriküllerde asimetri; sağ taraf daha geniş. | simetri=asimetrik taraf=sag
Beyin sapında T2 hiperintensite.
"""


def test_the_file_is_read_with_groups_and_answers() -> None:
    sentences = parse_sentences(FILE)
    assert [(s.group, s.line_no) for s in sentences] == [("negation", 4), ("negation", 5), ("side", 8), ("side", 9)]
    assert sentences[0].expected == {"midline": "normal"}
    assert sentences[2].expected == {"symmetry": "abnormal", "wider_side": "sağ"}
    assert sentences[3].expected == {}


@pytest.mark.parametrize(
    ("content", "line", "reason"),
    [
        ("Orta hat korunmuş. | orta=yok", 1, "before the first"),
        ("# group: a\nOrta hat korunmuş. | orta=belki", 2, "must be one of"),
        ("# group: a\nOrta hat korunmuş. | renk=yok", 2, "unknown key"),
        ("# group: a\nOrta hat korunmuş. | orta", 2, "not key=value"),
        ("# group: a\nOrta hat korunmuş. | orta=yok orta=var", 2, "given twice"),
        ("# group: a\n | orta=yok", 2, "empty sentence"),
        ("# group: a\nA. | orta=yok\nA. | orta=var", 3, "same sentence as line 2"),
        ("# group: a\nA | orta=yok | x", 2, "more than one"),
        ("# group:\nA.", 1, "empty group"),
        ("# group: a\n", 0, "no sentences"),
    ],
)
def test_a_broken_line_is_refused_with_its_number(content: str, line: int, reason: str) -> None:
    with pytest.raises(SentenceFileError) as err:
        parse_sentences(content)
    assert err.value.line_no == line
    assert reason in err.value.reason


def test_outcomes_tell_a_reversed_reading_from_a_missed_or_invented_one() -> None:
    assert outcome("normal", "normal") == "right"
    assert outcome(None, None) == "right"
    assert outcome("normal", "abnormal") == "reversed"
    assert outcome("sağ", "sol") == "reversed"
    assert outcome("normal", None) == "missed"
    assert outcome(None, "abnormal") == "invented"


def test_each_language_is_counted_on_its_own_and_a_miss_names_its_language() -> None:
    sentences = parse_sentences("# group: g\nOrta hat korunmuştur. | orta=yok\n")
    sentences += parse_sentences("# group: en-g\nThe midline is preserved. | orta=var\nThe kidney is normal.\n", "en")
    card = score(sentences, source="s.txt + s_en.txt")
    by_language = {lang.language: lang for lang in card.languages}
    assert set(by_language) == {"tr", "en"}
    assert (by_language["tr"].sentences, by_language["tr"].sentences_all_right) == (1, 1)
    assert by_language["en"].sentences == 2
    assert by_language["tr"].tally.sentences == 4  # four aspects per sentence
    assert sum(lang.tally.right for lang in card.languages) == sum(a.tally.right for a in card.aspects)
    assert {m.language for m in card.misses} == {"en"}
    assert "## Diller" in render(card) and "| İngilizce | 2 |" in render(card)


def test_a_scorecard_from_before_the_english_set_still_reads() -> None:
    from app.evaluation.reading_rules import Scorecard, view

    card = score(parse_sentences("# group: g\nOrta hat korunmuştur. | orta=yok\n"), source="sentences.txt")
    old = card.model_dump()
    old.pop("languages")
    old["schema_version"] = 1
    for m in old["misses"]:
        m.pop("language")
    loaded = Scorecard.model_validate(old)
    assert loaded.languages == []
    assert view(loaded, "reading-rules-x.json").languages == []
    assert "## Diller" not in render(loaded)


def test_the_rules_are_run_as_one_finding_per_sentence() -> None:
    (s,) = parse_sentences("# group: g\nLateral ventriküllerde asimetri; sağ taraf daha geniş. | simetri=asimetrik taraf=sag")
    assert read(s) == {"symmetry": "abnormal", "size": None, "wider_side": "sağ", "midline": None}


def test_the_scorecard_counts_per_aspect_and_group_and_lists_each_miss() -> None:
    content = FILE + "\n# group: trap\nOrta hat korunmuştur. | orta=var\nOrta hat sağa kaymış.\n"
    card = score(parse_sentences(content), source="test.txt")
    midline = next(a for a in card.aspects if a.aspect == "midline")
    assert (midline.tally.sentences, midline.tally.right, midline.tally.reversed, midline.tally.invented) == (6, 4, 1, 1)
    assert card.sentences == 6 and card.sentences_all_right == 4 and card.reversed == 1
    trap = next(g for g in card.groups if g.group == "trap")
    assert (trap.sentences, trap.wrong_sentences) == (2, 2)
    assert [(m.line, m.aspect, m.expected, m.got, m.outcome) for m in card.misses] == [
        (12, "midline", "kayma var", "kayma yok", "reversed"),
        (13, "midline", "-", "kayma var", "invented"),
    ]
    text = render(card)
    assert "| Orta hat kayması | 4/6 (67%) | 1 | 0 | 1 |" in text
    assert text.index("tersine") < text.index("uydurdu")


def _script():
    import importlib.util
    from pathlib import Path

    path = Path(__file__).resolve().parents[1] / "scripts" / "reading_rules_eval.py"
    spec = importlib.util.spec_from_file_location("reading_rules_eval", path)
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_the_script_writes_a_scorecard_and_can_fail_on_a_reversed_reading(tmp_path) -> None:
    script = _script()
    sentences = tmp_path / "s.txt"
    sentences.write_text("# group: g\nOrta hat korunmuştur. | orta=var\n", encoding="utf-8")
    out = tmp_path / "out"
    assert script.main(["--sentences", str(sentences), "--out", str(out)]) == 0
    assert script.main(["--sentences", str(sentences), "--out", str(out), "--fail-on-reversed"]) == 1
    (json_file,) = sorted(out.glob("reading-rules-*.json"))[:1]
    assert json_file.with_suffix(".md").exists()
    assert '"source": "s.txt"' in json_file.read_text(encoding="utf-8")


def test_another_sentence_file_never_writes_into_the_repository(tmp_path) -> None:
    script = _script()
    sentences = tmp_path / "vrm.txt"
    sentences.write_text("# group: g\nOrta hat korunmuştur. | orta=yok\n", encoding="utf-8")
    with pytest.raises(SystemExit):
        script.main(["--sentences", str(sentences)])
    with pytest.raises(SystemExit):
        script.main(["--sentences", str(sentences), "--out", str(script.RESULTS_DIR)])
    assert not any(script.RESULTS_DIR.glob("reading-rules-*vrm*"))


def test_a_broken_file_stops_with_its_line_number(tmp_path, capsys) -> None:
    script = _script()
    sentences = tmp_path / "bad.txt"
    sentences.write_text("# group: g\nOrta hat korunmuştur. | orta=belki\n", encoding="utf-8")
    assert script.main(["--sentences", str(sentences), "--out", str(tmp_path)]) == 2
    assert "line 2" in capsys.readouterr().err
    assert not list(tmp_path.glob("reading-rules-*"))


BEFORE_LABELS = {"tr": "düzeltmeden önce", "en": "İngilizce kurallardan önce"}


# The bundled set: no reading may be reversed, and nothing that read right before the fixes
# (the committed "düzeltmeden önce" scorecard) may read wrong now.
def _bundled():
    import json
    from pathlib import Path

    backend = Path(__file__).resolve().parents[1]
    sets = backend / "eval" / "reading_rules"
    sentences = parse_sentences((sets / "sentences.txt").read_text(encoding="utf-8"))
    sentences += parse_sentences((sets / "sentences_en.txt").read_text(encoding="utf-8"), "en")
    cards = [json.loads(p.read_text(encoding="utf-8")) for p in sorted((backend / "eval" / "results").glob("reading-rules-*.json"))]
    # Each language against the scorecard written before its rules were fixed or written.
    before = {lang: [c for c in cards if c.get("label") == label] for lang, label in BEFORE_LABELS.items()}
    assert all(len(found) == 1 for found in before.values()), before.keys()
    return score(sentences, source="sentences.txt + sentences_en.txt"), {k: v[0] for k, v in before.items()}


def test_no_reading_in_the_bundled_set_is_reversed() -> None:
    card, _ = _bundled()
    assert [(m.line, m.aspect, m.text) for m in card.misses if m.outcome == "reversed"] == []


def test_nothing_that_reads_right_in_the_newest_committed_scorecard_reads_wrong_now() -> None:
    """Guards every fix, not only the reversed ones: a reading that was fixed and committed stays fixed.
    After a deliberate improvement, write a new scorecard (scripts/reading_rules_eval.py) and commit it."""
    import json
    from pathlib import Path

    card, _ = _bundled()
    results = Path(__file__).resolve().parents[1] / "eval" / "results"
    newest = json.loads(sorted(results.glob("reading-rules-*.json"))[-1].read_text(encoding="utf-8"))
    was_wrong = {(m["text"], m["aspect"]) for m in newest["misses"]}
    new = [(m.line, m.aspect, m.outcome, m.text) for m in card.misses if (m.text, m.aspect) not in was_wrong]
    assert new == []


@pytest.mark.parametrize("language", ["tr", "en"])
def test_nothing_that_read_right_before_the_fixes_reads_wrong_now(language: str) -> None:
    card, before = _bundled()
    was_wrong = {(m["text"], m["aspect"]) for m in before[language]["misses"]}
    # A group written after that scorecard (a held-out set) was never read right before; its misses
    # stay in the set on purpose and are guarded by the newest-scorecard test instead.
    measured = {g["group"] for g in before[language]["groups"]}
    new = [
        (m.line, m.aspect, m.outcome, m.text)
        for m in card.misses
        if m.language == language and m.group in measured and (m.text, m.aspect) not in was_wrong
    ]
    assert new == []
    assert measured, "the scorecard before the fixes lists its groups"


# --- the admin endpoint -----------------------------------------------------------------------


def test_latest_scorecard_is_for_admins_compares_with_the_one_before_and_empty_is_not_an_error(
    tmp_path, monkeypatch
) -> None:
    import app.api.model_decisions as api
    from tests.test_phase5_security import _auth, _client, _token

    monkeypatch.setattr(api, "PHANTOM_RUNS_DIR", tmp_path / "results")
    client = _client(tmp_path)
    url = "/api/v1/models/reading-rules/latest"
    admin = _auth(_token(client, "admin@demo.local"))
    assert client.get(url).status_code in {401, 403}
    for who in ("vet@demo.local", "expert@demo.local"):
        assert client.get(url, headers=_auth(_token(client, who))).status_code == 403
    assert client.get(url, headers=admin).status_code == 204

    results = tmp_path / "results"
    results.mkdir()
    before = score(parse_sentences("# group: g\nOrta hat korunmuştur. | orta=var\nOrta hat sağa kaymış. | orta=var\n"), source="s.txt", label="önce")
    after = score(parse_sentences("# group: g\nOrta hat korunmuştur. | orta=yok\nOrta hat sağa kaymış. | orta=var\n"), source="s.txt", label="sonra")
    (results / "reading-rules-20261224-100000.json").write_text(before.model_dump_json(), encoding="utf-8")
    (results / "reading-rules-20261224-110000.json").write_text(after.model_dump_json(), encoding="utf-8")
    (results / "phantom-20261230-000000.json").write_text("{}")  # another kind of result is not read
    got = client.get(url, headers=admin).json()
    assert (got["latest"]["label"], got["latest"]["right"], got["latest"]["reversed"]) == ("sonra", 8, 0)
    assert (got["previous"]["label"], got["previous"]["reversed"]) == ("önce", 1)
    assert got["misses"] == [] and got["misses_total"] == 0

    # A damaged newest file does not hide the older ones.
    (results / "reading-rules-20261225-100000.json").write_text('{"kind": "reading-rules-scorecard"')
    assert client.get(url, headers=admin).json()["latest"]["label"] == "sonra"
    for p in results.glob("reading-rules-20261224-*.json"):
        p.unlink()
    bad = client.get(url, headers=admin)
    assert bad.status_code == 500 and bad.json()["detail"]["code"] == "reading_rules_unreadable"


def test_the_view_puts_reversed_readings_first_and_caps_the_list() -> None:
    from app.evaluation.reading_rules import MAX_MISSES_SHOWN, view

    lines = "\n".join(f"Beyin sapında odak {i}. | orta=yok" for i in range(MAX_MISSES_SHOWN + 5))
    card = score(parse_sentences(f"# group: g\nOrta hat korunmuştur. | orta=var\n{lines}\n"), source="s.txt")
    shown = view(card, "reading-rules-x.json")
    assert shown.misses[0].outcome == "reversed"
    assert len(shown.misses) == MAX_MISSES_SHOWN and shown.misses_total == MAX_MISSES_SHOWN + 6
    assert shown.previous is None


def test_the_english_rules_are_measured_switched_on_only_outside_the_committed_results(tmp_path, monkeypatch) -> None:
    import app.models.reading_consistency as rc

    monkeypatch.setattr(rc, "ENGLISH_READINGS", False)
    script = _script()
    sentences = tmp_path / "en.txt"
    sentences.write_text("# group: g\nThe midline is preserved. | orta=yok\n", encoding="utf-8")
    with pytest.raises(SystemExit):
        script.main(["--english", "--sentences", str(sentences), "--language", "en"])
    off, on = tmp_path / "off", tmp_path / "on"
    assert script.main(["--sentences", str(sentences), "--language", "en", "--out", str(off)]) == 0
    assert script.main(["--english", "--sentences", str(sentences), "--language", "en", "--out", str(on)]) == 0
    off_card = sorted(off.glob("reading-rules-*.json"))[0].read_text(encoding="utf-8")
    on_card = sorted(on.glob("reading-rules-*.json"))[0].read_text(encoding="utf-8")
    assert '"sentences_all_right": 0' in off_card and '"sentences_all_right": 1' in on_card
    assert "(İngilizce kurallar açık)" in on_card and "açık" not in off_card
