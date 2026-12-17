"""Case column for the worklist filter "the models disagree".

Additive and backward compatible: one nullable column. Existing rows stay NULL (not worked out):
the rule reads the stored model outputs, so the app fills in the waiting cases when it starts
(``AnalysisApplicationService.fill_model_conflicts``). A case without an analysis gets "0".

Revision ID: 0015_case_model_conflict
Revises: 0014_case_region_search
Create Date: 2026-12-17
"""

from __future__ import annotations

import json

import sqlalchemy as sa
from alembic import op

revision = "0015_case_model_conflict"
down_revision = "0014_case_region_search"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    if "model_conflict" not in {c["name"] for c in sa.inspect(bind).get_columns("cases")}:
        op.add_column("cases", sa.Column("model_conflict", sa.Text(), nullable=True))
    cases = sa.table("cases", sa.column("case_id"), sa.column("payload"), sa.column("model_conflict"))
    for case_id, payload in bind.execute(sa.select(cases.c.case_id, cases.c.payload)).fetchall():
        doc = payload if isinstance(payload, dict) else json.loads(payload)
        if not doc.get("latest_job_id"):
            bind.execute(sa.update(cases).where(cases.c.case_id == case_id).values(model_conflict="0"))


def downgrade() -> None:
    with op.batch_alter_table("cases") as batch:
        batch.drop_column("model_conflict")
