# Progress

Short state for the next session; git history has the details. Rewrite it, do not append. Full log until 2026-12-15: `docs/arsiv/AUTONOMOUS_PROGRESS_2026-12-15.md`.

## State after 2026-12-15
PRs #333, #334 and #335 (documentation check, context, agent efficiency) are merged. No further infrastructure phase in this repository: reusable AI tooling is developed in the separate Starter Kit (owner, 2026-12-15). Next work here is product work.

Watch during real tasks, and write the result into `docs/engineering/LESSONS.md`; do not build more for it:
- Does a fresh session use `investigate` by itself? It did not with the old wording; the new wording is untested.
- Do the model rules hold? They rest on two questions.
- Does the compaction summary keep requirements, failed attempts and the next step? Not seen on a real compaction yet.
- Are tokens and interventions really lower? Not measured.

On hold by the owner: owner confirmation for merges that change gates; the critical-finding fix.

## Current batch: `feat/model-compare-matching`
Goal: models that word the same finding differently share a row in the Models tab.
- `app/llm/finding_match.py`: `same_spot` (kind, side, level) scores the regression set; `same_finding` builds on it and is stricter, for the Models tab (`matches` of `GET /cases/{id}/model-runs`). Neighbouring discs (C5-C6, C6-C7) are two places in both.
- Doubtful pairs stay apart on purpose: a level one of them does not state, place words in two languages, any text with a denial or "normal" in it.
- Known, from before: the row "same finding" needs the same code and location text only, so opposite sides named only in the descriptions still share it.
- Tried with written examples only; no real model has run yet.
- Before it: #348 (PR #380, merged). Sets and limits: `docs/VRM_TEST_SETI.md` §7; a missed finding is scored only after a person fills in its `finding_code`.
- Still true: going back to code older than the radiologist leave date fails on accounts that have one (`ManagedUser` refuses unknown fields): clear the dates first. Case notes stay append-only on purpose. Later candidates: our own dialog instead of the browser's `confirm` (PR #378), measurements kept with the case (#347).

## Also open: `chore/remote-gpu-training` (PR #385)
Goal: train on the Windows GPU workstation (Quadro P5000 16 GB) from the Mac over SSH.
- `ml/remote/gpu.sh` (Mac) + `vmtrain.ps1` (workstation); usage in `ml/remote/README.md`. Everything under `C:\vetmind-train`, outside the auto-synced repo; envs pin torch to the installed 2.5.1+cu124.
- Tested on the workstation with synthetic spine volumes only: CUDA training, run survives SSH exit, GPU samples, stop + `--resume`, fetch with matching sha256; `ml/tests` 13/13 in the remote env.
- Found and fixed: spine checkpoints were written in place, so a stop during save emptied `last.pt` and resume failed.
- Next: download SPIDER into `C:\vetmind-train\data` and run full spine training. X-ray classifier has no real image loader yet; clinical exports need the owner's authorization.

## Open work
PACS first, in this order; each starts with a failing test, in a batch of its own:
- **P3, the warning never appears** after 24 hours or when the first images were uploaded by hand. Decide first whether this is intended.

Others:
1. #44: English interface still shows Turkish in places; PR #330 covers the new-case screens.
2. React 19 (draft PR #325): tests pass, but first load is 181.5 KB gzip against a budget of 160. Trim about 22 KB (for example split `tr.json` by page) or raise the budget on purpose.
3. Debt with a ratchet: mypy baseline (387), cross-feature imports (`scripts/quality/architecture-baseline.json`).
4. #130 / #183: evaluation on the VRM reference set. Real cases: local only, no model runs on the 8 GB Mac.
7. Tooling, reported by the Starter Kit session, not reproduced here; fix when these files change anyway: `conflicts()` in `parallel.mjs` reads an unknown commit as "merges cleanly"; `judgeRead` in `guard.mjs` does not recognise private folders inside a worktree.

## Needs a person
- Dev database: patient groups "deneme" and "Pax" are ambiguous.
- GitHub: `main` has no branch protection; deferred by the owner to production readiness (2026-12-15), then a repository admin turns it on (`docs/engineering/SYSTEM.md`).

## Decisions to keep
- Who can be assigned a case has one source: `RadiologistAssigner.candidates()`, which uses `tenancy.can_access_owned`.
- No emails to pet owners (B2B product). Peer review never changes an approved report and stays hidden from the referring vet.
- Any radiologist may edit any revision lesson (shared team page).
