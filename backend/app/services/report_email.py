"""Report-ready email to the submitting veterinarian (issue #90).

When a radiologist approves a report, the vet who opened the case gets one email that the
report is ready, with a link into VetMind. Rules:

- Only the vet who submitted the case (``case.owner_subject``) is emailed. Pet owners are
  never emailed (B2B).
- The link opens the report page inside the app, so the normal sign-in and case-access
  checks apply. No PDF or health data is attached.
- One email per approved report version: a repeated call for the same version is a no-op.
- SMTP failures are retried a few times, then recorded on the case. They never undo or
  block the approval.
- Logs carry the case id and outcome, never the recipient address or the patient name.
"""

from __future__ import annotations

import logging
import re
import time
from typing import Callable

from app.auth.mailer import OutgoingMail
from app.schemas.case import CaseRecord
from app.services.activity import append_activity

log = logging.getLogger(__name__)

_EMAIL_RE = re.compile(r"^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$")

MAX_ATTEMPTS = 3
RETRY_BACKOFF_S = (0.2, 0.5)

SUBJECT = "VetMind AI — Radyoloji Raporunuz Hazır"


def report_link(public_base_url: str, case_id: str) -> str:
    return f"{public_base_url.rstrip('/')}/raporlar/{case_id}"


def build_vet_report_email(*, to: str, link: str) -> OutgoingMail:
    body = (
        "Merhaba,\n\n"
        "Göndermiş olduğunuz radyoloji vakasının raporu uzman radyolog tarafından onaylanmıştır.\n\n"
        "Raporu görüntülemek veya PDF olarak indirmek için VetMind AI hesabınıza giriş yapabilirsiniz.\n\n"
        f"Raporu Görüntüle: {link}\n\n"
        "VetMind AI\n\n"
        "---\n"
        "Bu e-posta otomatik olarak gönderilmiştir. Bağlantı yalnızca bu vakaya erişim yetkisi "
        "olan hesaplarla açılır; e-postada rapor veya sağlık verisi eki bulunmaz.\n"
    )
    return OutgoingMail(to=to, subject=SUBJECT, body=body)


def submitting_vet_email(case: CaseRecord) -> str | None:
    subject = (case.owner_subject or "").strip().lower()
    if not subject or not _EMAIL_RE.match(subject):
        return None
    return subject


def wants_report_notice(user_settings: object | None, subject: str, *, email: bool) -> bool:
    """The user's saved switches: report-ready alerts, and for email also email notifications.

    Unsaved settings mean the defaults (on). Critical-finding emails never ask this.
    """
    lookup = getattr(user_settings, "get_stored", None)
    stored = lookup(subject) if lookup is not None and subject else None
    if stored is None:
        return True
    return bool(stored.report_ready_alerts) and (not email or bool(stored.email_notifications))


def deliver_vet_report_email(
    case: CaseRecord,
    *,
    report_version: int,
    mailer: object | None,
    smtp_configured: bool,
    public_base_url: str,
    sleep: Callable[[float], None] = time.sleep,
    user_settings: object | None = None,
) -> str:
    """Email the submitting vet once per approved version. Returns the delivery status."""
    if report_version in case.vet_email_sent_versions:
        return case.vet_email_delivery_status or "sent"

    to = submitting_vet_email(case)
    if to is not None and not wants_report_notice(user_settings, to, email=True):
        case.vet_email_delivery_status = "skipped_user_opt_out"
        case.vet_email_delivery_detail = "The vet turned report emails off in Settings."
        return case.vet_email_delivery_status
    if to is None:
        case.vet_email_delivery_status = "skipped_no_recipient"
        case.vet_email_delivery_detail = "Case has no submitting vet account with an email address."
        log.info("report email skipped (no recipient) case=%s v%s", case.case_id, report_version)
        return case.vet_email_delivery_status
    if mailer is None:
        case.vet_email_delivery_status = "not_configured"
        case.vet_email_delivery_detail = "Mailer is not configured."
        return case.vet_email_delivery_status

    mail = build_vet_report_email(to=to, link=report_link(public_base_url, case.case_id))

    if not smtp_configured:
        # Demo/dev: the log mailer keeps the message in its outbox (and the dev log) so the
        # flow can be checked, but nothing leaves the machine.
        mailer.send(mail)  # type: ignore[attr-defined]
        case.vet_email_delivery_status = "not_configured"
        case.vet_email_delivery_detail = "SMTP is not configured (VETMIND_SMTP_HOST); email was not delivered."
        case.vet_email_sent_versions = [*case.vet_email_sent_versions, report_version]
        log.warning("report email not delivered (no SMTP) case=%s v%s", case.case_id, report_version)
        return case.vet_email_delivery_status

    last_error = ""
    for attempt in range(1, MAX_ATTEMPTS + 1):
        case.vet_email_delivery_attempts += 1
        try:
            mailer.send(mail, raise_on_error=True)  # type: ignore[attr-defined]
        except Exception as exc:  # noqa: BLE001 — retry, then record; approval stands
            last_error = type(exc).__name__
            log.warning(
                "report email attempt %s/%s failed case=%s v%s: %s",
                attempt,
                MAX_ATTEMPTS,
                case.case_id,
                report_version,
                last_error,
            )
            if attempt < MAX_ATTEMPTS:
                sleep(RETRY_BACKOFF_S[min(attempt - 1, len(RETRY_BACKOFF_S) - 1)])
            continue
        case.vet_email_delivery_status = "sent"
        case.vet_email_delivery_detail = f"Report-ready email sent (v{report_version})."
        case.vet_email_sent_versions = [*case.vet_email_sent_versions, report_version]
        append_activity(case, kind="vet_report_email_sent", actor_subject="system", detail=f"v{report_version}")
        log.info("report email sent case=%s v%s", case.case_id, report_version)
        return case.vet_email_delivery_status

    case.vet_email_delivery_status = "failed"
    case.vet_email_delivery_detail = f"Email could not be sent after {MAX_ATTEMPTS} attempts ({last_error})."
    log.error("report email failed case=%s v%s after %s attempts", case.case_id, report_version, MAX_ATTEMPTS)
    return case.vet_email_delivery_status


CRITICAL_SUBJECT = "VetMind AI — Acil: radyolog kritik bulgu bildirdi"


def build_critical_email(*, to: str, link: str) -> OutgoingMail:
    body = (
        "Merhaba,\n\n"
        "Gönderdiğiniz bir vakada radyolog acil değerlendirme gerektiren bir bulgu bildirdi.\n\n"
        "Lütfen vakayı VetMind AI'da açıp bulguyu okuduğunuzu onaylayın. Bir saat içinde "
        "onaylanmazsa klinik yöneticinize de bildirim gider.\n\n"
        f"Vakayı Aç: {link}\n\n"
        "VetMind AI\n\n"
        "---\n"
        "Bu e-posta otomatik olarak gönderilmiştir. Bağlantı yalnızca bu vakaya erişim yetkisi "
        "olan hesaplarla açılır; e-postada hasta veya sağlık verisi bulunmaz.\n"
    )
    return OutgoingMail(to=to, subject=CRITICAL_SUBJECT, body=body)


def deliver_critical_email(
    case: CaseRecord, *, mailer: object | None, smtp_configured: bool, public_base_url: str
) -> str:
    """One email to the submitting vet when a critical finding is flagged. Never blocks approval."""
    to = submitting_vet_email(case)
    if to is None or mailer is None:
        return "skipped"
    link = f"{public_base_url.rstrip('/')}/vakalar/{case.case_id}"
    mail = build_critical_email(to=to, link=link)
    if not smtp_configured:
        mailer.send(mail)  # type: ignore[attr-defined]  # dev log mailer keeps it in the outbox
        log.warning("critical email not delivered (no SMTP) case=%s", case.case_id)
        return "not_configured"
    try:
        mailer.send(mail, raise_on_error=True)  # type: ignore[attr-defined]
    except Exception as exc:  # noqa: BLE001 — the in-app notice and escalation still stand
        log.warning("critical email failed case=%s: %s", case.case_id, type(exc).__name__)
        return "failed"
    append_activity(case, kind="critical_email_sent", actor_subject="system")
    log.info("critical email sent case=%s", case.case_id)
    return "sent"


WITHDRAWN_SUBJECT = "VetMind AI — Acil işareti geri çekildi"


def deliver_critical_withdrawn_email(
    case: CaseRecord, *, mailer: object | None, smtp_configured: bool, public_base_url: str
) -> str:
    """Tells the submitting vet that the urgent flag they were emailed about was taken back."""
    to = submitting_vet_email(case)
    if to is None or mailer is None:
        return "skipped"
    body = (
        "Merhaba,\n\n"
        "Gönderdiğiniz bir vakada radyoloğun verdiği acil işareti geri çekildi.\n\n"
        "Gerekçeyi ve raporun güncel halini VetMind AI'da vakayı açarak görebilirsiniz.\n\n"
        f"Vakayı Aç: {public_base_url.rstrip('/')}/vakalar/{case.case_id}\n\n"
        "VetMind AI\n\n"
        "---\n"
        "Bu e-posta otomatik olarak gönderilmiştir. Bağlantı yalnızca bu vakaya erişim yetkisi "
        "olan hesaplarla açılır; e-postada hasta veya sağlık verisi bulunmaz.\n"
    )
    mail = OutgoingMail(to=to, subject=WITHDRAWN_SUBJECT, body=body)
    if not smtp_configured:
        mailer.send(mail)  # type: ignore[attr-defined]  # dev log mailer keeps it in the outbox
        return "not_configured"
    try:
        mailer.send(mail, raise_on_error=True)  # type: ignore[attr-defined]
    except Exception as exc:  # noqa: BLE001 — the in-app notice still stands
        log.warning("critical withdrawal email failed case=%s: %s", case.case_id, type(exc).__name__)
        return "failed"
    return "sent"
