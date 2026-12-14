"""Optimistic concurrency for cases (Initiative 1, phase C).

Every case write was "read the JSON document, change it in Python, write it back". Two
requests doing that at the same time silently lost one of the changes (measured: 6 users
posting 90 messages to one case at once kept 46). ``row_version`` lets the repository refuse a
write that started from an older version; busy paths re-read and retry.

Additive: one column, default 0 for existing rows.

Revision ID: 0010_case_row_version
Revises: 0009_ingestion_columns
Create Date: 2026-12-08
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0010_case_row_version"
down_revision = "0009_ingestion_columns"
branch_labels = None
depends_on = None


def upgrade() -> None:
    have = {c["name"] for c in sa.inspect(op.get_bind()).get_columns("cases")}
    if "row_version" not in have:
        op.add_column("cases", sa.Column("row_version", sa.Integer(), nullable=False, server_default="0"))


def downgrade() -> None:
    with op.batch_alter_table("cases") as batch:
        batch.drop_column("row_version")
