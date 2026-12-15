# Progress

Short state for the next session; git history has the details. Rewrite it, do not append. Full log until 2026-12-15: `docs/arsiv/AUTONOMOUS_PROGRESS_2026-12-15.md`.

## Current batch: `feat/agent-efficiency`
Goal (owner, 2026-12-15): Claude chooses model, skills, order and parallel work itself, reads less, and continues after compaction. Demo-stage: proportionate, no new services, agents or packages. One pull request; the owner approves the merge in chat.
- PR #334 (`feat/context-efficiency`) is merged.
- Decided: native mechanisms only. No router or orchestrator (Claude Code has none), no test-log filter (tests are 5% of the context). Model choice by measurement, in `docs/engineering/LESSONS.md`.
- Failed: refusing dangerous commands one by one for the lookup agent (three rejected audits); it has a list of allowed ones now.
- Built: routing rules in `CLAUDE.md`, `parallel-work` skill, `npm run -s parallel`, file outlines in `where`, `PreCompact` instructions, hooks that follow a worktree.
- Failed: `bashOutputMaxChars` to save context; it hides the end of failed output.
- Not tested live: whether the sharper wording makes a fresh session use `investigate`. Look at the next real question.
- Verified and audited. Next: CI on the pull request, then the owner decides the merge.
- On hold by the owner: owner confirmation for merges that change gates; the critical-finding fix. Deferred to production readiness: branch protection.

## Open work
1. #44: English interface still shows Turkish in places; PR #330 covers the new-case screens.
2. React 19 (draft PR #325): tests pass, but first load is 181.5 KB gzip against a budget of 160. Trim about 22 KB (for example split `tr.json` by page) or raise the budget on purpose.
3. A follow-up completed by a later study stays `care_open`, so care overview and cold insights still read that patient's studies. Store "done" on the plan.
4. `_open_load()` scans every case per assignment; needs a count query at real volume.
5. Debt with a ratchet: mypy baseline (387), cross-feature imports (`scripts/quality/architecture-baseline.json`).
6. #130 / #183: evaluation on the VRM reference set. Real cases: local only, no model runs on the 8 GB Mac.
7. PACS: (a) a second late part that merges into a late inbox entry erases `related_case_id`, so the "already in a case" warning disappears (reproduced with a throwaway test on 2026-12-15; the warning is also missing after 24 hours and when the first images were uploaded by hand); (b) from reading, not reproduced: a part received while a vet confirms the study: either save can overwrite the other, so the part is lost or the study is pending again; two confirmations at once can make two cases (`_RECEIVE_LOCK` covers receiving only; `dicom_service.py` `confirm` saves a record it read earlier). Start with a failing test.

## Needs a person
- PR #193 (several VLMs): its owner merges it.
- Dev database: patient groups "deneme" and "Pax" are ambiguous.
- GitHub: `main` has no branch protection; deferred by the owner to production readiness (2026-12-15), then a repository admin turns it on (`docs/engineering/SYSTEM.md`).

## Decisions to keep
- Who can be assigned a case has one source: `RadiologistAssigner.candidates()`, which uses `tenancy.can_access_owned`.
- No emails to pet owners (B2B product). Peer review never changes an approved report and stays hidden from the referring vet.
- Any radiologist may edit any revision lesson (shared team page).
