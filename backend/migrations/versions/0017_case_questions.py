"""Case column for questions between the vet and the radiologist (the questions page).

Additive and backward compatible: one nullable column, "open" when a question still waits for
an answer, "done" when every question was answered or closed. Filled from the payload here.

Revision ID: 0017_case_questions
Revises: 0016_case_report_delivered
Create Date: 2026-12-18
"""

from __future__ import annotations

import json

import sqlalchemy as sa
from alembic import op

revision = "0017_case_questions"
down_revision = "0016_case_report_delivered"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    if "questions" not in {c["name"] for c in sa.inspect(bind).get_columns("cases")}:
        op.add_column("cases", sa.Column("questions", sa.Text(), nullable=True))
    cases = sa.table("cases", sa.column("case_id"), sa.column("payload"), sa.column("questions"))
    found: dict[str, list[str]] = {"open": [], "done": []}
    for case_id, payload in bind.execute(sa.select(cases.c.case_id, cases.c.payload)):
        doc = payload if isinstance(payload, dict) else json.loads(payload)
        asked = doc.get("info_requests") or []
        if asked:
            found["open" if any(q.get("status", "OPEN") == "OPEN" for q in asked) else "done"].append(case_id)
    for state, ids in found.items():
        for i in range(0, len(ids), 500):
            bind.execute(sa.update(cases).where(cases.c.case_id.in_(ids[i : i + 500])).values(questions=state))
    # Few cases have a question: the menu count reads only those.
    op.create_index(
        "idx_cases_questions",
        "cases",
        ["questions", "updated_at"],
        if_not_exists=True,
        sqlite_where=sa.text("questions IS NOT NULL"),
        postgresql_where=sa.text("questions IS NOT NULL"),
    )


def downgrade() -> None:
    op.drop_index("idx_cases_questions", table_name="cases", if_exists=True)
    with op.batch_alter_table("cases") as batch:
        batch.drop_column("questions")
