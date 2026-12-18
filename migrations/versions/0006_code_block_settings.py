"""Store code block display settings separately from Markdown."""

import sqlalchemy as sa
from alembic import op

revision = "0006_code_block_settings"
down_revision = "0005_publication_safety"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "articles",
        sa.Column(
            "code_settings", sa.JSON(), nullable=False, server_default=sa.text("'[]'::json")
        ),
    )


def downgrade() -> None:
    op.drop_column("articles", "code_settings")
