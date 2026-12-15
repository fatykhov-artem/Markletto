"""Store ownership and public article references for local images."""

import sqlalchemy as sa
from alembic import op

revision = "0004_image_uploads"
down_revision = "0003_publish_articles"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "media_images",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("author_id", sa.Uuid(), sa.ForeignKey("authors.id"), nullable=False),
    )
    op.create_table(
        "article_images",
        sa.Column("article_id", sa.Uuid(), sa.ForeignKey("articles.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("image_id", sa.Uuid(), sa.ForeignKey("media_images.id"), primary_key=True),
    )
    op.create_index("ix_article_images_image_id", "article_images", ["image_id"])


def downgrade() -> None:
    op.drop_index("ix_article_images_image_id", table_name="article_images")
    op.drop_table("article_images")
    op.drop_table("media_images")
