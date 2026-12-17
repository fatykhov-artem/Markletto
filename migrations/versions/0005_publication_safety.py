"""Add optimistic article versions, publish idempotency keys and upload timestamps."""

import sqlalchemy as sa
from alembic import op

revision = "0005_publication_safety"
down_revision = "0004_image_uploads"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "articles", sa.Column("version", sa.Integer(), nullable=False, server_default="1")
    )
    op.add_column("articles", sa.Column("publish_key_hash", sa.LargeBinary(32), nullable=True))
    op.add_column(
        "articles",
        sa.Column("publish_author_created", sa.Boolean(), nullable=False, server_default=sa.false()),
    )
    op.create_unique_constraint(
        "uq_articles_publish_key_hash", "articles", ["publish_key_hash"]
    )
    op.add_column(
        "media_images",
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
    )


def downgrade() -> None:
    op.drop_column("media_images", "created_at")
    op.drop_constraint("uq_articles_publish_key_hash", "articles", type_="unique")
    op.drop_column("articles", "publish_author_created")
    op.drop_column("articles", "publish_key_hash")
    op.drop_column("articles", "version")
