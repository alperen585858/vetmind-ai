# Protected-demo runbook

Local/classroom default remains **demo** (`VETMIND_AUTH_ENABLED=0`, `VETMIND_DEPLOYMENT_MODE=demo`).  
Quarantine encryption at rest (AES-256-GCM, `VETMIND_ENCRYPTION_AT_REST=aes-gcm` + `VETMIND_BLOB_KEY`, #126) and ClamAV scanning are available; the protected overlay turns both on. Still missing before real PHI: KMS-managed keys and institutional PHI policy.

## Tier A — Auth-on demo (recommended for locked classroom demos)

Enforces JWT/RBAC without the full protected fail-closed matrix.

```bash
export VETMIND_AUTH_ENABLED=1
export VETMIND_DEPLOYMENT_MODE=demo
export VETMIND_JWT_SECRET='replace-with-a-long-random-secret-at-least-32-chars'
# optional local-only escape hatch (never in shared hosting):
# export VETMIND_ALLOW_INSECURE_DEMO=1
export VETMIND_DICOM_IDENTITY_SCRUB=1
export VETMIND_DEMO_SEED=1   # optional synthetic cases on empty store
```

Effects:

- Frontend role-switch disabled (`authMode.roleSwitchAllowed=false`).
- API requires Bearer JWT / API key.
- Seed accounts: `vet@demo.local`, `expert@demo.local`, `owner@demo.local` (and admin seeds per demo credentials) with documented demo passwords.
- Seed accounts stay active in every mode (this runbook and the protected E2E rely on them). Change their passwords (Ayarlar → Şifre değiştir) or deactivate them before real users join.
- Sign-up (`/kayit`) creates **server accounts** (#31): pet owners are active at once, vets wait until an admin assigns a clinic and activates them (Admin → Kullanıcılar). In **protected** mode self-registration defaults **off**; enable with `VETMIND_SELF_REGISTRATION=1` and a non-demo `VETMIND_SELF_REGISTRATION_OWNER_CLINIC` (not `clinic-demo-a`). The protected Playwright harness sets `clinic-e2e` for the #31 password-change test.
- Access tokens last 15 min and are renewed with a rotating refresh token; Ayarlar → Şifre değiştir works only with auth on.
- Password reset links: without `VETMIND_SMTP_HOST`, demo mode writes them to the backend log and protected mode does not deliver them. An admin can also create a link from Admin → Kullanıcılar → Sıfırlama linki.

## Tier B — Full `protected` deployment mode

```bash
export VETMIND_DEPLOYMENT_MODE=protected
export VETMIND_AUTH_ENABLED=1
export VETMIND_JWT_SECRET='replace-with-a-long-random-secret-at-least-32-chars'
export VETMIND_DATABASE_URL='postgresql://vetmind:<own-password>@localhost:5432/vetmind'
export VETMIND_MALWARE_SCANNER=clamav   # daemon: VETMIND_CLAMD_HOST / _PORT / _SOCKET
# Defaults when mode=protected:
#   VETMIND_MALWARE_SCAN_REQUIRED=1
#   VETMIND_DICOM_IDENTITY_SCRUB=1
```

Startup fail-closed (`validate_security_settings`):

- Auth must be on  
- Non-default JWT secret  
- With PostgreSQL: not the public default database password (`vetmind`). An existing database also needs `ALTER USER vetmind PASSWORD '...'`  
- Malware scan required, with `VETMIND_MALWARE_SCANNER=clamav`; uploads fail closed while the ClamAV daemon is unreachable  
- DICOM identity scrub on  

Tier B needs a running ClamAV daemon (the protected compose overlay starts one). Prefer Tier A for product demos.

## Playwright

```bash
E2E_PROTECTED=1 npm run e2e -- e2e/protected.spec.ts
```

## Retention / scrub checklist

- [ ] No real patient PHI in the environment  
- [ ] DICOM identity scrub enabled for shared demos  
- [ ] Audit log path set / writable  
- [ ] Training export uses `verified_only` only  
- [ ] Understand scrub ≠ certified de-ID ([RELEASE_READINESS.md](RELEASE_READINESS.md))  

## Goal B still deferred

OIDC, KMS key management, institutional PHI policy, clinical validation — see [P2_HARDENING_BACKLOG.md](arsiv/P2_HARDENING_BACKLOG.md).

## Related

- [RELEASE_READINESS.md](RELEASE_READINESS.md)  
- [TECHNICAL_DEBT.md](TECHNICAL_DEBT.md) TD-01  
- `backend/app/settings.py` → `validate_security_settings`  
