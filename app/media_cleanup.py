"""Remove old unused image uploads safely, coordinated with publications.

A file is eligible after MEDIA_ORPHAN_MIN_AGE_HOURS (default 5) from:
- upload completion for a never-attached file;
- the committed removal of its last active link for a previously attached file.

Legacy rows without a trustworthy detach timestamp get a fresh protective
window on the first cleanup pass that confirms they are unused. Cleanup marks
a file for deletion inside a transaction under the shared media advisory lock,
forbids new attachments to marked files, then removes bytes and finally the
row with safe retry on file-system or database failures.
"""

from __future__ import annotations

import argparse
import asyncio
import re
from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import UUID

from sqlalchemy import delete, select, text
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from app.config import Settings
from app.db import build_engine
from app.media import IMAGE_PATH_PREFIX, MEDIA_LOCK_KEY, local_image_references_from
from app.models import Article, MediaImage, article_images
from app.security_log import log_event

# Backwards-compatible alias used by older tests/imports.
IMAGE_PATH_PREFIX = IMAGE_PATH_PREFIX
MEDIA_CLEANUP_INTERVAL_SECONDS = 3600
_TEMP_FILE = re.compile(r"^\.tmp-[0-9a-f-]{36}\.png$")


def referenced_image_ids(session: Session, public_origin: str) -> set[UUID]:
    referenced: set[UUID] = set()
    for markdown in session.scalars(select(Article.markdown)):
        referenced.update(local_image_references_from(IMAGE_PATH_PREFIX, public_origin, markdown))
    referenced.update(session.scalars(select(article_images.c.image_id)))
    return referenced


def _is_referenced(session: Session, image_id: UUID) -> bool:
    return session.scalar(
        select(article_images.c.article_id).where(article_images.c.image_id == image_id).limit(1)
    ) is not None


def _effective_time(row) -> datetime | None:
    created_at, attached_at, orphaned_at = row.created_at, row.attached_at, row.orphaned_at
    if attached_at is None:
        return created_at
    return orphaned_at


def _mark_and_delete_row(
    engine,
    media_dir: Path,
    public_origin: str,
    image_id: UUID,
    cutoff: datetime,
    current: datetime,
    result: dict,
    snapshot_referenced: set[UUID] | None = None,
) -> None:
    marked = False
    with Session(engine) as session:
        session.execute(text("SELECT pg_advisory_xact_lock(:key)"), {"key": MEDIA_LOCK_KEY})
        row = session.execute(
            select(MediaImage).where(MediaImage.id == image_id).with_for_update()
        ).scalar_one_or_none()
        if row is None:
            return
        if _is_referenced(session, row.id) or (
            snapshot_referenced is not None and row.id in snapshot_referenced
        ):
            if row.delete_requested_at is not None:
                row.delete_requested_at = None
                session.commit()
            return
        if row.delete_requested_at is not None:
            marked = True
        else:
            if row.attached_at is not None and row.orphaned_at is None:
                # Legacy or inconsistent row: start a protective window now.
                row.orphaned_at = current
                session.commit()
                return
            effective = _effective_time(row)
            if effective is None or effective > cutoff:
                if effective is None:
                    row.orphaned_at = current
                    session.commit()
                return
            row.delete_requested_at = current
            marked = True
            session.commit()
    if not marked:
        return
    path = media_dir / f"{image_id}.png"
    existed = path.is_file()
    if existed:
        try:
            path.unlink()
        except OSError as error:
            result["errors"].append(f"{path.name}: {error.strerror or type(error).__name__}")
            return
    with Session(engine) as session:
        session.execute(text("SELECT pg_advisory_xact_lock(:key)"), {"key": MEDIA_LOCK_KEY})
        try:
            session.execute(
                delete(MediaImage).where(
                    MediaImage.id == image_id, MediaImage.delete_requested_at.is_not(None)
                )
            )
            session.commit()
        except SQLAlchemyError:
            session.rollback()
            result["errors"].append(f"{image_id}: database deletion failed")
            return
    result["deleted_rows"] += 1
    result["deleted_files"] += int(existed)


def cleanup_unused_images(
    engine,
    media_dir: Path,
    public_origin: str,
    min_age_hours: int,
    *,
    dry_run: bool = False,
    now: datetime | None = None,
) -> dict:
    current = now or datetime.now(UTC)
    cutoff = current - timedelta(hours=min_age_hours)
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
        rows = session.execute(
            select(
                MediaImage.id, MediaImage.created_at, MediaImage.attached_at,
                MediaImage.orphaned_at, MediaImage.delete_requested_at,
            )
        ).all()
        database_ids = {row.id for row in rows}
        row_candidates: list[UUID] = []
        marked_rows: list[UUID] = []
        legacy_rows: list[UUID] = []
        for row in rows:
            if row.delete_requested_at is not None:
                marked_rows.append(row.id)
                continue
            if row.id in referenced:
                continue
            effective = _effective_time(row)
            if effective is None:
                result["kept_recent"] += 1
                legacy_rows.append(row.id)
                continue
            if effective > cutoff:
                result["kept_recent"] += 1
                continue
            row_candidates.append(row.id)

        candidate_set = set(row_candidates)
        orphan_files: list[tuple[UUID, Path]] = []
        temp_files: list[Path] = []
        if media_dir.is_dir():
            for path in media_dir.iterdir():
                if not path.is_file():
                    continue
                if path.name.startswith(".tmp-"):
                    if _TEMP_FILE.fullmatch(path.name):
                        try:
                            modified = datetime.fromtimestamp(path.stat().st_mtime, UTC)
                        except OSError:
                            continue
                        if modified <= cutoff:
                            temp_files.append(path)
                    continue
                if path.suffix != ".png":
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
                    result["errors"].append(f"{path.name}: {error.strerror or type(error).__name__}")
                    continue
                if modified > cutoff:
                    result["kept_recent"] += 1
                    continue
                orphan_files.append((image_id, path))

        result["row_candidates"] = sorted(str(image_id) for image_id in row_candidates)
        result["orphan_files"] = sorted(path.name for _, path in orphan_files)
        if dry_run:
            return result

    for image_id in row_candidates + marked_rows + legacy_rows:
        _mark_and_delete_row(
            engine, media_dir, public_origin, image_id, cutoff, current, result, referenced
        )

    with Session(engine) as session:
        session.execute(text("SELECT pg_advisory_xact_lock(:key)"), {"key": MEDIA_LOCK_KEY})
        current_ids = set(session.scalars(select(MediaImage.id)))
        referenced_now = referenced_image_ids(session, public_origin)
        for _, path in orphan_files:
            try:
                image_id = UUID(path.stem)
            except ValueError:
                continue
            if image_id in current_ids or image_id in referenced_now:
                continue
            try:
                path.unlink(missing_ok=True)
            except OSError as error:
                result["errors"].append(f"{path.name}: {error.strerror or type(error).__name__}")
                continue
            result["deleted_files"] += 1
        for path in temp_files:
            try:
                path.unlink(missing_ok=True)
            except OSError:
                continue
    log_event(
        "media.cleanup",
        reason=f"rows{result['deleted_rows']}-files{result['deleted_files']}-errors{len(result['errors'])}",
        count=result["deleted_rows"] + result["deleted_files"],
    )
    return result


async def cleanup_loop(app) -> None:
    """Periodic automatic cleanup; the 5-hour age is the eligibility threshold."""
    settings: Settings = app.state.security_settings
    while True:
        await asyncio.sleep(MEDIA_CLEANUP_INTERVAL_SECONDS)
        try:
            await asyncio.to_thread(
                cleanup_unused_images,
                app.state.engine,
                settings.media_dir.resolve(),
                str(settings.public_origin).rstrip("/"),
                settings.media_orphan_min_age_hours,
            )
        except asyncio.CancelledError:
            raise
        except Exception:  # noqa: BLE001 - never stop the app because cleanup failed
            log_event("media.cleanup", reason="failed")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dry-run", action="store_true", help="report candidates without deleting")
    parser.add_argument(
        "--older-than-hours", type=int, default=None,
        help="minimum unused age in hours (defaults to MEDIA_ORPHAN_MIN_AGE_HOURS)",
    )
    args = parser.parse_args(argv)
    settings = Settings()
    hours = settings.media_orphan_min_age_hours if args.older_than_hours is None else args.older_than_hours
    if hours < 1:
        parser.error("--older-than-hours must be at least 1")
    engine = build_engine(settings)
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
