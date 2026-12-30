"""Shared AI spend and short-lived generation slots. No prompt or identity data."""

import sqlalchemy as sa
from alembic import op

revision = "0009_ai_limits"
down_revision = "0008_table_settings"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "ai_daily",
        sa.Column("day", sa.Date, primary_key=True),
        sa.Column("micro_usd", sa.BigInteger, nullable=False),
    )
    op.create_table(
        "ai_slots",
        sa.Column("id", sa.Uuid, primary_key=True),
        sa.Column("started", sa.DateTime(timezone=True), nullable=False),
        sa.Column("expires", sa.DateTime(timezone=True), nullable=False),
    )


def downgrade():
    op.drop_table("ai_slots")
    op.drop_table("ai_daily")
