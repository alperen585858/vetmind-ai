"""Leases for periodic background jobs (Initiative 1, phase C).

With several API workers (uvicorn --workers N, or several containers) each process used to
run the expert SLA sweep on its own. A lease row lets exactly one of them run a periodic job
per interval: claiming it is a single conditional UPDATE, so it works the same on SQLite and
PostgreSQL and needs no extra service.

Additive: one new table.

Revision ID: 0010_job_leases
Revises: 0009_case_row_version
Create Date: 2026-12-08
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0010_job_leases"
down_revision = "0009_case_row_version"
branch_labels = None
depends_on = None


def upgrade() -> None:
    if "job_leases" in sa.inspect(op.get_bind()).get_table_names():
        return
    op.create_table(
        "job_leases",
        sa.Column("name", sa.Text(), primary_key=True),
        sa.Column("holder", sa.Text(), nullable=False),
        # Unix time (seconds); the lease is free once this has passed.
        sa.Column("expires_at", sa.Float(), nullable=False),
    )


def downgrade() -> None:
    op.drop_table("job_leases")
