"""Support permanent public article links."""

import sqlalchemy as sa
from alembic import op

revision = "0003_publish_articles"
down_revision = "0002_create_articles"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("articles", sa.Column("public_id", sa.Uuid(), nullable=True))
    op.add_column(
        "articles", sa.Column("published_at", sa.DateTime(timezone=True), nullable=True)
    )
    op.create_unique_constraint("uq_articles_public_id", "articles", ["public_id"])
    op.drop_constraint("ck_articles_status", "articles", type_="check")
    op.create_check_constraint(
        "ck_articles_status", "articles",
        "(status = 'draft' AND public_id IS NULL AND published_at IS NULL) OR "
        "(status = 'published' AND public_id IS NOT NULL AND published_at IS NOT NULL)",
    )


def downgrade() -> None:
    # Deliberately refuse to discard publication data. Existing published rows
    # violate the restored draft-only constraint and roll back the downgrade.
    op.drop_constraint("ck_articles_status", "articles", type_="check")
    op.create_check_constraint("ck_articles_status", "articles", "status = 'draft'")
    op.drop_constraint("uq_articles_public_id", "articles", type_="unique")
    op.drop_column("articles", "published_at")
    op.drop_column("articles", "public_id")
