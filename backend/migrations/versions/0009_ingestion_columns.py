"""Queryable DICOM ingestion columns (PACS inbox, study merging, retention).

``ingestions`` was ``(ingest_id, created_at, payload)``: the PACS inbox and STOW-RS part
merging read the newest 500 rows of every clinic and filtered them in Python, so a clinic's
waiting study could drop out of its inbox, and retention could not find old unconfirmed
uploads without a scan. These columns mirror the payload (the source of truth; the
repository rewrites them on every save) and this migration fills them for existing rows.

* ``state``: ``pending`` | ``accepted`` | ``dismissed``
* ``touched_at``: last time a part arrived (PACS) or the upload time

Additive and backward compatible (nullable columns, no data removed).

Revision ID: 0009_ingestion_columns
Revises: 0008_case_projection
Create Date: 2026-12-08
"""

from __future__ import annotations

import json
from datetime import datetime

import sqlalchemy as sa
from alembic import op

revision = "0009_ingestion_columns"
down_revision = "0008_case_projection"
branch_labels = None
depends_on = None

# Keep in step with app.services.ingestion_columns.ingestion_columns().
COLUMNS = ("source", "state", "clinic_id", "owner_subject", "study_uid", "case_id", "touched_at")
INDEXES = (
    ("ix_ingestions_source_state_clinic", ["source", "state", "clinic_id"]),
    ("ix_ingestions_study_uid", ["study_uid"]),
    ("ix_ingestions_state_touched", ["state", "touched_at"]),
)


def _iso(value: object) -> str | None:
    if not value:
        return None
    try:
        return datetime.fromisoformat(str(value).replace("Z", "+00:00")).isoformat()
    except ValueError:
        return str(value)


def _values(doc: dict) -> dict:
    if doc.get("accepted"):
        state = "accepted"
    elif doc.get("dismissed"):
        state = "dismissed"
    else:
        state = "pending"
    study = doc.get("study") or {}
    return {
        "source": doc.get("source") or "upload",
        "state": state,
        "clinic_id": doc.get("clinic_id"),
        "owner_subject": doc.get("owner_subject"),
        "study_uid": study.get("study_instance_uid") or None,
        "case_id": doc.get("case_id"),
        "touched_at": _iso(doc.get("last_received_at") or doc.get("created_at")),
    }


def upgrade() -> None:
    bind = op.get_bind()
    have = {c["name"] for c in sa.inspect(bind).get_columns("ingestions")}
    for name in COLUMNS:
        if name not in have:
            op.add_column("ingestions", sa.Column(name, sa.Text(), nullable=True))
    existing = {ix["name"] for ix in sa.inspect(bind).get_indexes("ingestions")}
    for name, cols in INDEXES:
        if name not in existing:
            op.create_index(name, "ingestions", cols)

    table = sa.table("ingestions", sa.column("ingest_id"), sa.column("payload"), *(sa.column(c) for c in COLUMNS))
    for ingest_id, payload in bind.execute(sa.select(table.c.ingest_id, table.c.payload)).fetchall():
        doc = payload if isinstance(payload, dict) else json.loads(payload)
        bind.execute(sa.update(table).where(table.c.ingest_id == ingest_id).values(**_values(doc)))


def downgrade() -> None:
    for name, _cols in INDEXES:
        op.drop_index(name, table_name="ingestions")
    with op.batch_alter_table("ingestions") as batch:
        for name in COLUMNS:
            batch.drop_column(name)
