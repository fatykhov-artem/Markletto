"""Remove old unused image uploads while preserving article and draft references."""

from __future__ import annotations

import argparse
from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import UUID

from sqlalchemy import delete, select
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from app.config import Settings
from app.db import build_engine
from app.media import local_image_references_from
from app.models import Article, MediaImage, article_images

IMAGE_PATH_PREFIX = "/media/images/"


def referenced_image_ids(session: Session, public_origin: str) -> set[UUID]:
    referenced: set[UUID] = set()
    for markdown in session.scalars(select(Article.markdown)):
        referenced.update(local_image_references_from(IMAGE_PATH_PREFIX, public_origin, markdown))
    referenced.update(session.scalars(select(article_images.c.image_id)))
    return referenced


def cleanup_unused_images(
    engine,
    media_dir: Path,
    public_origin: str,
    min_age_hours: int,
    *,
    dry_run: bool = False,
    now: datetime | None = None,
) -> dict:
    cutoff = (now or datetime.now(UTC)) - timedelta(hours=min_age_hours)
    result = {
        "referenced": 0,
        "deleted_rows": 0,
        "deleted_files": 0,
        "kept_recent": 0,
        "row_candidates": [],
        "orphan_files": [],
        "errors": [],
    }
    with Session(engine) as session:
        referenced = referenced_image_ids(session, public_origin)
        result["referenced"] = len(referenced)
        rows = session.execute(select(MediaImage.id, MediaImage.created_at)).all()
        database_ids = {image_id for image_id, _ in rows}
        row_candidates: list[UUID] = []
        for image_id, created_at in rows:
            if image_id in referenced:
                continue
            if created_at > cutoff:
                result["kept_recent"] += 1
                continue
            row_candidates.append(image_id)

        candidate_set = set(row_candidates)
        orphan_files: list[tuple[UUID, Path]] = []
        if media_dir.is_dir():
            for path in media_dir.iterdir():
                if not path.is_file() or path.suffix != ".png":
                    continue
                try:
                    image_id = UUID(path.stem)
                except ValueError:
                    continue
                if str(image_id) != path.stem:
                    continue
                if image_id in referenced or image_id in database_ids or image_id in candidate_set:
                    continue
                try:
                    modified = datetime.fromtimestamp(path.stat().st_mtime, UTC)
                except OSError as error:
                    result["errors"].append(f"{path.name}: {error}")
                    continue
                if modified > cutoff:
                    result["kept_recent"] += 1
                    continue
                orphan_files.append((image_id, path))

        result["row_candidates"] = sorted(str(image_id) for image_id in row_candidates)
        result["orphan_files"] = sorted(path.name for _, path in orphan_files)
        if dry_run:
            return result

        for image_id in row_candidates:
            path = media_dir / f"{image_id}.png"
            existed = path.is_file()
            try:
                path.unlink(missing_ok=True)
            except OSError as error:
                result["errors"].append(f"{path.name}: {error}")
                continue
            try:
                session.execute(delete(MediaImage).where(MediaImage.id == image_id))
                session.commit()
            except SQLAlchemyError as error:
                session.rollback()
                result["errors"].append(f"{image_id}: {error}")
                continue
            result["deleted_rows"] += 1
            result["deleted_files"] += int(existed)

        for image_id, path in orphan_files:
            try:
                path.unlink(missing_ok=True)
            except OSError as error:
                result["errors"].append(f"{path.name}: {error}")
                continue
            result["deleted_files"] += 1
    return result


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dry-run", action="store_true", help="report candidates without deleting")
    parser.add_argument(
        "--older-than-hours", type=int, default=None,
        help="minimum age of unused uploads (defaults to MEDIA_ORPHAN_MIN_AGE_HOURS)",
    )
    args = parser.parse_args(argv)
    settings = Settings()
    hours = settings.media_orphan_min_age_hours if args.older_than_hours is None else args.older_than_hours
    if hours < 1:
        parser.error("--older-than-hours must be at least 1")
    engine = build_engine(settings, migrations=True)
    try:
        result = cleanup_unused_images(
            engine, settings.media_dir.resolve(), str(settings.public_origin).rstrip("/"),
            hours, dry_run=args.dry_run,
        )
    finally:
        engine.dispose()
    print(
        f"Unused images: rows={len(result['row_candidates'])} "
        f"orphan_files={len(result['orphan_files'])} "
        f"deleted_rows={result['deleted_rows']} deleted_files={result['deleted_files']} "
        f"kept_recent={result['kept_recent']} referenced={result['referenced']}"
    )
    for error in result["errors"]:
        print(f"Error: {error}")
    return 1 if result["errors"] else 0


if __name__ == "__main__":
    raise SystemExit(main())
