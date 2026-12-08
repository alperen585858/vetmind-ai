"""Queryable case columns (Initiative 1, phase A).

Until now ``cases`` was ``(case_id, created_at, payload)`` and every list request loaded and
parsed every case of every clinic. These columns mirror fields of the JSON payload so lists
can be filtered and scoped in SQL. The payload stays the source of truth: the repository
rewrites the columns on every save, and this migration fills them for existing rows.

Additive and backward compatible (nullable columns, no data removed).

Revision ID: 0007_case_columns
Revises: 0006_rag_pgvector
Create Date: 2026-12-08
"""

from __future__ import annotations

import json

import sqlalchemy as sa
from alembic import op

revision = "0007_case_columns"
down_revision = "0006_rag_pgvector"
branch_labels = None
depends_on = None

# Keep in step with app.services.case_columns.case_columns().
COLUMNS = (
    "clinic_id",
    "owner_subject",
    "pet_owner_subject",
    "status",
    "assigned_reviewer",
    "peer_reviewer_open",
    "patient_id",
    "review_due_at",
    "updated_at",
    "care_open",
)
INDEXES = (
    ("ix_cases_clinic_created", ["clinic_id", "created_at"]),
    ("ix_cases_owner_subject", ["owner_subject"]),
    ("ix_cases_pet_owner_subject", ["pet_owner_subject"]),
    ("ix_cases_status", ["status"]),
    ("ix_cases_assigned_reviewer", ["assigned_reviewer"]),
    ("ix_cases_peer_reviewer_open", ["peer_reviewer_open"]),
    ("ix_cases_patient_id", ["patient_id"]),
    ("ix_cases_review_due_at", ["review_due_at"]),
    ("ix_cases_care_open", ["care_open"]),
)


def _lower(value: object) -> str | None:
    text = str(value).strip().lower() if value else ""
    return text or None


def _care_open(doc: dict) -> str | None:
    if doc.get("status") != "approved":
        return None
    cf = doc.get("critical_finding") or {}
    if cf and not cf.get("acknowledged_at"):
        return "1"
    plan = doc.get("follow_up") or {}
    return "1" if plan and not plan.get("dismissed_at") else None


def _values(doc: dict) -> dict:
    """Same mapping as app.services.case_columns (kept local: migrations must not import the app)."""
    peer = doc.get("peer_review") or {}
    return {
        "clinic_id": doc.get("clinic_id"),
        "owner_subject": doc.get("owner_subject"),
        "pet_owner_subject": doc.get("pet_owner_subject"),
        "status": doc.get("status"),
        "assigned_reviewer": _lower(doc.get("assigned_reviewer_id")),
        "peer_reviewer_open": _lower(peer.get("reviewer_id")) if peer and not peer.get("completed_at") else None,
        "patient_id": doc.get("patient_id"),
        "review_due_at": doc.get("review_due_at"),
        "updated_at": doc.get("updated_at"),
        "care_open": _care_open(doc),
    }


def upgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    have = {c["name"] for c in inspector.get_columns("cases")}
    for name in COLUMNS:
        if name not in have:
            op.add_column("cases", sa.Column(name, sa.Text(), nullable=True))
    existing = {ix["name"] for ix in sa.inspect(bind).get_indexes("cases")}
    for name, cols in INDEXES:
        if name not in existing:
            op.create_index(name, "cases", cols)

    cases = sa.table("cases", sa.column("case_id"), sa.column("payload"), *(sa.column(c) for c in COLUMNS))
    rows = bind.execute(sa.select(cases.c.case_id, cases.c.payload)).fetchall()
    for case_id, payload in rows:
        doc = payload if isinstance(payload, dict) else json.loads(payload)
        bind.execute(sa.update(cases).where(cases.c.case_id == case_id).values(**_values(doc)))


def downgrade() -> None:
    for name, _cols in INDEXES:
        op.drop_index(name, table_name="cases")
    with op.batch_alter_table("cases") as batch:
        for name in COLUMNS:
            batch.drop_column(name)
