"""Multi-label inference: every label is judged on its own cut."""

from app.models.entrypoints._common import checkpoint_label_thresholds, scores_to_classification


def test_several_findings_can_be_reported_together() -> None:
    out = scores_to_classification(label_names=["A", "B", "C"], scores=[0.9, 0.7, 0.2])
    assert [lab.label for lab in out.labels] == ["A", "B"]
    assert out.top_label == "A"


def test_per_label_cut_overrides_the_default() -> None:
    out = scores_to_classification(
        label_names=["A", "B"], scores=[0.3, 0.6], label_thresholds={"A": 0.25, "B": 0.8}
    )
    assert [lab.label for lab in out.labels] == ["A"]


def test_nothing_over_the_cut_reports_nothing() -> None:
    out = scores_to_classification(label_names=["A"], scores=[0.1])
    assert out.labels == [] and out.top_label is None


def test_checkpoint_thresholds_drop_bad_values() -> None:
    payload = {"label_thresholds": {"A": 0.3, "B": 1.5, "C": "x", "Z": 0.4}}
    assert checkpoint_label_thresholds(payload, ["A", "B", "C"]) == {"A": 0.3}
    assert checkpoint_label_thresholds(None, ["A"]) == {}
