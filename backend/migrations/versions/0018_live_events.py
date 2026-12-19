"""Shared live-event table, so several API processes deliver each other's SSE events.

Additive: one new table. Rows live about a minute (each process deletes old ones); only used
when VETMIND_LIVE_EVENT_BUS=db.

Revision ID: 0018_live_events
Revises: 0017_case_questions
Create Date: 2026-12-19
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0018_live_events"
down_revision = "0017_case_questions"
branch_labels = None
depends_on = None


def upgrade() -> None:
    if "live_events" in sa.inspect(op.get_bind()).get_table_names():
        return
    op.create_table(
        "live_events",
        sa.Column("id", sa.Integer(), primary_key=True, autoincrement=True),
        # The process that published it (it delivered to its own streams already).
        sa.Column("origin", sa.Text(), nullable=False),
        # JSON: the subjects to reach and the event (ids and display data only).
        sa.Column("subjects", sa.Text(), nullable=False),
        sa.Column("event", sa.Text(), nullable=False),
        # Unix time (seconds).
        sa.Column("created_at", sa.Float(), nullable=False),
    )
    op.create_index("idx_live_events_created", "live_events", ["created_at"])


def downgrade() -> None:
    op.drop_index("idx_live_events_created", table_name="live_events")
    op.drop_table("live_events")
