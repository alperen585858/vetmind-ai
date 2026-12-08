"""Case list projection, worklist filter columns and the case_messages side table (Initiative 1, B).

* ``cases``: ``modality``, ``priority``, ``priority_rank``, ``search_text``, ``hidden_for`` so the
  worklist filters, sorts and searches in SQL; ``summary`` + ``summary_version`` hold the list
  row so lists stop parsing the full case document.
* ``peer_completed_at``: finished second reads, for peer-review statistics without a scan.
* ``case_messages``: one row per case message (author, who read it) so unread counters are a
  SQL ``COUNT`` instead of a scan over every case.

Additive and backward compatible: nullable columns, a new table, no data removed. Existing
rows get the filter columns and their messages here; ``summary`` stays NULL and the
repository rebuilds it from the payload the first time the row is listed (it is versioned,
so a later projection change works the same way).

Revision ID: 0008_case_projection
Revises: 0007_case_columns
Create Date: 2026-12-08
"""

from __future__ import annotations

import json
from datetime import datetime

import sqlalchemy as sa
from alembic import op

revision = "0008_case_projection"
down_revision = "0007_case_columns"
branch_labels = None
depends_on = None

TEXT_COLUMNS = ("modality", "priority", "search_text", "hidden_for", "summary", "peer_completed_at")
UPDATED_COLUMNS = (*TEXT_COLUMNS, "review_due_at", "updated_at")
INT_COLUMNS = ("priority_rank", "summary_version")
INDEXES = (
    # Worklist order (priority, oldest first) within a clinic, with and without a status filter.
    ("ix_cases_clinic_rank", ["clinic_id", "priority_rank", "created_at"]),
    ("ix_cases_clinic_status_rank", ["clinic_id", "status", "priority_rank", "created_at"]),
    ("ix_cases_assigned_status", ["assigned_reviewer", "status"]),
    ("ix_cases_owner_created", ["owner_subject", "created_at"]),
    ("ix_cases_clinic_peer_done", ["clinic_id", "peer_completed_at"]),
)
# Keep in step with app.services.case_columns (kept local: migrations must not import the app).
PRIORITY_RANK = {"stat": 0, "urgent": 1, "high": 2, "normal": 3}


def _iso(value: object) -> str | None:
    """Timestamps as the app writes them (``datetime.isoformat``: +00:00, not Z)."""
    if not value:
        return None
    try:
        return datetime.fromisoformat(str(value).replace("Z", "+00:00")).isoformat()
    except ValueError:
        return str(value)


def _values(doc: dict) -> dict:
    priority = doc.get("priority") or "normal"
    hidden = doc.get("hidden_for") or []
    text = " ".join(
        [
            doc.get("case_id") or "",
            doc.get("patient_name") or "",
            doc.get("breed") or "",
            doc.get("referring_clinic") or "",
            doc.get("clinic_id") or "",
        ]
    ).lower()
    peer = doc.get("peer_review") or {}
    return {
        "peer_completed_at": _iso(peer.get("completed_at")),
        # Re-normalise 0007's copies too (it stored the JSON form).
        "review_due_at": _iso(doc.get("review_due_at")),
        "updated_at": _iso(doc.get("updated_at")),
        "modality": doc.get("modality"),
        "priority": priority,
        "priority_rank": PRIORITY_RANK.get(priority, 9),
        "search_text": text,
        "hidden_for": ("|" + "|".join(hidden) + "|") if hidden else None,
    }


def upgrade() -> None:
    bind = op.get_bind()
    have = {c["name"] for c in sa.inspect(bind).get_columns("cases")}
    for name in TEXT_COLUMNS:
        if name not in have:
            op.add_column("cases", sa.Column(name, sa.Text(), nullable=True))
    for name in INT_COLUMNS:
        if name not in have:
            op.add_column("cases", sa.Column(name, sa.Integer(), nullable=True))
    existing = {ix["name"] for ix in sa.inspect(bind).get_indexes("cases")}
    for name, cols in INDEXES:
        if name not in existing:
            op.create_index(name, "cases", cols)

    if "case_messages" not in sa.inspect(bind).get_table_names():
        op.create_table(
            "case_messages",
            sa.Column("case_id", sa.Text(), nullable=False),
            sa.Column("message_id", sa.Text(), nullable=False),
            sa.Column("author_id", sa.Text(), nullable=False),
            sa.Column("read_by", sa.Text(), nullable=False),
            sa.PrimaryKeyConstraint("case_id", "message_id"),
        )

    cases = sa.table(
        "cases", sa.column("case_id"), sa.column("payload"), *(sa.column(c) for c in UPDATED_COLUMNS + INT_COLUMNS)
    )
    messages = sa.table(
        "case_messages", sa.column("case_id"), sa.column("message_id"), sa.column("author_id"), sa.column("read_by")
    )
    rows = bind.execute(sa.select(cases.c.case_id, cases.c.payload)).fetchall()
    for case_id, payload in rows:
        doc = payload if isinstance(payload, dict) else json.loads(payload)
        bind.execute(sa.update(cases).where(cases.c.case_id == case_id).values(**_values(doc)))
        msgs = [
            {
                "case_id": case_id,
                "message_id": m.get("message_id") or f"legacy-{i}",
                "author_id": m.get("author_id") or "",
                "read_by": "|" + "|".join(m.get("read_by") or []) + "|",
            }
            for i, m in enumerate(doc.get("messages") or [])
        ]
        if msgs:
            bind.execute(sa.delete(messages).where(messages.c.case_id == case_id))
            bind.execute(sa.insert(messages), msgs)


def downgrade() -> None:
    op.drop_table("case_messages")
    for name, _cols in INDEXES:
        op.drop_index(name, table_name="cases")
    with op.batch_alter_table("cases") as batch:
        for name in TEXT_COLUMNS + INT_COLUMNS:
            batch.drop_column(name)
