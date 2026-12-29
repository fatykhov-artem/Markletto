"""Store table cell fill settings separately from Markdown."""

import sqlalchemy as sa
from alembic import op

revision = "0008_table_settings"
down_revision = "0007_security_remediation"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "articles",
        sa.Column(
            "table_settings", sa.JSON(), nullable=False, server_default=sa.text("'[]'::json")
        ),
    )


def downgrade() -> None:
    op.drop_column("articles", "table_settings")
