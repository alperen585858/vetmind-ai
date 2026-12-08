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

### Session 2026-12-07 (continued) — branch `feat/product-pass-20261207`, PR #257
- #256 (assignment fixes + mypy fix) merged after green CI.
- **Hazır metinler (saved phrases)** for radiologists in the reading room: insert into a
  section, save the section text (section-only or global), search, delete. Stored in
  `UserSettings.report_phrases` (max 100, validated, JSON payload → no migration).
  Files: `src/features/expert/workspace/ReportPhrases.tsx`, `LiveReportEditor.tsx`,
  `backend/app/schemas/user_settings.py`.
- **Hastalar page** (`/hastalar`, `/patients`): patient search, patient record (vet can
  edit), full study history, "Yeni tetkik gönder" → `/vakalar/yeni?hasta=<id>` prefill.
  Files: `src/features/patients/PatientsPage.tsx`, `PatientDetailPage.tsx`, `routes.tsx`.
- **Case list CSV export** (filtered rows; Excel BOM + `;`; formula-injection safe):
  `src/features/cases/lib/caseCsv.ts`.
- **Vet can re-run a failed AI analysis** ("Yeniden analiz et") — shares the radiologist's
  resend function in `CaseDetailPage.tsx`.
- Case list shows submission date + local time under the status below 2xl (no extra width).
- SLA labels say how late ("2 gün 3 sa gecikti") and use days for long spans.
- Radiologist dashboard header translated (was "RADİOLOGY").
- statusNote no longer falls back to "MR · BRAIN" (was shown as rejection reason).
- Crash screen renders without LocaleProvider (`useLocaleOrFallback`).
- Messaging: a new thread's `related_case_id` must be a case the sender can open (404
  otherwise) — `backend/app/api/messaging.py`, test in `test_support_messaging.py`.
- Case page shows a "Hasta geçmişi" link when the study is linked to a patient record
  (`VetCase.patientId`).

### Session 2026-12-07 (pass 2) — branch `feat/product-pass-2-20261207`, PR #258
- **Critical findings** (kritik bulgu): radiologist flags on approval (`ReviewFeedback.critical_note`)
  → vet notified in app + link-only email → red banner on case page until "Okudum"
  (`POST /api/v1/care/cases/{id}/critical/ack`, referring roles only) → radiologist told it
  was read; unconfirmed after 1 h → clinic owners notified (SLA sweep, deduped).
- **Follow-up recall** (kontrol çekimi): `follow_up_weeks` + reason on approval → case card
  with "Kontrol tetkiki gönder" / "Gerek yok"; "Takip listesi" on vet + clinic-owner
  dashboards (`GET /api/v1/care/overview`); due-date reminder; a newer study for the same
  animal (patient_id, else clinic+name+species) completes it.
- **Takip kalitesi** card in clinic insights (`ClinicInsights.care`).
- Code: `backend/app/services/care_alerts.py`, `backend/app/api/care.py`,
  `src/features/care/*`, `src/features/expert/workspace/ApprovalCare.tsx`,
  `src/features/admin/dashboard/CareQualityCard.tsx`; tests `backend/tests/test_care_alerts.py`.
- **Report templates** (Şablon) for radiologists: whole-report templates in user settings
  (`report_templates`, max 50), filtered by modality/region, undo after apply — both wide
  reading room (`LiveReportEditor`) and narrow layout. `workspace/ReportTemplates.tsx`.
- Patient history (Hastalar → hasta) shows per-study chips: critical finding (red while
  unread) and open follow-up date (`PriorStudy.critical_note/critical_open/follow_up_due`).
- Note: saved phrases (Hazır metin) still exist only in the wide (≥1280px) reading room.
- Decision: no pet-owner recall emails — product is B2B and report_email.py states owners
  are never emailed.

## PRIORITIZED BACKLOG (updated 2026-12-08)

Done this cycle: **Peer review / ikinci okuma** (feat/peer-review-20261208) — clinic owner
sets a sampling rate (0–100 %) on Ekibim; sampled or manually requested approved reports go
to another radiologist of the same clinic (never the approver, never another clinic even
with isolation off); score agree/minor/major with a required explanation for differences;
results notify the original radiologist (and the owner on major); 90-day agreement on the
team card. Hidden from the referring vet in the case API, the activity API and the UI.
Approved reports are never changed by it. (Subspecialty routing was already covered by
`AssignmentRule` modality/region rules, so it was dropped from the backlog.)

Done: saved phrases in the narrow (<1280px) workspace layout (feat/narrow-phrases-20261208).

Done: bulk "link old cases to patients" card for clinic owners on Hastalar (preview → confirm;
same name+species in one clinic = one record; different breeds or a name already on file are
left for a person; clinic-scoped; audited) (feat/patient-backfill-20261208).

Done: monthly clinic quality report (owner dashboard; month picker → Excel-friendly CSV; counts
only, no patient data; export audited) (feat/monthly-report-20261208).

Done: per-radiologist second-read differences drill-down on the team card (feat/peer-differences-20261208);
also fixed the crowded performance strip on narrow team cards.

Done: removed 412 unused translation keys (first load 159.4 → 154.8 KB gzip).

Remaining backlog (2026-12-08, after #259–#264):
1. Peer review blind mode (reader writes their own impression before seeing the approved
   report). UI-level only: same-clinic radiologists can open the case anyway → low value.
2. Tech debt: `ruff format` drift; `_open_load()` full case scans (assigner + peer review);
   mypy baseline (397).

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

1. PR #258 merged 2026-12-08 (all CI green).
1b. PR #257 merged 2026-12-07 after all CI checks passed (bundle budget fixed by
   dropping 254 unused i18n strings: first load 160.2 → 157.0 KB gzip).
2. Most old demo cases are not linked to patient records (`scripts/backfill_patients.py`
   exists) — consider running it on the dev DB or offering "link to patient" in bulk.
3. Decide on #246–#248 floor bumps; #244 (react-test-renderer) fails only on the old
   dicom_service mypy error already fixed on main — it needs `@dependabot rebase`
   (posting that comment was blocked for Claude; the user can post it).

## TEST RESULTS

- Frontend: `tsc --noEmit` clean, `eslint src` clean, vitest 92 files / 768 tests pass.
- Backend: `ruff check` clean; `pip-audit -r requirements.txt` and `npm audit --omit=dev`
  report no known vulnerabilities; assignment-related suites pass (see PR for full run).

## ARCHITECTURAL DECISIONS

- Assignment eligibility has one source: `RadiologistAssigner.candidates()`, which defers
  to `tenancy.can_access_owned`. Any new assignment path must use it.

## SECURITY FINDINGS

- Reviewed 2026-12-07: documents (ingest + attach both access-checked), messaging
  (recipient allow-list, 404 for outsiders), PACS (per-clinic HMAC keys, constant-time
  compare, audited denials, clinic-scoped inbox/key routes) — no exploitable issue found.
- CSV export prefixes = + - @ cells to block spreadsheet formula injection.
- Fixed 2026-12-08: the monthly quality report CSV wrote radiologist names unguarded; now
  uses `csv_cell` like the audit export.

- Fixed: new message threads could reference another clinic's case id.
- Fixed: cross-clinic assignment / patient-name leak via notification (above).
- Checked, OK: public report links (256-bit tokens in request body, audited, specific
  snapshot only), case/evidence/report/owner-summary routes all pass the principal through
  tenancy checks, admin feedback/LLM endpoints require `CAP_ADMIN`.

## PERFORMANCE IMPROVEMENTS

None this session.

## NEW FEATURES IMPLEMENTED

Radiologist saved phrases, Hastalar (patient search + history) pages, case list CSV
export, vet re-run of failed analysis, case → patient history link (see COMPLETED WORK).

## FUTURE IMPROVEMENT OPPORTUNITIES

- `_open_load()` scans every case per assignment; fine for prototype scale, needs a
  repository count query at real volume.

## NEXT SESSION INSTRUCTIONS

1. Read this file, `git log -10`, check open PRs (`GH_CONFIG_DIR=~/.gh-config gh pr list`).
2. Run `npx vitest run`, `npx tsc --noEmit`, and backend `python -m pytest -q`.
3. Continue with REMAINING PRIORITIES.
