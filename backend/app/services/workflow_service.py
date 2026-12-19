"""Phase 14 role workflows: pets, owner submissions, vet verification, admin users."""

from __future__ import annotations

import re
import threading
from datetime import date, timedelta
from typing import Literal

from fastapi import HTTPException, status

from app.auth.passwords import hash_password, is_password_hash, needs_rehash, password_policy_detail
from app.auth.principal import AuthPrincipal
from app.auth.security import DEMO_USERS, DemoUserRecord, demo_password_hash
from app.clock import utcnow as _now
from app.http_errors import api_error
from app.schemas.workflow import (
    ClinicStaffCreate,
    ClinicStaffStats,
    ClinicStaffUpdate,
    ManagedUser,
    ManagedUserCreate,
    ManagedUserPublic,
    ManagedUserUpdate,
)
from app.services.case_recipients import demo_vet_fallback
from app.services.case_service import CaseService
from app.services.dicom_service import DicomService
from app.services.notification_service import NotificationService
from app.services.workflow_store import WorkflowStore

_EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")

# Roles anyone may sign up for. Vets start inactive (admin assigns a clinic and activates):
# an active vet account sees its clinic's cases, so it must not be self-service.
SelfRegisterRole = Literal["vet", "clinic_owner"]
CLINIC_NAME_MAX = 120
# Roles an admin may assign. ``owner`` is kept in ManagedRole only so legacy rows still load.
ASSIGNABLE_ROLES = frozenset({"vet", "expert", "clinic_owner", "admin"})

# Clinic-scoped staff roles. Several access checks skip the clinic comparison when the
# principal has no clinic_id, so an *active* account in one of these roles must have one.
CLINIC_REQUIRED_ROLES = frozenset({"vet", "expert", "clinic_owner"})


def _assert_user_state_allowed(user: ManagedUser) -> None:
    if user.active and user.role not in ASSIGNABLE_ROLES:
        raise HTTPException(
            status_code=422,
            detail=api_error("role_not_supported", "Pet-owner accounts are no longer supported."),
        )
    if user.active and not user.email_verified:
        raise HTTPException(
            status_code=409,
            detail=api_error(
                "email_not_verified",
                "This user has not verified their email yet. Mark it verified to activate anyway.",
            ),
        )
    if user.active and user.role in CLINIC_REQUIRED_ROLES and not (user.clinic_id or "").strip():
        raise HTTPException(
            status_code=422,
            detail=f"Assign a clinic before activating a '{user.role}' account.",
        )


def _assert_password_allowed(password: str) -> None:
    weak = password_policy_detail(password)
    if weak:
        raise HTTPException(status_code=422, detail=weak)


def new_clinic_id(name: str) -> str:
    """Fresh, unguessable id for a self-registered clinic: ``clinic-<slug>-<random>``."""
    import secrets
    import unicodedata

    ascii_name = unicodedata.normalize("NFKD", name.replace("ı", "i")).encode("ascii", "ignore").decode()
    slug = re.sub(r"[^a-z0-9]+", "-", ascii_name.lower()).strip("-")[:24].strip("-") or "klinik"
    return f"clinic-{slug}-{secrets.token_hex(4)}"


class WorkflowService:
    def __init__(
        self,
        store: WorkflowStore,
        cases: CaseService,
        *,
        dicom: DicomService | None = None,
        notifications: NotificationService | None = None,
        tenant_isolation: bool = False,
        auth_users: dict[str, DemoUserRecord] | None = None,
        demo_accounts: bool = True,
    ) -> None:
        # False (protected mode by default): the shared-password *@demo.local seed accounts
        # are never seeded, never put in the login directory and never recreated.
        self._demo_accounts = demo_accounts
        self._store = store
        self._cases = cases
        self._dicom = dicom
        self._notifications = notifications
        self._tenant_isolation = tenant_isolation
        self._auth_users = (
            auth_users if auth_users is not None else (dict(DEMO_USERS) if demo_accounts else {})
        )
        self._user_write_lock = threading.Lock()
        self._seed_managed_from_demo()
        self._migrate_plaintext_passwords()

    def _seed_managed_from_demo(self) -> None:
        if not self._demo_accounts or self._store.list_users():
            return
        for email, rec in DEMO_USERS.items():
            self._store.save_user(
                ManagedUser(
                    email=email,
                    role=rec.role,  # type: ignore[arg-type]
                    clinic_id=rec.clinic_id,
                    display_name=email.split("@")[0],
                    active=True,
                    password_hash=demo_password_hash(email),
                    created_at=_now(),
                )
            )

    def _migrate_plaintext_passwords(self) -> int:
        """Hash any plaintext password left by rows written before hashing existed."""
        migrated = 0
        for u in self._store.list_users():
            if u.password is None:
                continue
            new_hash = u.password_hash
            if not is_password_hash(new_hash):
                new_hash = (
                    u.password if is_password_hash(u.password) else hash_password(u.password)
                )
            self._store.save_user(u.model_copy(update={"password": None, "password_hash": new_hash}))
            migrated += 1
        return migrated

    @staticmethod
    def _directory_hash(user: ManagedUser) -> str | None:
        if is_password_hash(user.password_hash):
            return user.password_hash
        # Seed rows that were saved without a credential fall back to the demo password.
        return demo_password_hash(user.email)

    def sync_auth_directory(self) -> dict[str, DemoUserRecord]:
        """Rebuild the login directory (hashed credentials only) from stored users."""
        directory: dict[str, DemoUserRecord] = {}
        stored_emails: set[str] = set()
        for u in self._store.list_users():
            email = u.email.lower()
            stored_emails.add(email)
            if not u.active or u.role not in ASSIGNABLE_ROLES:
                continue
            if not self._demo_accounts and email in DEMO_USERS:
                # Seed row left by an earlier demo-mode run on the same database.
                continue
            pwd_hash = self._directory_hash(u)
            if not pwd_hash:
                continue
            directory[email] = DemoUserRecord(pwd_hash, u.role, u.clinic_id, u.token_version)
        # Seed users that were never stored. A stored (e.g. deactivated) seed user is
        # not re-added, so deactivating a demo account really blocks its login.
        for email, rec in DEMO_USERS.items() if self._demo_accounts else ():
            if email not in stored_emails:
                directory[email] = DemoUserRecord(
                    demo_password_hash(email) or "", rec.role, rec.clinic_id
                )
        self._auth_users.clear()
        self._auth_users.update(directory)
        return self._auth_users

    def _notify_one(
        self,
        *,
        recipient: str | None,
        kind: str,
        title: str,
        body: str,
        link_path: str,
        dedupe_key: str,
        case_id: str | None = None,
        submission_id: str | None = None,
        clinic_id: str | None = None,
    ) -> None:
        if self._notifications is None or not recipient:
            return
        self._notifications.notify(
            recipient_subject=recipient,
            kind=kind,  # type: ignore[arg-type]
            title=title,
            body=body,
            link_path=link_path,
            dedupe_key=dedupe_key,
            case_id=case_id,
            submission_id=submission_id,
            clinic_id=clinic_id,
        )

    def _notify_clinic_vets(
        self,
        *,
        clinic_id: str | None,
        kind: str,
        title: str,
        body: str,
        link_path: str,
        dedupe_key: str,
        submission_id: str | None = None,
    ) -> None:
        if self._notifications is None:
            return
        recipients: set[str] = set()
        if self._auth_users:
            for email, rec in self._auth_users.items():
                if rec.role in {"vet", "clinic_owner", "admin"} and (
                    not clinic_id or not rec.clinic_id or rec.clinic_id == clinic_id
                ):
                    recipients.add(email)
        for u in self._store.list_users():
            if u.active and u.role in {"vet", "clinic_owner", "admin"} and (
                not clinic_id or not u.clinic_id or u.clinic_id == clinic_id
            ):
                recipients.add(u.email)
        if not recipients:
            recipients.update(demo_vet_fallback(clinic_id))
        for email in recipients:
            self._notifications.notify(
                recipient_subject=email,
                kind=kind,  # type: ignore[arg-type]
                title=title,
                body=body,
                link_path=link_path,
                dedupe_key=f"{dedupe_key}:{email}",
                submission_id=submission_id,
                clinic_id=clinic_id,
            )

    # --- Admin users / clinic ---

    def list_users(self, *, principal: AuthPrincipal) -> list[ManagedUserPublic]:
        if principal.role not in {"admin", "clinic_owner", "demo", "service"} and principal.via != "disabled":
            raise HTTPException(status_code=403, detail="Not allowed.")
        users = self._store.list_users()
        if principal.role == "clinic_owner" and (principal.via == "jwt" or principal.clinic_id):
            users = [u for u in users if u.clinic_id == principal.clinic_id]
        # Never expose passwords or hashes
        return [u.to_public() for u in users]

    def create_user(self, payload: ManagedUserCreate, *, principal: AuthPrincipal) -> ManagedUserPublic:
        if principal.role not in {"admin", "demo", "service"} and principal.via != "disabled":
            raise HTTPException(status_code=403, detail="Admin only.")
        email = payload.email.strip().lower()
        if not self._demo_accounts and email in DEMO_USERS:
            raise HTTPException(
                status_code=422,
                detail=api_error("demo_email_reserved", "Demo account addresses are disabled in this deployment."),
            )
        _assert_password_allowed(payload.password)
        # An existing (or seed) email is overwritten via the managed store. Bump the
        # token version past the old record so its sessions cannot come back.
        previous = self._store.get_user(email)
        user = ManagedUser(
            token_version=(previous.token_version + 1) if previous else 0,
            email=email,
            role=payload.role,
            clinic_id=(payload.clinic_id or "").strip() or None,
            display_name=payload.display_name or email.split("@")[0],
            active=True,
            password_hash=hash_password(payload.password),
            must_change_password=payload.must_change_password,
            created_at=_now(),
        )
        _assert_user_state_allowed(user)
        self._store.save_user(user)
        self.sync_auth_directory()
        return user.to_public()

    @staticmethod
    def validate_registration(*, email: str, password: str, role: str, clinic_name: str | None = None) -> str:
        """Checks that do not depend on whether the address is registered (issue #41).

        The API runs them before answering; the lookup itself happens after the response.
        Returns the normalized email. A clinic owner signs up a NEW clinic and must name it.
        """
        email = email.strip().lower()
        if not _EMAIL_RE.match(email):
            raise HTTPException(
                status_code=422,
                detail=api_error("invalid_email", "Enter a valid email address."),
            )
        if role not in {"vet", "clinic_owner"}:
            raise HTTPException(
                status_code=422,
                detail=api_error("role_not_self_registerable", "This role cannot be self-registered."),
            )
        if role == "clinic_owner" and not " ".join((clinic_name or "").split()):
            raise HTTPException(
                status_code=422,
                detail=api_error("clinic_name_required", "Enter the name of the clinic you are signing up."),
            )
        _assert_password_allowed(password)
        return email

    def register_user(
        self,
        *,
        email: str,
        password: str,
        role: SelfRegisterRole,
        display_name: str | None = None,
        owner_clinic_id: str | None = None,
        clinic_name: str | None = None,
    ) -> ManagedUser:
        """Public sign-up. A vet joins no clinic until an admin assigns one; a clinic owner gets a
        NEW clinic of their own. Both wait for admin activation (B2B only)."""
        email = self.validate_registration(email=email, password=password, role=role, clinic_name=clinic_name)
        name = (display_name or "").strip() or email.split("@")[0]
        user = ManagedUser(
            email=email,
            role=role,
            # Never let the client pick a clinic: an active clinic member sees its cases. A new
            # clinic's id is made here, so it can never point at an existing clinic.
            clinic_id=new_clinic_id(clinic_name or "") if role == "clinic_owner" else None,
            display_name=name[:80],
            active=False,
            email_verified=False,
            password_hash=hash_password(password),
            created_at=_now(),
        )
        with self._user_write_lock:
            if self._store.get_user(email) is not None or email in DEMO_USERS:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail=api_error("email_exists", "An account with this email already exists."),
                )
            self._store.save_user(user)
            self.sync_auth_directory()
        return user

    def mark_email_verified(self, email: str) -> ManagedUser | None:
        """Issue #41: the emailed link was opened. Returns None if the user is gone."""
        email = email.strip().lower()
        with self._user_write_lock:
            existing = self._store.get_user(email)
            if existing is None:
                return None
            if existing.email_verified:
                return existing
            user = existing.model_copy(
                update={"email_verified": True, "email_verified_at": _now(), "updated_at": _now()}
            )
            self._store.save_user(user)
        return user

    def record_login(self, email: str, password: str) -> None:
        """After a successful login: stamp last_login_at and upgrade an outdated hash.

        The rehash keeps token_version, so it never signs anyone out.
        """
        email = email.strip().lower()
        with self._user_write_lock:
            existing = self._store.get_user(email)
            if existing is None:
                return
            update: dict[str, object] = {"last_login_at": _now()}
            if needs_rehash(existing.password_hash):
                update["password_hash"] = hash_password(password)
                update["password"] = None
            self._store.save_user(existing.model_copy(update=update))
            if "password_hash" in update:
                self.sync_auth_directory()

    def set_password(self, email: str, new_password: str) -> ManagedUser:
        """Self-service password change/reset. Bumps token_version (signs out all sessions)."""
        email = email.strip().lower()
        _assert_password_allowed(new_password)
        with self._user_write_lock:
            existing = self._store.get_user(email)
            if existing is None and self._demo_accounts and email in DEMO_USERS:
                rec = DEMO_USERS[email]
                existing = ManagedUser(
                    email=email,
                    role=rec.role,  # type: ignore[arg-type]
                    clinic_id=rec.clinic_id,
                    display_name=email.split("@")[0],
                    password_hash=demo_password_hash(email),
                )
            if existing is None or not existing.active:
                raise HTTPException(status_code=404, detail="User not found.")
            user = existing.model_copy(
                update={
                    "password": None,
                    "password_hash": hash_password(new_password),
                    "token_version": existing.token_version + 1,
                    "must_change_password": False,
                    "updated_at": _now(),
                }
            )
            self._store.save_user(user)
            self.sync_auth_directory()
        return user

    def password_change_required(self, email: str) -> bool:
        user = self._store.get_user(email.strip().lower())
        return bool(user and user.active and user.must_change_password)

    def update_user(self, email: str, payload: ManagedUserUpdate, *, principal: AuthPrincipal) -> ManagedUserPublic:
        if principal.role not in {"admin", "demo", "service"} and principal.via != "disabled":
            raise HTTPException(status_code=403, detail="Admin only.")
        existing = self._store.get_user(email.lower())
        if not self._demo_accounts and email.lower() in DEMO_USERS:
            raise HTTPException(status_code=404, detail="User not found.")
        if existing is None and email.lower() in DEMO_USERS:
            rec = DEMO_USERS[email.lower()]
            existing = ManagedUser(
                email=email.lower(),
                role=rec.role,  # type: ignore[arg-type]
                clinic_id=rec.clinic_id,
                password_hash=demo_password_hash(email),
                display_name=email.split("@")[0],
            )
        if existing is None:
            raise HTTPException(status_code=404, detail="User not found.")
        data = payload.model_dump(exclude_unset=True)
        new_password = data.pop("password", None)
        if new_password:
            _assert_password_allowed(new_password)
            data["password_hash"] = hash_password(new_password)
            # Sign out every existing session of this user.
            data["token_version"] = existing.token_version + 1
        if "clinic_id" in data:
            data["clinic_id"] = (data["clinic_id"] or "").strip() or None
        if data.pop("email_verified", None) and not existing.email_verified:
            data["email_verified"] = True
            data["email_verified_at"] = _now()
        data["updated_at"] = _now()
        user = existing.model_copy(update=data)
        _assert_user_state_allowed(user)
        self._store.save_user(user)
        self.sync_auth_directory()
        return user.to_public()

    # --- Clinic owner: own clinic's vets and radiologists ---

    @staticmethod
    def owner_clinic(principal: AuthPrincipal) -> str:
        clinic = (principal.clinic_id or "").strip()
        if principal.role != "clinic_owner" or not clinic:
            raise HTTPException(
                status_code=403,
                detail=api_error("clinic_owner_only", "Only a clinic owner can manage clinic staff."),
            )
        return clinic

    def add_clinic_staff(self, payload: ClinicStaffCreate, *, principal: AuthPrincipal) -> ManagedUserPublic:
        """Add a vet or radiologist to the owner's clinic, or re-activate one removed earlier."""
        clinic = self.owner_clinic(principal)
        email = payload.email.strip().lower()
        if not _EMAIL_RE.match(email):
            raise HTTPException(status_code=422, detail=api_error("invalid_email", "Enter a valid email address."))
        name = payload.display_name.strip()
        if len(name) < 2:
            raise HTTPException(status_code=422, detail=api_error("invalid_name", "Enter the person's name."))
        _assert_password_allowed(payload.password)
        with self._user_write_lock:
            existing = self._store.get_user(email)
            reusable = (
                existing is not None
                and not existing.active
                and existing.clinic_id == clinic
                and existing.role in {"vet", "expert"}
            )
            if email in DEMO_USERS or (existing is not None and not reusable):
                raise HTTPException(
                    status_code=409,
                    detail=api_error("email_in_use", "An account with this email already exists."),
                )
            user = ManagedUser(
                token_version=(existing.token_version + 1) if existing else 0,
                email=email,
                role=payload.role,
                clinic_id=clinic,
                display_name=name,
                active=True,
                password_hash=hash_password(payload.password),
                must_change_password=True,
                created_at=existing.created_at if existing and existing.created_at else _now(),
                updated_at=_now(),
            )
            _assert_user_state_allowed(user)
            self._store.save_user(user)
            self.sync_auth_directory()
        return user.to_public()

    def clinic_member(self, email: str, *, principal: AuthPrincipal) -> ManagedUser:
        """Active vet/radiologist of the owner's clinic (404 otherwise; demo seeds are protected)."""
        clinic = self.owner_clinic(principal)
        target = email.strip().lower()
        user = self._store.get_user(target)
        if user is None or user.clinic_id != clinic or user.role not in {"vet", "expert"} or not user.active:
            raise HTTPException(status_code=404, detail="Staff member not found in this clinic.")
        if target in DEMO_USERS:
            raise HTTPException(
                status_code=409,
                detail=api_error("demo_account_protected", "Demo accounts cannot be changed."),
            )
        return user

    def update_clinic_staff(
        self, email: str, payload: ClinicStaffUpdate, *, principal: AuthPrincipal
    ) -> ManagedUserPublic:
        with self._user_write_lock:
            user = self.clinic_member(email, principal=principal)
            data: dict[str, object] = {"updated_at": _now()}
            if payload.display_name is not None:
                name = payload.display_name.strip()
                if len(name) < 2:
                    raise HTTPException(status_code=422, detail=api_error("invalid_name", "Enter the person's name."))
                data["display_name"] = name
            if payload.role is not None and payload.role != user.role:
                data["role"] = payload.role
                # A role change must take effect now, not when old tokens expire.
                data["token_version"] = user.token_version + 1
            if "away_until" in payload.model_fields_set:
                data["away_until"] = self._leave_day(payload.away_until, role=str(data.get("role", user.role)))
            user = user.model_copy(update=data)
            self._store.save_user(user)
            self.sync_auth_directory()
        return user.to_public()

    def own_account(self, principal: AuthPrincipal) -> ManagedUser:
        """The signed-in radiologist's own account: found by who they are, never by a name in the request."""
        user = self._store.get_user(principal.subject.strip().lower())
        if principal.role != "expert" or user is None or not user.active or user.role != "expert":
            raise HTTPException(
                status_code=403, detail=api_error("radiologist_only", "Only a radiologist has a leave of their own.")
            )
        return user

    def set_own_leave(self, last_day: date | None, *, principal: AuthPrincipal) -> ManagedUser:
        with self._user_write_lock:
            user = self.own_account(principal)
            if user.email in DEMO_USERS:
                raise HTTPException(
                    status_code=409, detail=api_error("demo_account_protected", "Demo accounts cannot be changed.")
                )
            user = user.model_copy(
                update={"away_until": self._leave_day(last_day, role=user.role), "updated_at": _now()}
            )
            self._store.save_user(user)
        return user

    @staticmethod
    def _leave_day(last_day: date | None, *, role: str) -> date | None:
        if last_day is None:
            return None
        today = _now().date()
        if role != "expert" or not today <= last_day <= today + timedelta(days=366):
            raise HTTPException(
                status_code=422,
                detail=api_error("invalid_leave", "Leave is for radiologists and ends within a year, not in the past."),
            )
        return last_day

    def staff_display_name(self, email: str) -> str:
        user = self._store.get_user(email.strip().lower())
        if user and user.display_name:
            return user.display_name
        return email.split("@")[0]

    def clinic_radiologists(self, clinic_id: str) -> list[str]:
        return [
            u.email
            for u in self._store.list_users()
            if u.role == "expert" and u.active and u.clinic_id == clinic_id
        ]

    def remove_clinic_staff(self, email: str, *, principal: AuthPrincipal) -> ManagedUserPublic:
        """Take a vet or radiologist off the owner's clinic: the account is deactivated
        (cases and reports keep their author) and every session of it ends."""
        clinic = self.owner_clinic(principal)
        target = email.strip().lower()
        with self._user_write_lock:
            existing = self._store.get_user(target)
            if existing is None or existing.clinic_id != clinic or existing.role not in {"vet", "expert"}:
                raise HTTPException(status_code=404, detail="Staff member not found in this clinic.")
            if target in DEMO_USERS:
                raise HTTPException(
                    status_code=409,
                    detail=api_error("demo_account_protected", "Demo accounts cannot be removed."),
                )
            user = existing.model_copy(
                update={"active": False, "token_version": existing.token_version + 1, "updated_at": _now()}
            )
            self._store.save_user(user)
            self.sync_auth_directory()
        return user.to_public()

    def clinic_stats(self, *, principal: AuthPrincipal) -> ClinicStaffStats:
        if principal.role not in {"clinic_owner", "vet", "admin", "demo", "service"} and principal.via != "disabled":
            raise HTTPException(status_code=403, detail="Not allowed.")
        clinic = principal.clinic_id or "clinic-demo-a"
        cases = self._cases.list_cases(principal=principal)
        staff = self.list_users(principal=principal)
        return ClinicStaffStats(
            clinic_id=clinic,
            case_count=len(cases),
            awaiting_review=sum(1 for c in cases if str(c.status.value if hasattr(c.status, "value") else c.status) == "awaiting_review"),
            approved=sum(1 for c in cases if str(c.status.value if hasattr(c.status, "value") else c.status) == "approved"),
            # Owner submissions were removed (#87, #132); kept at 0 for API compatibility.
            pending_submissions=0,
            staff=staff,
        )
