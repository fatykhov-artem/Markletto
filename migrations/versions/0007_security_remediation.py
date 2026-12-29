"""Add browser sessions, per-article permissions, media lifecycle state and rate limits.

Old author cookies and first-publication recovery are disabled: existing
author token digests are replaced with unusable random values and existing
articles lose the recovery flag. Public UUIDs, articles, drafts, media rows
and files remain intact; old editing permissions are intentionally not
restored and operators are warned before upgrading.
"""

import os
from urllib.parse import urlsplit
from uuid import UUID

import sqlalchemy as sa
from alembic import op

revision = "0007_security_remediation"
down_revision = "0006_code_block_settings"
branch_labels = None
depends_on = None

IMAGE_PREFIX = "/media/images/"


def _local_image_id(src: str, origin: tuple[str, str]) -> UUID | None:
    if "\\" in src or any(char.isspace() or ord(char) < 32 for char in src):
        return None
    path = None
    if src.startswith(IMAGE_PREFIX):
        path = src
    else:
        try:
            parsed = urlsplit(src)
        except ValueError:
            return None
        if (
            parsed.scheme in {"http", "https"}
            and parsed.hostname
            and parsed.username is None
            and parsed.password is None
            and (parsed.scheme, parsed.netloc.lower()) == origin
            and parsed.path.startswith(IMAGE_PREFIX)
        ):
            path = parsed.path
    if path is None:
        return None
    suffix = path[len(IMAGE_PREFIX):]
    try:
        image_id = UUID(suffix)
    except ValueError:
        return None
    return image_id if suffix == str(image_id) else None


def _backfill_article_images() -> None:
    from app.markdown import image_urls

    # Read the public origin directly: the migration role job does not need the
    # application's local-http flags, and historical same-origin absolute URLs
    # must be recognized on both local and production deployments.
    public_origin = (os.environ.get("MARKLETTO_PUBLIC_ORIGIN") or "https://localhost:8000").rstrip("/")
    parsed_origin = urlsplit(public_origin)
    origin = (parsed_origin.scheme, parsed_origin.netloc.lower())
    bind = op.get_bind()
    rows = bind.execute(sa.text("SELECT id, author_id, markdown FROM articles")).all()
    for article_id, author_id, markdown in rows:
        for src in image_urls(markdown):
            image_id = _local_image_id(src, origin)
            if image_id is None:
                continue
            exists = bind.scalar(
                sa.text(
                    "SELECT 1 FROM media_images WHERE id = :image AND author_id = :author"
                ),
                {"image": image_id, "author": author_id},
            )
            if exists:
                bind.execute(
                    sa.text(
                        "INSERT INTO article_images (article_id, image_id) "
                        "VALUES (:article, :image) ON CONFLICT DO NOTHING"
                    ),
                    {"article": article_id, "image": image_id},
                )


def upgrade() -> None:
    op.create_table(
        "browser_sessions",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("author_id", sa.Uuid(), sa.ForeignKey("authors.id", ondelete="CASCADE"), nullable=False),
        sa.Column("token_hash", sa.LargeBinary(32), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("revoked_at", sa.DateTime(timezone=True), nullable=True),
        sa.UniqueConstraint("token_hash", name="uq_browser_sessions_token_hash"),
    )
    op.create_index("ix_browser_sessions_author", "browser_sessions", ["author_id"])

    op.create_table(
        "article_permissions",
        sa.Column("article_id", sa.Uuid(), sa.ForeignKey("articles.id", ondelete="CASCADE"), primary_key=True),
        sa.Column(
            "session_id", sa.Uuid(), sa.ForeignKey("browser_sessions.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("revoked_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.create_index("ix_article_permissions_session", "article_permissions", ["session_id"])

    op.add_column("media_images", sa.Column("attached_at", sa.DateTime(timezone=True), nullable=True))
    op.add_column("media_images", sa.Column("orphaned_at", sa.DateTime(timezone=True), nullable=True))
    op.add_column("media_images", sa.Column("delete_requested_at", sa.DateTime(timezone=True), nullable=True))
    # Existing uploads have no trustworthy detach timestamp. Treat them as
    # previously attached so cleanup starts a protective window on first
    # confirmation that they are unused.
    op.execute("UPDATE media_images SET attached_at = created_at")

    op.create_table(
        "rate_limit_buckets",
        sa.Column("bucket_key", sa.Text(), primary_key=True),
        sa.Column("tokens", sa.Double(), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
    )

    # Disable legacy cookie authentication and first-publish recovery.
    op.execute(
        "UPDATE authors SET token_hash = decode(md5(random()::text || id::text) || "
        "md5(random()::text || id::text), 'hex'), expires_at = now() - interval '1 day'"
    )
    op.execute("UPDATE articles SET publish_author_created = false WHERE publish_author_created = true")
    _backfill_article_images()


def downgrade() -> None:
    # Legacy author tokens stay invalidated and recovery flags stay disabled:
    # rolling back code must not restore the old insecure recovery path.
    op.drop_table("rate_limit_buckets")
    op.drop_column("media_images", "delete_requested_at")
    op.drop_column("media_images", "orphaned_at")
    op.drop_column("media_images", "attached_at")
    op.drop_index("ix_article_permissions_session", table_name="article_permissions")
    op.drop_table("article_permissions")
    op.drop_index("ix_browser_sessions_author", table_name="browser_sessions")
    op.drop_table("browser_sessions")
