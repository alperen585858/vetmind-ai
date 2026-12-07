# AUTONOMOUS_PROGRESS

Running log for autonomous development sessions. Verify against the code before trusting it.

## PROJECT OVERVIEW

VetMind AI — veterinary teleradiology platform (graduation project prototype).
React 18 + TS + Vite + Tailwind frontend (`src/`), FastAPI modular monolith backend
(`backend/app/`, composition root `container.py`), PostgreSQL/SQLite/memory storage,
thread or RQ jobs, RAG, optional JWT auth + RBAC + clinic tenant isolation
(`backend/app/auth/tenancy.py`). See `ARCHITECTURE.md`, `docs/TECHNICAL_DEBT.md`.

## COMPLETED WORK

### Session 2026-12-07
- Merged green PRs #255 (multi-label XR training) and #254 (reassign radiologist).
- **Security fix — manual assignment validation.** `PATCH /api/v1/cases/{id}/assignment`
  accepted any string as `assigned_reviewer_id`. With auth on, a vet could assign a case to
  another clinic's radiologist (or any user / a typo); that person got an assignment
  notification containing the patient name for a case they cannot open. Now (auth on) the
  target must be in `RadiologistAssigner.candidates(case)`, same as `/reassign`; email is
  normalised (trim + lowercase). Demo mode (auth off) unchanged.
- **Bug fix — candidates for clinic-less cases.** Under tenant isolation a case with no
  clinic is admin-only, but `candidates()` offered it to every radiologist (auto-assign,
  balancing, `/reassign`, `assignable-reviewers`) → the radiologist was notified, then got
  404. `candidates()` now uses `tenancy.can_access_owned` — one rule for "who can see it".
- **CI fix — main was red.** The mypy ratchet failed on a84ab48 (incremental PACS merge):
  `_earlier_parsed` in `dicom_service.py` reused one variable for a dict and for bytes.
  Renamed; baseline updated (one old error also fixed).
- Merged green Dependabot PRs #237, #241, #243, #245. #240 (Actions) needs a token with
  `workflow` scope — user must merge. #246–#248 (rq 3 / torch / torchxrayvision floors)
  left for a deliberate decision; #244 fails CI.

## CURRENT IMPLEMENTATION STATUS

Mature codebase: ~177 API routes, tenancy checks on every case-scoped route, 768 frontend
tests, large backend suite, CI with Postgres, E2E, ML smoke, mypy ratchet.

## DISCOVERED ISSUES (not fixed)

- `ruff format --check` reports drift in many files (e.g. `app/api/cases.py`); CI does not
  enforce formatting. Reformatting is a separate, noisy PR — not done.
- Revision lessons (`/api/v1/lessons`): any radiologist can edit/disable/delete any
  lesson. Looks intentional (shared team page), so left alone. Revisit if lessons need
  ownership.
- `updateCaseAssignment` in `src/shared/api/cases.ts` has no UI caller (reassign UI uses
  `/reassign`). Kept for API compatibility.

## REMAINING PRIORITIES

1. Continue route-by-route audit of non-case resources (documents, messaging, pacs).
2. Walk the main user journeys in the browser preview (vet upload → analyze → radiologist
   review → owner report link) and fix UX friction.
3. Decide on #246–#248 floor bumps; look at why #244 (react-test-renderer) fails.

## TEST RESULTS

- Frontend: `tsc --noEmit` clean, `eslint src` clean, vitest 92 files / 768 tests pass.
- Backend: `ruff check` clean; `pip-audit -r requirements.txt` and `npm audit --omit=dev`
  report no known vulnerabilities; assignment-related suites pass (see PR for full run).

## ARCHITECTURAL DECISIONS

- Assignment eligibility has one source: `RadiologistAssigner.candidates()`, which defers
  to `tenancy.can_access_owned`. Any new assignment path must use it.

## SECURITY FINDINGS

- Fixed: cross-clinic assignment / patient-name leak via notification (above).
- Checked, OK: public report links (256-bit tokens in request body, audited, specific
  snapshot only), case/evidence/report/owner-summary routes all pass the principal through
  tenancy checks, admin feedback/LLM endpoints require `CAP_ADMIN`.

## PERFORMANCE IMPROVEMENTS

None this session.

## NEW FEATURES IMPLEMENTED

None this session (fixes only).

## FUTURE IMPROVEMENT OPPORTUNITIES

- `_open_load()` scans every case per assignment; fine for prototype scale, needs a
  repository count query at real volume.

## NEXT SESSION INSTRUCTIONS

1. Read this file, `git log -10`, check open PRs (`GH_CONFIG_DIR=~/.gh-config gh pr list`).
2. Run `npx vitest run`, `npx tsc --noEmit`, and backend `python -m pytest -q`.
3. Continue with REMAINING PRIORITIES.
