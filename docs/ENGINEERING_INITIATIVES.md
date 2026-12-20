# VetMind AI — Major engineering initiatives (2026-12-08)

This replaces the small-ticket backlog in `AUTONOMOUS_PROGRESS.md` (now in `docs/arsiv/`) as the source of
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
   paginated APIs, background SLA sweep, connection model. *Done (phases A–E).*
2. **Typed service core** (F2) — replace mixins' implicit attributes with explicit
   collaborators/protocols; drive the mypy baseline toward zero in the core workflow.
   *Done (#346):* typed host view `app/services/case_host.py`; mypy baseline 4 on 2026-12-20,
   all in `api/auth.py` (sign-in, left for a change of its own).
3. **Persistent imaging workspace** (F3) — server-side presentation state (measurements,
   annotations, key images) per study, reopened by second readers and comparisons.
   *Started (#347):* finished distance, angle, VHS, cord and arrow marks are kept on the case
   (`CaseRecord.viewer_marks`, `/cases/{id}/marks`), per reader, frozen with the approved
   report and shown in the radiologist workspace. *#411:* key images are kept the same way and can
   go into the report as a figure; the comparison screen shows the marks of both studies. Slice,
   zoom and window are remembered in the browser only, per reader, until sign-out.
4. **AI evaluation loop** (F4) — model version stamped on every analysis, specialist
   decisions harvested into a regression set, per-version agreement metrics.
   *Done (#348):* specialist decisions form a regression set; the accuracy check on real
   reference cases waits for data (#130, #183).
5. **Realistic multi-clinic test fixtures + authenticated E2E** — shared seeded dataset
   (3 clinics, staff, patients, longitudinal studies) used by benchmarks, API tests and
   Playwright with auth + isolation on. *Done (#349):* `seed_clinic_world` in
   `app/demo_seed.py`, `tests/test_clinic_isolation.py`, `e2e/clinic-isolation.protected.spec.ts`.

## Initiative 1 — Scalable case data layer

| phase | scope | status |
|---|---|---|
| A | Migration 0007: indexed `clinic_id, owner_subject, pet_owner_subject, status, assigned_reviewer, peer_reviewer_open, patient_id, review_due_at, updated_at, care_open` columns on `cases`, backfilled from payload. `CaseQuery` + `query_cases()/count_cases()` in all repositories. Hot read paths use scoped queries; tenant check kept in Python as second gate. SLA sweep limited to open-review cases and throttled to once a minute per process on request paths. | done (PR 1) |
| B | Migration 0008: list projection (`summary`, versioned, rebuilt lazily for old rows), worklist columns (`modality, priority, priority_rank, search_text, hidden_for, peer_completed_at`), `case_messages` side table for unread counts. Paged `GET /cases` and `/cases/worklist` (`limit/offset/sort`, `X-Total-Count`), all worklist filters and search in SQL, dashboard counters as `GROUP BY`/`COUNT`, care overview bounded to open items + their patients, peer stats on finished second reads only, insights cached 60 s per owner. Multi-term tenant scopes read per term with index order and merged. Frontend store fills page by page (250) with a 5 000-case cap. | done (PR 2) |
| C | Migration 0009 `row_version` on cases: a write that started from an older version is refused (`ConcurrentCaseUpdate`, HTTP 409 `case_conflict`), busy paths (messages, notes, reads, info requests, analysis results, RQ failures) re-read and retry via `mutate_case` / `retry_on_conflict`. Migration 0010 `job_leases`: the SLA sweep runs on a background thread (`app/workers/scheduler.py`, `VETMIND_BACKGROUND_JOBS`) and once per interval across all workers (lease), idempotent. Case store uses a per-thread connection pool (`ConnectionPool`; PostgreSQL `VETMIND_DB_POOL_SIZE`, default 4; SQLite stays one connection) instead of one connection behind a process lock; half-finished transactions are rolled back on release. | done (PR 3) |
| D | Remaining full scans (payouts, retention, training export, feedback, style examples, demo seed) → streamed/batched queries; insights computed from bounded windows instead of the clinic history. | done (#342; see the two phase D results) |
| E | Frontend: case list filters, counts and CSV export on the server; worklist screens use pages. | done (#343, #368; see phase E result) |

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

### Phase B result

Benchmark v2 (`scripts/bench_case_store.py`): in-process app, JWT + tenant isolation on, 4
clinics, synthetic data, p50/p95/p99 over 20 runs, case-table SQL statements per request,
peak Python allocation per request, and a 10 s concurrent mixed workload (6 users: vets,
radiologists and an owner of two clinics; ~15 % writes = case messages; reads = the pages
the current UI requests). This machine had < 300 MB free disk, so the large scales use the
`compact` payload (cases without a stored analysis, ~2 KB) — the list paths no longer read
the payload, the detail request does.

| request (single user, p50 / p95 ms) | 1 000 full, before B | 1 000 full | 5 000 compact |
|---|---:|---:|---:|
| vet `GET /cases?limit=50` | 90 / 101 (no paging) | 3.7 / 3.9 | 6.2 / 7.1 |
| vet `GET /cases?limit=50&offset=500` | — | 3.9 / 4.4 | 7.8 / 8.8 |
| vet `GET /cases/dashboard` | 87 / 168 | 3.8 / 4.9 | 7.9 / 13.8 |
| expert `GET /cases/worklist?limit=50` | 86 / 115 (no paging) | 3.5 / 3.7 | 4.1 / 4.9 |
| expert worklist search `q=` | — | 3.6 / 4.1 | 5.0 / 5.4 |
| owner `GET /care/overview` | 58 / 121 | 1.7 / 1.8 | 3.1 / 4.1 |
| owner `GET /clinic/insights` uncached | 124 / 131 | — | 26.5 / 78.1 |
| vet `GET /cases` (whole list, legacy) | 84 / 118 | 6.6 / 7.3 | 25.5 / 66.6 |

Concurrent mixed workload (6 users):

| | 1 000 full, before B | 1 000 full | 5 000 compact |
|---|---:|---:|---:|
| throughput | 27 req/s (4 users) | 345 req/s | 305 req/s |
| page requests p50 / p95 | 165 / 310 ms | 21–25 / 28–37 ms | 26–31 / 38–48 ms |
| message write p50 / p95 | 213 / 397 ms | 27 / 58 ms | 32 / 64 ms |
| errors | 0 | 0 | 0 |

Allocation per paged request is ~0.5 MB regardless of clinic size (was ~31 MB at 1 000).

Remaining bottlenecks (measured): (1) one process-wide lock and one connection per store
serialise every query — concurrency is CPU/GIL-bound in one process and cannot use a second
worker safely on SQLite yet (phase C); (2) `COUNT` for `X-Total-Count` is linear in the
clinic's rows (fine at 5k, ~10× at 50k) — candidates: covering index or count only on the
first page; (3) insights still read the clinic history when the cache is cold (phase D, done below);
(4) the SLA sweep runs inside a request once a minute (phase C).

### Phase C result

Lost updates were a real bug, not only a scaling issue: every case write was "read the JSON
document, change it, write it back", so two requests on the same case at once silently dropped
one change. Measured with 6 users posting 90 messages to one case at once: **46 stored before,
90/90 after**, 0 errors. A write that cannot be retried safely now answers 409 with a plain
message ("Bu vaka siz çalışırken başka biri tarafından değiştirildi…") instead of overwriting.

The SLA sweep no longer runs inside user requests; with several API workers only one runs it
per interval (lease row, one conditional UPDATE, same on SQLite and PostgreSQL). A failing run
is logged and retried on the next tick.

Tests: `tests/test_case_concurrency.py` (outdated write refused, concurrent messages/notes/
reads all kept, message during an analysis result kept, 409 path, pool per thread, rollback of
a half-finished write) and `tests/test_background_jobs.py` (one lease holder, 8 simultaneous
claimants → exactly one winner, two workers → one sweep, scheduler lifecycle and failure
recovery); both run on SQLite and PostgreSQL in CI.

Still open after C: SQLite remains single-writer (WAL is avoided for filesystem portability);
`X-Total-Count` is linear in clinic size; cold insights read clinic history (phase D);
benchmarks at 50k/100k cases need more free disk than this machine has (~140 MB).

### Phase D result

Cold clinic insights no longer read the clinic's whole history. Migration 0012 adds an indexed
`activity_at` column: the latest of created, report approved, critical result flagged and
follow-up due. With an empty cache the insights read only (a) cases active in the last 90 days
(their longest window), (b) cases under review, (c) care-open cases, and (d) the later
studies of those follow-ups, bounded per patient by that patient's oldest plan (a control
study is always sent after its plan). Insights built this way equal the ones built from every
visible case: `tests/test_insights_cold.py` checks this on random three-year histories (memory
and SQLite) and checks that the settled past is never loaded.

Benchmark (`scripts/bench_case_store.py`, compact payload, cases spread over one year,
approvals a few hours after sending), owner `GET /clinic/insights` with a cold cache:

| | 5 000, before | 5 000, after | 20 000, before | 20 000, after |
|---|---:|---:|---:|---:|
| p50 / p95 ms | 25 / 61 | 14 / 15 | 133 / 604 | 60 / 183 |
| peak allocation | 10.2 MB | 3.3 MB | 40.7 MB | 12.9 MB |

The gain grows with the length of the history. Limit: a follow-up that was done by a later
study (not dismissed) stays care-open in the column, so that patient's studies since the plan
are still read; storing "done" on the plan would remove that.

Tests: `tests/test_case_query.py` (189 incl. Postgres) checks SQL vs in-memory vs reference
for every filter, sort order, multi-term paged scope and both aggregates; the 0007 + 0008
backfill and lazy projection rebuild; the authenticated two-clinic API flow incl. paging,
`X-Total-Count` and search isolation; the insights cache.

### Phase D result: admin and report paths (#342)

No admin or report path reads the whole case table any more (`list_cases()` is left only in
the demo seed tools, a one-off backfill and the offline scripts `gold_set_export.py` and
`lesson_eval.py`):

* model review summary: runs and decisions come from two bulk reads of the jobs table,
  without any case document (was one read per case, twice);
* clinic architecture screen: one `GROUP BY` for the counts and one page of the most recently
  updated cases (new `updated_desc` order);
* radiologist payout sync: approved case ids from list rows, minus those already in the
  ledger; only missing cases are loaded;
* analysis recovery at startup: only open jobs (queued, running, cancel requested), filtered
  on the job status in SQL; a case approved or rejected during a re-analysis still gets its
  job closed;
* feedback summaries and exports, retention plan and apply, training export: read with
  `iter_cases`, which takes the matching ids from list rows and loads 500 documents at a time
  (the training export within the caller's scope).

`tests/test_no_full_case_scans.py` runs every path on a store whose `list_cases()` raises and
compares each result with the old full-list computation; the training export is checked from
a second clinic's radiologist.

Benchmark (`scripts/bench_case_store.py`, full payload, SQLite, admin single-user p50 and
peak allocation per request):

| | 2 000, before | 2 000, after | 10 000, before | 10 000, after |
|---|---:|---:|---:|---:|
| `GET /models/review-summary` | 1 125 ms | 6 ms | 6 175 ms | 5 ms |
| `GET /admin/architecture` | 1 051 ms | 109 ms | 5 537 ms | 484 ms |
| `GET /admin/radiologist-payouts` | 1 125 ms | 53 ms | 5 879 ms | 288 ms |
| `GET /llm/feedback`, warning feedback, retention plan | ~1.1 s | ~1.2 s | ~5.6 s | ~6.4 s |
| peak allocation, paged paths | 315 MB | 119 MB | 1 573 MB | 119 MB |

The paged paths still read every case they summarise, so their time stays linear (about 15 %
slower at 10 000 than one big read), but memory no longer grows with the table.

### Phase E result: case list on the server (#343)

The case list screen no longer filters, counts or exports in the browser. `GET /cases` takes
the list filters (`status` / `exclude_status`, `overdue`, `modality`, `species` — migration
0013 adds the column — `priority`, `assigned_to`, `submitted_by`, `q`), `GET /cases/counts`
gives the cards over every visible case, and `GET /cases/export.csv` streams the matching
cases (tenant-scoped, formula-safe, Turkish or English labels). The screen loads one page of
50 and asks for more on request; a failed request keeps the error and a retry on screen.

`tests/test_case_list_server.py` compares every filter, the counts and the CSV with the list
rules over 10 000 cases of one clinic; another clinic's cases never appear.

Measured with that world (SQLite, Windows laptop, p50 through the API):

| | 10 000 cases |
|---|---:|
| list screen before: store fill, 20 pages of 250 (5 000 cap) | 4 700 ms |
| first page of 50, no filter / overdue / search | 327 / 352 / 515 ms |
| `GET /cases/counts` | 688 ms |
| `GET /cases/export.csv`, ~9 000 rows | 7 318 ms |

Since #368 the shared frontend store no longer fills at sign-in: it keeps only the cases the
session opened, created or changed, and the worklist, dashboards and team pages page and
count on the server.

Success measure: at 3 000 (and 30 000) cases the hot requests above stay roughly flat
(target < 100 ms at 30k for scoped lists), with identical results and all tenant tests green.
