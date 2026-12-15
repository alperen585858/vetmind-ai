---
paths:
  - "backend/tests/**"
  - "e2e/**"
  - "src/**/*.test.{ts,tsx}"
---
# Tests
- A regression test fails on the old code for the reported reason. `npm run verify` proves it on a `fix/` branch.
- Synthetic data only. No skip, longer timeout or looser assertion to get a pass.
- Backend, one file: `cd backend && .venv/bin/python -m pytest -q tests/test_x.py`. The tests use memory storage and ignore `backend/.env`.
- Browser, one file: `npx playwright test --project=desktop-chrome e2e/x.spec.ts`. Sign-in helpers are in `e2e/helpers/`. A new spec is added to `e2e/app-map.json`. Copy: `e2e/outage-states.spec.ts`.
