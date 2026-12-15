"""Create owner-only Markdown drafts."""

import sqlalchemy as sa
from alembic import op

revision = "0002_create_articles"
down_revision = "0001_create_authors"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "articles",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("author_id", sa.Uuid(), nullable=False),
        sa.Column("title", sa.String(200), nullable=False),
        sa.Column("author_name", sa.String(120), nullable=False),
        sa.Column("markdown", sa.Text(), nullable=False),
        sa.Column("status", sa.String(16), server_default="draft", nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.CheckConstraint("status = 'draft'", name="ck_articles_status"),
        sa.ForeignKeyConstraint(["author_id"], ["authors.id"]),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_articles_author_updated", "articles", ["author_id", "updated_at"])


def downgrade() -> None:
    op.drop_index("ix_articles_author_updated", table_name="articles")
    op.drop_table("articles")
