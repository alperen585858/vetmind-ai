"""Case column for "the approved report reached the clinic" (vet dashboard, #368).

Additive and backward compatible: one nullable column, "1" when ``report_delivered_at`` is set.
Only approved cases can have a delivered report, so only their payloads are read here.

Revision ID: 0016_case_report_delivered
Revises: 0015_case_model_conflict
Create Date: 2026-12-18
"""

from __future__ import annotations

import json

import sqlalchemy as sa
from alembic import op

revision = "0016_case_report_delivered"
down_revision = "0015_case_model_conflict"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    if "report_delivered" not in {c["name"] for c in sa.inspect(bind).get_columns("cases")}:
        op.add_column("cases", sa.Column("report_delivered", sa.Text(), nullable=True))
    cases = sa.table(
        "cases", sa.column("case_id"), sa.column("status"), sa.column("payload"), sa.column("report_delivered")
    )
    rows = bind.execute(sa.select(cases.c.case_id, cases.c.payload).where(cases.c.status == "approved")).fetchall()
    delivered = []
    for case_id, payload in rows:
        doc = payload if isinstance(payload, dict) else json.loads(payload)
        if doc.get("report_delivered_at"):
            delivered.append(case_id)
    for i in range(0, len(delivered), 500):
        chunk = delivered[i : i + 500]
        bind.execute(sa.update(cases).where(cases.c.case_id.in_(chunk)).values(report_delivered="1"))


def downgrade() -> None:
    with op.batch_alter_table("cases") as batch:
        batch.drop_column("report_delivered")
