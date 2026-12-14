"""Case activity date for cold clinic insights (Initiative 1, D).

``activity_at`` is the latest of: created, report approved, critical result flagged, follow-up
due. Clinic insights read only cases active in the last 90 days plus open reviews and open
care items, instead of the clinic's whole history, when their cache is cold.

Additive and backward compatible: one nullable column and an index; existing rows are filled
from their payload here.

Revision ID: 0012_case_activity
Revises: 0011_job_leases
Create Date: 2026-12-15
"""

from __future__ import annotations

import json
from datetime import date, datetime, timezone

import sqlalchemy as sa
from alembic import op

revision = "0012_case_activity"
down_revision = "0011_job_leases"
branch_labels = None
depends_on = None

INDEX = ("ix_cases_clinic_activity", ["clinic_id", "activity_at"])


def _when(value: object) -> datetime | None:
    if not value:
        return None
    try:
        dt = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    except ValueError:
        return None
    return dt.replace(tzinfo=timezone.utc) if dt.tzinfo is None else dt.astimezone(timezone.utc)


def activity_at(doc: dict) -> str | None:
    """Keep in step with app.services.case_columns.activity_at (kept local: no app imports)."""
    times = [
        _when(doc.get("created_at")),
        _when(doc.get("report_available_at")),
        _when((doc.get("critical_finding") or {}).get("flagged_at")),
    ]
    due = (doc.get("follow_up") or {}).get("due_date")
    if due:
        try:
            d = date.fromisoformat(str(due)[:10])
            times.append(datetime(d.year, d.month, d.day, tzinfo=timezone.utc))
        except ValueError:
            pass
    known = [t for t in times if t is not None]
    return max(known).isoformat() if known else None


def upgrade() -> None:
    bind = op.get_bind()
    if "activity_at" not in {c["name"] for c in sa.inspect(bind).get_columns("cases")}:
        op.add_column("cases", sa.Column("activity_at", sa.Text(), nullable=True))
    if INDEX[0] not in {ix["name"] for ix in sa.inspect(bind).get_indexes("cases")}:
        op.create_index(INDEX[0], "cases", INDEX[1])
    cases = sa.table("cases", sa.column("case_id"), sa.column("payload"), sa.column("activity_at"))
    for case_id, payload in bind.execute(sa.select(cases.c.case_id, cases.c.payload)).fetchall():
        doc = payload if isinstance(payload, dict) else json.loads(payload)
        bind.execute(sa.update(cases).where(cases.c.case_id == case_id).values(activity_at=activity_at(doc)))


def downgrade() -> None:
    op.drop_index(INDEX[0], table_name="cases")
    with op.batch_alter_table("cases") as batch:
        batch.drop_column("activity_at")
