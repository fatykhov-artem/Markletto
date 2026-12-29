"""Run Alembic migrations with the dedicated migration role.

Used by the separate Compose migration job. After upgrading, restrict
alembic_version to read-only access for the runtime role when that role exists.
"""

from __future__ import annotations

import os
import re
import sys

from alembic import command
from alembic.config import Config
from sqlalchemy import text

from app.config import Settings
from app.db import build_engine

ROLE_PATTERN = re.compile(r"[a-z_][a-z0-9_]{0,62}")


def _restrict_version_table(settings: Settings, runtime_user: str) -> None:
    if not ROLE_PATTERN.fullmatch(runtime_user):
        return
    engine = build_engine(settings, migrations=True)
    try:
        with engine.begin() as connection:
            exists = connection.scalar(
                text("SELECT 1 FROM pg_roles WHERE rolname = :role"), {"role": runtime_user}
            )
            table = connection.scalar(text("SELECT to_regclass('public.alembic_version')"))
            if exists and table:
                connection.execute(
                    text(f'REVOKE INSERT, UPDATE, DELETE ON TABLE public.alembic_version FROM "{runtime_user}"')
                )
                connection.execute(
                    text(f'GRANT SELECT ON TABLE public.alembic_version TO "{runtime_user}"')
                )
    finally:
        engine.dispose()


def main() -> int:
    try:
        settings = Settings()
        command.upgrade(Config("alembic.ini"), "head")
        _restrict_version_table(
            settings, os.environ.get("MARKLETTO_RUNTIME_USER", "markletto_app")
        )
    except Exception as error:  # noqa: BLE001 - never print DSNs or passwords
        print(f"database migration failed: {type(error).__name__}", file=sys.stderr)
        return 1
    print("Database migrations are at head.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
