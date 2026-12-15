"""Create anonymous authors."""

import sqlalchemy as sa
from alembic import op

revision = "0001_create_authors"
down_revision = None
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "authors",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("token_hash", sa.LargeBinary(32), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("token_hash", name="uq_authors_token_hash"),
    )


def downgrade() -> None:
    op.drop_table("authors")
