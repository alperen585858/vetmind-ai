"""XR classifier training is multi-label: targets, metrics and per-label cuts."""

from __future__ import annotations

from ml.evaluation.metrics import best_f1_threshold, binary_auroc
from ml.training.train_xray_classifier import build_multilabel_targets


def _row(case: str, code: str, *, sop: str | None = None, value: int = 1) -> tuple[dict, str]:
    return ({"case_id": case, "patient_id": f"anon-{case}", "sop_instance_uid": sop, "label_value": value}, code)


def test_rows_of_one_image_become_one_multi_hot_target():
    rows = [
        _row("c1", "A", sop="s1"),
        _row("c1", "B", sop="s1"),
        _row("c2", "B", sop="s2"),
    ]
    imgs = build_multilabel_targets(rows, ["A", "B", "C"])
    assert [(im["key"], im["target"]) for im in imgs] == [
        ("s1#0", [1.0, 1.0, 0.0]),
        ("s2#0", [0.0, 1.0, 0.0]),
    ]
    assert all(im["mask"] == [1.0, 1.0, 1.0] for im in imgs)


def test_rejection_is_a_negative_and_a_positive_wins_on_the_same_image():
    rows = [_row("c1", "A", sop="s1", value=0), _row("c1", "B", sop="s1", value=0), _row("c1", "B", sop="s1")]
    (img,) = build_multilabel_targets(rows, ["A", "B", "C"], unmentioned="ignore")
    assert img["target"] == [0.0, 1.0, 0.0]
    # A rejected: known negative. B: positive. C never mentioned: left out of the loss.
    assert img["mask"] == [1.0, 1.0, 0.0]


def test_each_image_keeps_the_uids_and_evidence_needed_to_find_its_pixels():
    rows = [
        ({"case_id": "c1", "patient_id": "p", "study_instance_uid": "st", "sop_instance_uid": "s1",
          "frame_index": 2, "evidence_id": "e2"}, "A"),
        ({"case_id": "c1", "patient_id": "p", "study_instance_uid": "st", "sop_instance_uid": "s1",
          "frame_index": 2, "evidence_id": "e1"}, "B"),
    ]
    (img,) = build_multilabel_targets(rows, ["A", "B"])
    assert img["key"] == "s1#2"
    assert img["ref"] == {"study_uid": "st", "sop_uid": "s1", "frame_index": 2, "evidence_ids": ["e1", "e2"]}


def test_auroc():
    assert binary_auroc([0.9, 0.8, 0.1], [1, 1, 0]) == 1.0
    assert binary_auroc([0.1, 0.9], [1, 0]) == 0.0
    assert binary_auroc([0.5, 0.5], [1, 0]) == 0.5
    assert binary_auroc([0.5], [1]) is None


def test_best_f1_threshold_separates_the_classes():
    cut, f1 = best_f1_threshold([0.1, 0.2, 0.3, 0.35, 0.4], [0, 0, 0, 1, 1])
    assert 0.3 < cut < 0.35 and f1 == 1.0
    assert best_f1_threshold([0.2, 0.4], [0, 0]) == (0.5, 0.0)


def test_held_out_scores_use_fixed_cuts_and_a_patient_bootstrap():
    from ml.evaluation.metrics import score_held_out

    probs = [[0.9], [0.8], [0.2], [0.1], [0.7], [0.3]]
    truth = [[1], [1], [0], [0], [1], [0]]
    mask = [[1], [1], [1], [1], [1], [0]]  # the last image does not mention the label
    out = score_held_out(probs, truth, mask, [0.5], ["A"], patients=["p1", "p1", "p2", "p2", "p3", "p3"], seed=3)
    assert out["macro_f1"] == 1.0 and out["per_label"]["A"]["n"] == 5
    assert out["per_label"]["A"]["sensitivity"] == 1.0 and out["per_label"]["A"]["specificity"] == 1.0
    assert out["n_patients"] == 3 and out["macro_f1_ci95_patient_bootstrap"] is not None
    assert out == score_held_out(probs, truth, mask, [0.5], ["A"], patients=["p1", "p1", "p2", "p2", "p3", "p3"], seed=3)
