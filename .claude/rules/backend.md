---
paths:
  - "backend/app/**/*.py"
---
# Backend
- Every read or write of case data goes through the clinic scope in `backend/app/auth/tenancy.py`, also in lists, counts, exports and background jobs. Test with a second clinic's user.
- Routers stay thin; the work is in `backend/app/services/`, wired in `backend/app/container.py`. Copy: `backend/app/services/care_alerts.py` with `backend/tests/test_care_alerts.py`.
- Raise errors with `api_error(code, message)` from `backend/app/http_errors.py`, so the screen can translate the code.
- Only a specialist approves a report. An approved version never changes; a correction is a new version.
- No patient or owner names, notes or file paths in logs or error texts.
- A new setting: `backend/app/settings.py` and `backend/.env.example`. A new endpoint: README §12 or its feature's document.
- A schema change is an Alembic migration in `backend/migrations/versions/` that keeps old rows readable.
