"""Case anatomical region column and a wider search text for the server-side worklist (#368).

Additive and backward compatible: one nullable column, filled from the payload, and the
stored ``search_text`` rebuilt so the search also matches species (code and tr/en name),
modality, region and the displayed case number, as the worklist's browser search did.
The rule is copied here on purpose (a migration must not change when the app code does);
``tests/test_worklist_server.py`` checks that it matches ``case_columns.search_text``.

Revision ID: 0014_case_region_search
Revises: 0013_case_species
Create Date: 2026-12-17
"""

from __future__ import annotations

import json

import sqlalchemy as sa
from alembic import op

revision = "0014_case_region_search"
down_revision = "0013_case_species"
branch_labels = None
depends_on = None

_SPECIES_LABELS = {"canine": "köpek dog", "feline": "kedi cat", "other": "diğer other"}


def _value(raw: object) -> str:
    return str(raw).strip() if raw else ""


def search_text_0014(doc: dict) -> str:
    case_id = _value(doc.get("case_id"))
    no = ("VM-" + case_id[5:] if case_id.startswith("case-") else case_id).upper()
    species = _value(doc.get("species"))
    parts = [
        case_id,
        no,
        _value(doc.get("patient_name")),
        _value(doc.get("breed")),
        _value(doc.get("referring_clinic")),
        _value(doc.get("clinic_id")),
        species,
        _SPECIES_LABELS.get(species, ""),
        _value(doc.get("modality")),
        _value(doc.get("anatomical_region")),
    ]
    return " ".join(p for p in parts if p).lower()


def upgrade() -> None:
    bind = op.get_bind()
    if "anatomical_region" not in {c["name"] for c in sa.inspect(bind).get_columns("cases")}:
        op.add_column("cases", sa.Column("anatomical_region", sa.Text(), nullable=True))
    cases = sa.table(
        "cases",
        sa.column("case_id"),
        sa.column("payload"),
        sa.column("anatomical_region"),
        sa.column("search_text"),
    )
    for case_id, payload in bind.execute(sa.select(cases.c.case_id, cases.c.payload)).fetchall():
        doc = payload if isinstance(payload, dict) else json.loads(payload)
        bind.execute(
            sa.update(cases)
            .where(cases.c.case_id == case_id)
            .values(anatomical_region=doc.get("anatomical_region") or None, search_text=search_text_0014(doc))
        )


def downgrade() -> None:
    with op.batch_alter_table("cases") as batch:
        batch.drop_column("anatomical_region")
