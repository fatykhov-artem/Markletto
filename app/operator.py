"""Operator-only local procedures for abuse complaints (no web interface).

`python -m app.operator takedown <public_uuid> [--dry-run]` removes one
published article row. Linked media rows/files stay intact; public access to
media that is also used by another published article remains, while media used
only by the removed article immediately stops being public and is eligible for
the normal cleanup threshold. Restart the app (or use the documented cache
reset) so in-process public cache memory is dropped; the route already checks
the database before using cached entries.
"""

from __future__ import annotations

import argparse
import json
from uuid import UUID

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.config import Settings
from app.db import build_engine
from app.models import Article, MediaImage, article_images
from app.security_log import log_event


def takedown_article(engine, public_id: UUID, *, dry_run: bool = False) -> dict:
    with Session(engine) as session:
        article = session.scalar(
            select(Article)
            .where(Article.public_id == public_id, Article.status == "published")
            .with_for_update()
        )
        if article is None:
            return {"found": False, "deleted": False, "images": []}
        image_ids = sorted(
            session.scalars(
                select(article_images.c.image_id).where(article_images.c.article_id == article.id)
            )
        )
        shared = {}
        for image_id in image_ids:
            count = session.scalar(
                select(func.count())
                .select_from(article_images)
                .where(
                    article_images.c.image_id == image_id,
                    article_images.c.article_id != article.id,
                )
            )
            shared[str(image_id)] = int(count or 0)
        result = {
            "found": True,
            "deleted": False,
            "images": [str(image_id) for image_id in image_ids],
            "shared_links": shared,
        }
        if dry_run:
            return result
        session.delete(article)
        session.commit()
        result["deleted"] = True
    log_event(
        "operator.takedown",
        status=200,
        route="operator.takedown",
        reason="article_removed",
        count=len(result["images"]),
    )
    return result


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="command", required=True)
    takedown = sub.add_parser("takedown", help="remove one published article")
    takedown.add_argument("public_id", type=UUID)
    takedown.add_argument("--dry-run", action="store_true")
    args = parser.parse_args(argv)
    settings = Settings()
    engine = build_engine(settings)
    try:
        if args.command == "takedown":
            result = takedown_article(engine, args.public_id, dry_run=args.dry_run)
    finally:
        engine.dispose()
    print(json.dumps(result, sort_keys=True))
    return 0 if result.get("found") else 1


if __name__ == "__main__":
    raise SystemExit(main())
