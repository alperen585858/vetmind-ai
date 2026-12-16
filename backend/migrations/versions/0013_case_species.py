"""Case species column for the server-side case list filter (#343).

Additive and backward compatible: one nullable column; existing rows are filled from their
payload here.

Revision ID: 0013_case_species
Revises: 0012_case_activity
Create Date: 2026-12-17
"""

from __future__ import annotations

import json

import sqlalchemy as sa
from alembic import op

revision = "0013_case_species"
down_revision = "0012_case_activity"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    if "species" not in {c["name"] for c in sa.inspect(bind).get_columns("cases")}:
        op.add_column("cases", sa.Column("species", sa.Text(), nullable=True))
    cases = sa.table("cases", sa.column("case_id"), sa.column("payload"), sa.column("species"))
    for case_id, payload in bind.execute(sa.select(cases.c.case_id, cases.c.payload)).fetchall():
        doc = payload if isinstance(payload, dict) else json.loads(payload)
        species = doc.get("species") or None
        bind.execute(sa.update(cases).where(cases.c.case_id == case_id).values(species=species))


def downgrade() -> None:
    with op.batch_alter_table("cases") as batch:
        batch.drop_column("species")
