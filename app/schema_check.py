"""Verify that the database schema is at the expected migration head.

Run before serving requests in container startup. The runtime role only needs
read access to alembic_version; migrations run separately with the migration
role.
"""

from __future__ import annotations

import sys

from alembic.config import Config
from alembic.runtime.migration import MigrationContext
from alembic.script import ScriptDirectory

from app.config import Settings
from app.db import build_engine


def verify_schema(settings: Settings | None = None) -> None:
    settings = settings or Settings()
    script = ScriptDirectory.from_config(Config("alembic.ini"))
    expected = set(script.get_heads())
    engine = build_engine(settings)
    try:
        with engine.connect() as connection:
            current = MigrationContext.configure(connection).get_current_revision()
    finally:
        engine.dispose()
    if current not in expected:
        raise RuntimeError(
            "Database schema is not at the expected migration head "
            f"(current={current or 'none'}); run the separate migration step first"
        )


def main() -> int:
    try:
        verify_schema()
    except Exception as error:  # noqa: BLE001 - startup must report a concise failure
        print(f"schema check failed: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
