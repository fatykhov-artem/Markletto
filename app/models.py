from datetime import datetime
from uuid import UUID, uuid4

from sqlalchemy import (
    JSON, Boolean, CheckConstraint, Column, DateTime, ForeignKey, Index, Integer, LargeBinary, String, Table,
    Text, Uuid, UniqueConstraint, func,
)
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column

from app.db import metadata


class Base(DeclarativeBase):
    metadata = metadata


class Author(Base):
    __tablename__ = "authors"
    __table_args__ = (UniqueConstraint("token_hash", name="uq_authors_token_hash"),)

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    token_hash: Mapped[bytes] = mapped_column(LargeBinary(32), nullable=False)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)


class Article(Base):
    __tablename__ = "articles"
    __table_args__ = (
        CheckConstraint(
            "(status = 'draft' AND public_id IS NULL AND published_at IS NULL) OR "
            "(status = 'published' AND public_id IS NOT NULL AND published_at IS NOT NULL)",
            name="ck_articles_status",
        ),
        Index("ix_articles_author_updated", "author_id", "updated_at"),
        UniqueConstraint("public_id", name="uq_articles_public_id"),
        UniqueConstraint("publish_key_hash", name="uq_articles_publish_key_hash"),
    )

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    author_id: Mapped[UUID] = mapped_column(ForeignKey("authors.id"), nullable=False)
    title: Mapped[str] = mapped_column(String(200), nullable=False)
    author_name: Mapped[str] = mapped_column(String(120), nullable=False)
    markdown: Mapped[str] = mapped_column(Text, nullable=False)
    code_settings: Mapped[list] = mapped_column(
        JSON, nullable=False, default=list, server_default="[]"
    )
    status: Mapped[str] = mapped_column(String(16), server_default="draft", nullable=False)
    version: Mapped[int] = mapped_column(Integer, server_default="1", default=1, nullable=False)
    publish_key_hash: Mapped[bytes | None] = mapped_column(LargeBinary(32))
    publish_author_created: Mapped[bool] = mapped_column(
        Boolean, server_default="false", default=False, nullable=False
    )
    public_id: Mapped[UUID | None]
    published_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class MediaImage(Base):
    __tablename__ = "media_images"

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    author_id: Mapped[UUID] = mapped_column(ForeignKey("authors.id"), nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


article_images = Table(
    "article_images",
    metadata,
    Column("article_id", Uuid(), ForeignKey("articles.id", ondelete="CASCADE"), primary_key=True),
    Column("image_id", Uuid(), ForeignKey("media_images.id"), primary_key=True),
    Index("ix_article_images_image_id", "image_id"),
)
