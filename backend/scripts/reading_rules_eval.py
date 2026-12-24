"""Measure the slice-reading rules on sentences with known answers.

  python scripts/reading_rules_eval.py                       # the synthetic sets in the repo
  python scripts/reading_rules_eval.py --sentences <file> [--language en] --out <dir outside the repo>

The bundled sets (eval/reading_rules/sentences.txt, Turkish, and sentences_en.txt, English) are
synthetic and measured together into one scorecard. Any other file may hold real
report text (for example the VRM cases), so it is measured only with --out pointing outside
this repository: the scorecard lists the failing sentences word for word. Nothing is committed.
CPU only; no model server is called.
"""

from __future__ import annotations

import argparse
import sys
from datetime import UTC, datetime
from pathlib import Path

BACKEND = Path(__file__).resolve().parents[1]
REPO = BACKEND.parent
sys.path.insert(0, str(BACKEND))

from app.evaluation.reading_rules import (  # noqa: E402
    RESULT_PREFIX,
    Language,
    Scorecard,
    SentenceFileError,
    parse_sentences,
    render,
    score,
)

DEFAULT_SENTENCES = BACKEND / "eval" / "reading_rules" / "sentences.txt"
BUNDLED: tuple[tuple[Path, Language], ...] = (
    (DEFAULT_SENTENCES, "tr"),
    (BACKEND / "eval" / "reading_rules" / "sentences_en.txt", "en"),
)
RESULTS_DIR = BACKEND / "eval" / "results"


def _inside_repo(path: Path) -> bool:
    try:
        path.resolve().relative_to(REPO.resolve())
    except ValueError:
        return False
    return True


def write(card: Scorecard, out_dir: Path) -> Path:
    out_dir.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now(UTC).strftime("%Y%m%d-%H%M%S")
    path = out_dir / f"{RESULT_PREFIX}{stamp}.json"
    path.write_text(card.model_dump_json(indent=1) + "\n", encoding="utf-8")
    path.with_suffix(".md").write_text(render(card), encoding="utf-8")
    return path


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n", 1)[0])
    parser.add_argument("--sentences", type=Path, help="one sentence file; default: the bundled sets")
    parser.add_argument("--language", choices=("tr", "en"), default="tr", help="language of --sentences")
    parser.add_argument("--out", type=Path, help=f"default {RESULTS_DIR.relative_to(REPO)} for the bundled set")
    parser.add_argument("--label", default="", help="a few words for the scorecard header")
    parser.add_argument("--fail-on-reversed", action="store_true", help="exit 1 if any reading is reversed")
    parser.add_argument(
        "--english", action="store_true", help="measure the English rules switched on (off in the product); needs --out"
    )
    args = parser.parse_args(argv)
    if args.english:
        # The committed scorecards and the admin card show what runs; a measurement of rules that are
        # switched off goes elsewhere, so it is never taken for the product's.
        if args.out is None or args.out.resolve() == RESULTS_DIR.resolve():
            parser.error(f"--english needs --out other than {RESULTS_DIR.relative_to(REPO)}")
        import app.models.reading_consistency as rc

        rc.ENGLISH_READINGS = True
        args.label = (args.label + " " if args.label else "") + "(İngilizce kurallar açık)"

    bundled = args.sentences is None or any(args.sentences.resolve() == path.resolve() for path, _ in BUNDLED)
    if args.out is None:
        if not bundled:
            parser.error("--out is required for a sentence file other than the bundled synthetic set")
        args.out = RESULTS_DIR
    elif not bundled and _inside_repo(args.out):
        parser.error("--out must be outside the repository for a sentence file other than the bundled set")

    files = BUNDLED if args.sentences is None else ((args.sentences, args.language),)
    sentences = []
    for path, language in files:
        try:
            content = path.read_text(encoding="utf-8")
        except OSError as exc:
            parser.error(f"cannot read the sentence file: {type(exc).__name__}")
        try:
            sentences += parse_sentences(content, language)
        except SentenceFileError as exc:
            print(f"{path.name}: {exc}", file=sys.stderr)
            return 2

    card = score(sentences, source=" + ".join(path.name for path, _ in files), label=args.label)
    path = write(card, args.out)
    right = sum(a.tally.right for a in card.aspects)
    total = sum(a.tally.sentences for a in card.aspects)
    print(f"{card.sentences} sentences, {right}/{total} readings right, {card.reversed} reversed -> {path}")
    return 1 if args.fail_on_reversed and card.reversed else 0


if __name__ == "__main__":
    raise SystemExit(main())
