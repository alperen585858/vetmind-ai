"""Questions between the referring vet and the radiologist, over all their cases.

A question lives in its case (``CaseRecord.info_requests``) and is asked, answered and closed
there (``case_collaboration``). This is only the reading side: the questions that concern one
person, so nobody has to open case after case to find them.
"""

from __future__ import annotations

from collections.abc import Callable, Iterable
from datetime import datetime
from typing import Literal, Optional

from fastapi import HTTPException, status
from pydantic import BaseModel, ConfigDict, Field

from app.auth.principal import AuthPrincipal
from app.auth.tenancy import can_access_owned
from app.schemas.case import CaseRecord
from app.schemas.enums import AnatomicalRegion, CaseLifecycleStatus, Modality, Species
from app.schemas.notifications import AppNotification
from app.schemas.workflow import InfoRequest
from app.services.case_columns import CaseQuery, scope_for_principal
from app.services.case_recipients import submitting_vet
from app.services.notification_store import NotificationStore
from app.services.repository import CaseRepository

# Cases whose questions are all answered: the newest that concern the caller are shown, older
# ones stay in their case. Read in pages, at most ANSWERED_SCAN_LIMIT cases, so other people's
# newer cases cannot crowd the caller's own out.
ANSWERED_CASES = 50
ANSWERED_PAGE = 100
ANSWERED_SCAN_LIMIT = 1000
QUESTION_ROLES = frozenset({"vet", "expert"})

QuestionState = Literal["for_me", "waiting", "answered", "closed"]


class QuestionItem(BaseModel):
    model_config = ConfigDict(extra="forbid")

    request_id: str
    case_id: str
    patient_name: str
    species: Species
    modality: Modality
    anatomical_region: AnatomicalRegion
    state: QuestionState
    mine: bool  # the caller asked it
    from_role: str
    from_name: Optional[str] = None
    to_role: str
    body: str
    reply: Optional[str] = None
    created_at: datetime
    answered_at: Optional[datetime] = None
    # The unread notice of this answer: marking it read is how the answer stops being new.
    new_answer_notice: Optional[str] = None


class QuestionOverview(BaseModel):
    """Newest first."""

    model_config = ConfigDict(extra="forbid")

    items: list[QuestionItem] = Field(default_factory=list)


class QuestionCount(BaseModel):
    model_config = ConfigDict(extra="forbid")

    for_me: int
    new_answers: int


def _same(a: str | None, b: str) -> bool:
    return (a or "").strip().lower() == b.strip().lower()


def concerns(case: CaseRecord, question: InfoRequest, principal: AuthPrincipal) -> bool:
    """Asked by the caller, about a case of theirs, or waiting for their role while the case
    has nobody yet (a question to "the radiologist" of an unassigned case reaches all of them)."""
    if _same(question.from_subject, principal.subject):
        return True
    if principal.role == "expert":
        reader = case.assigned_reviewer_id or (case.draft_report.reviewed_by if case.draft_report else None)
        return _same(reader, principal.subject) if reader else question.to_role == "expert"
    owners = submitting_vet(case)
    if owners:
        return any(_same(o, principal.subject) for o in owners)
    return question.to_role == "vet"


def question_state(question: InfoRequest, principal: AuthPrincipal) -> QuestionState:
    if question.status == "ANSWERED":
        return "answered"
    if question.status == "CLOSED":
        return "closed"
    to_me = question.to_role == principal.role and not _same(question.from_subject, principal.subject)
    return "for_me" if to_me else "waiting"


class QuestionInbox:
    def __init__(
        self,
        repo: CaseRepository,
        notices: NotificationStore,
        *,
        tenant_isolation: bool,
        display_name: Callable[[str | None], str | None],
    ) -> None:
        self._repo = repo
        self._notices = notices
        self._isolation = tenant_isolation
        self._display_name = display_name

    def overview(self, *, principal: AuthPrincipal) -> QuestionOverview:
        self._require_role(principal)
        cases = [*self._cases(principal, "open"), *self._answered_cases(principal)]
        notices = {self._request_id(n): n.notification_id for n in self._new_answers(principal)}
        names: dict[str, str | None] = {}

        def name(subject: str) -> str | None:
            if subject not in names:
                names[subject] = self._display_name(subject)
            return names[subject]

        items = [
            QuestionItem(
                request_id=q.request_id,
                case_id=c.case_id,
                patient_name=c.patient_name,
                species=c.species,
                modality=c.modality,
                anatomical_region=c.anatomical_region,
                state=question_state(q, principal),
                mine=_same(q.from_subject, principal.subject),
                from_role=q.from_role,
                from_name=name(q.from_subject),
                to_role=q.to_role,
                body=q.body,
                reply=q.reply,
                created_at=q.created_at,
                answered_at=q.answered_at,
                new_answer_notice=notices.get(q.request_id),
            )
            for c, q in self._questions(cases, principal)
        ]
        items.sort(key=lambda i: i.answered_at or i.created_at, reverse=True)
        return QuestionOverview(items=items)

    def count(self, *, principal: AuthPrincipal) -> QuestionCount:
        """For the menu; reads only cases with an open question."""
        self._require_role(principal)
        open_ones = self._questions(self._cases(principal, "open"), principal)
        return QuestionCount(
            for_me=sum(1 for _, q in open_ones if question_state(q, principal) == "for_me"),
            new_answers=len(self._new_answers(principal)),
        )

    @staticmethod
    def _require_role(principal: AuthPrincipal) -> None:
        if principal.role not in QUESTION_ROLES:
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Not allowed.")

    def _answered_cases(self, principal: AuthPrincipal) -> list[CaseRecord]:
        """Newest answered cases that concern the caller, up to ANSWERED_CASES."""
        found: list[CaseRecord] = []
        offset = 0
        while len(found) < ANSWERED_CASES and offset < ANSWERED_SCAN_LIMIT:
            page = self._cases(principal, "done", limit=ANSWERED_PAGE, offset=offset)
            found += [c for c in page if any(concerns(c, q, principal) for q in c.info_requests)]
            if len(page) < ANSWERED_PAGE:
                break
            offset += ANSWERED_PAGE
        return found[:ANSWERED_CASES]

    def _cases(
        self, principal: AuthPrincipal, state: str, *, limit: int | None = None, offset: int = 0
    ) -> list[CaseRecord]:
        query = CaseQuery(
            scope=scope_for_principal(principal, isolation=self._isolation),
            questions=state,
            exclude_statuses=frozenset({CaseLifecycleStatus.CANCELLED.value}),
            # A case the caller removed from their own lists keeps its questions out of here too.
            not_hidden_for=principal.subject.strip().lower(),
            order="updated_desc",
            limit=limit,
            offset=offset,
        )
        # The SQL scope already matches can_access_owned; keep it as the authoritative gate.
        return [c for c in self._repo.query_cases(query) if can_access_owned(principal, c, isolation=self._isolation)]

    @staticmethod
    def _questions(
        cases: Iterable[CaseRecord], principal: AuthPrincipal
    ) -> list[tuple[CaseRecord, InfoRequest]]:
        return [(c, q) for c in cases for q in c.info_requests if concerns(c, q, principal)]

    def _new_answers(self, principal: AuthPrincipal) -> list[AppNotification]:
        unread = self._notices.list_for(principal.subject, unread_only=True)
        return [n for n in unread if n.kind == "info_request_answered"]

    @staticmethod
    def _request_id(notice: AppNotification) -> str:
        return notice.dedupe_key.rsplit(":", 1)[-1]
