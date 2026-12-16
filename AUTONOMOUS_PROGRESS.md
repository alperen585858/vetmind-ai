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

## Current batch: `feat/specialist-flow`
Goal (owner, 2026-12-16): product work, not infrastructure; related improvements on one branch, full checks once at the end.
- After an approval the next waiting case assigned to the specialist is one click away; with none waiting, or if the list fails, the report opens as before.
- An earlier approved report of the same animal opens in place in the workspace.
- A measured distance goes into the findings with its name, series and slice; only on images with a known scale. Issue #347 (measurements that stay) is still open.
- The referring clinic can reopen a closed follow-up and put its date into a calendar (the file is made in the browser). The follow-up list says when entries are hidden.
- Fixed on the way: the slice arrows on the image counted as a measuring click.
- Not built, next candidates: own dialogs instead of the browser's `confirm` (admin, PACS); case notes and messages that can be corrected.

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
- PR #193 (several VLMs): its owner merges it.
- Dev database: patient groups "deneme" and "Pax" are ambiguous.
- GitHub: `main` has no branch protection; deferred by the owner to production readiness (2026-12-15), then a repository admin turns it on (`docs/engineering/SYSTEM.md`).

## Decisions to keep
- Who can be assigned a case has one source: `RadiologistAssigner.candidates()`, which uses `tenancy.can_access_owned`.
- No emails to pet owners (B2B product). Peer review never changes an approved report and stays hidden from the referring vet.
- Any radiologist may edit any revision lesson (shared team page).
