# Progress

Short state for the next session; git history has the details. Rewrite it, do not append. Full log until 2026-12-15: `docs/arsiv/AUTONOMOUS_PROGRESS_2026-12-15.md`.

## Current batch: `feat/context-efficiency`
Goal (owner, 2026-12-15): better use of context, fewer repeated investigations. Full checks, audit and one pull request at the end; the owner approves the merge in chat.
- PR #333 (documentation check) is merged.
- Done: batch workflow with `verify --quick`; `finish-batch` and `investigate` skills; path rules; `where` lookup; start snapshot, confirmed in a fresh session and after a compaction.
- Left: the owner's approval of the pull request.
- On hold by the owner: owner confirmation for merges that change gates; the critical-finding fix.

## Open work
1. #44: English interface still shows Turkish in places; PR #330 covers the new-case screens.
2. React 19 (draft PR #325): tests pass, but first load is 181.5 KB gzip against a budget of 160. Trim about 22 KB (for example split `tr.json` by page) or raise the budget on purpose.
3. A follow-up completed by a later study stays `care_open`, so care overview and cold insights still read that patient's studies. Store "done" on the plan.
4. `_open_load()` scans every case per assignment; needs a count query at real volume.
5. Debt with a ratchet: mypy baseline (387), cross-feature imports (`scripts/quality/architecture-baseline.json`).
6. #130 / #183: evaluation on the VRM reference set. Real cases: local only, no model runs on the 8 GB Mac.
7. PACS, from reading, not reproduced: (a) a third part that merges into a late inbox entry seems to lose `related_case_id`, so the "already in a case" warning disappears; (b) a part received while a vet confirms the study may overwrite the record as not accepted (`_RECEIVE_LOCK` covers receiving only). Start with a failing test.

## Needs a person
- PR #193 (several VLMs): its owner merges it.
- Dev database: patient groups "deneme" and "Pax" are ambiguous.
- GitHub: `main` has no branch protection; deferred by the owner to production readiness (2026-12-15), then a repository admin turns it on (`docs/engineering/SYSTEM.md`).

## Decisions to keep
- Who can be assigned a case has one source: `RadiologistAssigner.candidates()`, which uses `tenancy.can_access_owned`.
- No emails to pet owners (B2B product). Peer review never changes an approved report and stays hidden from the referring vet.
- Any radiologist may edit any revision lesson (shared team page).
