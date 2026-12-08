# VetMind AI — Major engineering initiatives (2026-12-08)

This replaces the small-ticket backlog in `AUTONOMOUS_PROGRESS.md` as the source of
development direction. Each initiative is multi-phase; a merged PR is a checkpoint.

## Phase 1 findings (measured, not assumed)

### F1. Case storage does not scale: every list request loads the whole database

* `cases` table = `(case_id, created_at, payload JSON)`. No column for clinic, owner,
  status, assignee or patient, so nothing can be filtered in SQL.
* `repo.list_cases()` loads and parses **every case of every clinic**. 27 call sites,
  including per-request hot paths: case list, worklist, dashboard, notifications,
  peer-review queue/load, care overview, patient studies, insights, assignment load.
* `GET /notifications` and `GET /cases/worklist` also run `backfill_and_emit_sla_warnings()`
  (full scan + possible writes) on **every** call; the bell polls every 2 minutes per user.
* One DB connection per store behind a global `RLock`: concurrent users are serialized.
* No pagination: `GET /cases` returns every visible case; the SPA keeps them all in
  `CaseStore` and filters client-side.

Benchmark (`backend/scripts/bench_case_store.py`, SQLite, JWT + tenant isolation on,
3 clinics, synthetic data, median of 3):

| request                     | 300 cases | 3 000 cases |
|-----------------------------|----------:|------------:|
| vet `GET /cases`            |   41 ms   |  829 ms (1.1 MB) |
| expert `GET /cases/worklist`|  106 ms   | 1 460 ms |
| vet `GET /notifications`    |   71 ms   |  684 ms (empty body) |
| vet `GET /cases/dashboard`  |  101 ms   | 1 293 ms |
| vet `GET /cases/{id}`       |  2.6 ms   |  2.8 ms |
| owner `GET /clinic/insights`|   99 ms   | 1 249 ms |

Linear in the size of the *whole* database, not the caller's clinic. One mid-size
customer group (10 clinics × 30 studies/day) reaches 100k cases in a year: every page
would take tens of seconds. This is the most important commercial blocker.

### F2. Service layer is a mixin pile; type checking cannot see it

* `CaseService` is assembled from ~8 mixins (`CaseLifecycleMixin`, `CareAlertsMixin`,
  report/analysis applications ...) that use `self._repo`, `self._notify` etc. without
  declaring them. 244 of the 397 baseline mypy errors are `attr-defined` in those files
  (`analysis_application` 71, `report_application` 69, `case_service` 43,
  `case_collaboration` 37, `case_lifecycle` 27).
* Consequence: refactors in the core workflow are unchecked; the ratchet only blocks
  *new* errors.

### F3. Imaging state is not persistent

* Viewer measurements/annotations live in browser state; report figures are captured
  crops. There is no server-side study/series model with saved presentation state
  (window/level, measurements, key images) that a second reader or a later comparison
  can reopen.

### F4. AI pipeline: registry exists, evaluation is offline-only

* `ModelRegistry` + evaluation modules exist (`app/evaluation/*`, `eval/`), but model
  versions are not tied to stored analyses in a queryable way, and specialist feedback
  (approve/revise, peer-review differences, AI-flag decisions) is not fed into a
  regression dataset automatically.

### F5. Tenant isolation is enforced in Python after loading everything

* Correct today (`can_access_owned` on every path, tests), but enforced *after* reading
  all tenants' rows. Moving filters into SQL (F1) must keep the Python check as a second
  gate, never replace it.

## Initiatives (priority order)

1. **Scalable case data layer** (F1, F5) — queryable columns, SQL-side tenant scoping,
   paginated APIs, background SLA sweep, connection model. *Started.*
2. **Typed service core** (F2) — replace mixins' implicit attributes with explicit
   collaborators/protocols; drive the mypy baseline toward zero in the core workflow.
3. **Persistent imaging workspace** (F3) — server-side presentation state (measurements,
   annotations, key images) per study, reopened by second readers and comparisons.
4. **AI evaluation loop** (F4) — model version stamped on every analysis, specialist
   decisions harvested into a regression set, per-version agreement metrics.
5. **Realistic multi-clinic test fixtures + authenticated E2E** — shared seeded dataset
   (3 clinics, staff, patients, longitudinal studies) used by benchmarks, API tests and
   Playwright with auth + isolation on.

## Initiative 1 — Scalable case data layer

| phase | scope | status |
|---|---|---|
| A | Migration 0007: indexed `clinic_id, owner_subject, pet_owner_subject, status, assigned_reviewer, peer_reviewer_open, patient_id, review_due_at, updated_at, care_open` columns on `cases`, backfilled from payload. `CaseQuery` + `query_cases()/count_cases()` in all repositories. Hot read paths use scoped queries; tenant check kept in Python as second gate. SLA sweep limited to open-review cases and throttled to once a minute per process on request paths. | done (PR 1) |
| B | Paginated `GET /cases` and worklist (`limit/offset/sort`, total count header) + frontend server-side paging/filtering for case list and worklist; `CaseStore` stops holding every case. List rows read a light summary projection instead of parsing the ~20 KB payload; dashboard / insights / care overview counters become SQL aggregates. | next |
| C | Postgres connection pool (no global lock on Postgres), SQLite WAL; SLA sweep moved to a periodic background job with leader lock. | planned |
| D | Remaining full scans (payouts, retention, training export, feedback) → streamed/batched queries. | planned |

### Phase A result (same benchmark, same machine)

| request                       | 3 000 before | 3 000 after | 10 000 after |
|-------------------------------|-------------:|------------:|-------------:|
| vet `GET /cases`              |   829 ms |   406 ms | 2 900 ms |
| expert `GET /cases/worklist`  | 1 460 ms |   358 ms | 2 285 ms |
| vet `GET /notifications`      |   684 ms |   2 ms   |   2 ms |
| vet `GET /cases/dashboard`    | 1 293 ms |   362 ms | 2 976 ms |
| expert `GET /peer-review/queue` | 599 ms |   2 ms   |   3 ms |
| owner `GET /clinic/insights`  | 1 249 ms |   521 ms | 2 767 ms |
| owner `GET /care/overview`    |   584 ms |   364 ms | 2 733 ms |

Other clinics' rows are no longer loaded, and the bell poll and peer-review queue are now flat.
What remains is linear in the *caller's own clinic* (here ⅓ of all rows): each visible case's
full payload is parsed to build a list row or a counter. That is phase B: paging, a
summary projection and SQL aggregates.

Tests: `tests/test_case_query.py` covers SQL vs in-memory vs reference parity for every
filter, checks that scoping never hides a case `can_access_owned` allows (and loads nothing
else under isolation), checks the 0007 backfill of pre-existing rows, runs an authenticated
two-clinic flow on the SQLite store, and covers the sweep throttle.

Success measure: at 3 000 (and 30 000) cases the hot requests above stay roughly flat
(target < 100 ms at 30k for scoped lists), with identical results and all tenant tests green.
