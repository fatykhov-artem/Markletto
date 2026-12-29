"""One-shot privileged database bootstrap/upgrade step.

Runs only in its own Compose job with the bootstrap/admin secret. Creates or
updates the migration and runtime roles, transfers legacy objects from the
old bootstrap owner, revokes PUBLIC access and grants the runtime role only
DML/sequence rights (including default privileges for future migration-created
objects). The application container never receives this admin secret.
"""

from __future__ import annotations

import os
import re
import sys
from pathlib import Path

import psycopg
from psycopg import sql
from sqlalchemy.engine import make_url

ROLE_PATTERN = re.compile(r"[a-z_][a-z0-9_]{0,62}")


def _read_file(path: str) -> str:
    value = Path(path).read_text(encoding="utf-8").strip()
    if not value:
        raise RuntimeError(f"Configuration file is empty: {path}")
    return value


def _conninfo(dsn: str, database: str | None = None) -> str:
    url = make_url(dsn)
    if database is not None:
        url = url.set(database=database)
    return url.render_as_string(hide_password=False).replace(
        "postgresql+psycopg://", "postgresql://", 1
    )


def _role(cur, name: str, password: str) -> None:
    if not ROLE_PATTERN.fullmatch(name):
        raise RuntimeError(f"Invalid PostgreSQL role name: {name!r}")
    options = sql.SQL("LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT")
    exists = cur.execute("SELECT 1 FROM pg_roles WHERE rolname = %s", (name,)).fetchone()
    if exists:
        cur.execute(
            sql.SQL("ALTER ROLE {} WITH {} PASSWORD {}").format(
                sql.Identifier(name), options, sql.Literal(password)
            )
        )
    else:
        cur.execute(
            sql.SQL("CREATE ROLE {} WITH {} PASSWORD {}").format(
                sql.Identifier(name), options, sql.Literal(password)
            )
        )


def setup_database(admin_dsn: str, owner_dsn: str, app_dsn: str) -> None:
    admin_url = make_url(admin_dsn)
    owner_url = make_url(owner_dsn)
    app_url = make_url(app_dsn)
    if not admin_url.database or not owner_url.username or not app_url.username:
        raise RuntimeError("Database DSNs are incomplete")
    database = admin_url.database
    owner = owner_url.username
    app = app_url.username
    owner_password = owner_url.password or ""
    app_password = app_url.password or ""
    if not owner_password or not app_password:
        raise RuntimeError("Role DSNs must contain passwords")

    with psycopg.connect(_conninfo(admin_dsn, "postgres"), autocommit=True) as maintenance:
        with maintenance.cursor() as cur:
            privileged = cur.execute(
                "SELECT rolsuper FROM pg_roles WHERE rolname = current_user"
            ).fetchone()
            if not privileged or not privileged[0]:
                raise RuntimeError(
                    "The database setup step requires the bootstrap admin/superuser connection"
                )
            # Ensure the target database exists before role grants; the official
            # image creates it on a clean volume, and upgrades already have it.
            exists = cur.execute(
                "SELECT 1 FROM pg_database WHERE datname = %s", (database,)
            ).fetchone()
            if not exists:
                cur.execute(
                    sql.SQL("CREATE DATABASE {} OWNER {}").format(
                        sql.Identifier(database), sql.Identifier(owner)
                    )
                )
            _role(cur, owner, owner_password)
            _role(cur, app, app_password)
            cur.execute("SELECT pg_advisory_lock(741852963)")
            cur.execute(
                sql.SQL("ALTER DATABASE {} OWNER TO {}").format(
                    sql.Identifier(database), sql.Identifier(owner)
                )
            )
            cur.execute(
                sql.SQL("REVOKE ALL ON DATABASE {} FROM PUBLIC").format(sql.Identifier(database))
            )
            for role in (owner, app):
                cur.execute(
                    sql.SQL("GRANT CONNECT ON DATABASE {} TO {}").format(
                        sql.Identifier(database), sql.Identifier(role)
                    )
                )
            cur.execute("SELECT pg_advisory_unlock(741852963)")

    with psycopg.connect(_conninfo(admin_dsn), autocommit=True) as connection:
        with connection.cursor() as cur:
            cur.execute("SELECT pg_advisory_lock(741852963)")
            try:
                cur.execute(
                    sql.SQL("ALTER SCHEMA public OWNER TO {}").format(sql.Identifier(owner))
                )
                cur.execute("REVOKE ALL ON SCHEMA public FROM PUBLIC")
                cur.execute(
                    sql.SQL("GRANT USAGE ON SCHEMA public TO {}").format(sql.Identifier(app))
                )
                # Transfer pre-existing application objects from the old bootstrap
                # owner to the migration role (update of an existing volume).
                objects = cur.execute(
                    """
                    SELECT c.relname, c.relkind
                    FROM pg_class c
                    JOIN pg_namespace n ON n.oid = c.relnamespace
                    WHERE n.nspname = 'public'
                      AND c.relkind IN ('r', 'p', 'S', 'v', 'm', 'f')
                      AND pg_get_userbyid(c.relowner) <> %s
                    """,
                    (owner,),
                ).fetchall()
                for name, kind in objects:
                    if kind in ("r", "p", "f"):
                        command = "ALTER TABLE {} OWNER TO {}"
                    elif kind == "S":
                        command = "ALTER SEQUENCE {} OWNER TO {}"
                    elif kind == "m":
                        command = "ALTER MATERIALIZED VIEW {} OWNER TO {}"
                    else:
                        command = "ALTER VIEW {} OWNER TO {}"
                    cur.execute(
                        sql.SQL(command).format(
                            sql.Identifier("public", name), sql.Identifier(owner)
                        )
                    )
                functions = cur.execute(
                    """
                    SELECT p.proname, pg_get_function_identity_arguments(p.oid)
                    FROM pg_proc p
                    JOIN pg_namespace n ON n.oid = p.pronamespace
                    WHERE n.nspname = 'public' AND pg_get_userbyid(p.proowner) <> %s
                    """,
                    (owner,),
                ).fetchall()
                for name, arguments in functions:
                    cur.execute(
                        sql.SQL("ALTER FUNCTION {} OWNER TO {}").format(
                            sql.SQL("{}.{}({})").format(
                                sql.Identifier("public"), sql.Identifier(name), sql.SQL(arguments)
                            ),
                            sql.Identifier(owner),
                        )
                    )
                cur.execute("REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC")
                cur.execute("REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM PUBLIC")
                cur.execute(
                    sql.SQL("REVOKE ALL ON ALL TABLES IN SCHEMA public FROM {}").format(
                        sql.Identifier(app)
                    )
                )
                cur.execute(
                    sql.SQL("REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM {}").format(
                        sql.Identifier(app)
                    )
                )
                cur.execute(
                    sql.SQL(
                        "GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO {}"
                    ).format(sql.Identifier(app))
                )
                cur.execute(
                    sql.SQL(
                        "GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO {}"
                    ).format(sql.Identifier(app))
                )
                cur.execute(
                    sql.SQL(
                        "ALTER DEFAULT PRIVILEGES FOR ROLE {} IN SCHEMA public "
                        "REVOKE ALL ON TABLES FROM PUBLIC"
                    ).format(sql.Identifier(owner))
                )
                cur.execute(
                    sql.SQL(
                        "ALTER DEFAULT PRIVILEGES FOR ROLE {} IN SCHEMA public "
                        "GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO {}"
                    ).format(sql.Identifier(owner), sql.Identifier(app))
                )
                cur.execute(
                    sql.SQL(
                        "ALTER DEFAULT PRIVILEGES FOR ROLE {} IN SCHEMA public "
                        "GRANT USAGE, SELECT ON SEQUENCES TO {}"
                    ).format(sql.Identifier(owner), sql.Identifier(app))
                )
            finally:
                cur.execute("SELECT pg_advisory_unlock(741852963)")


def main() -> int:
    try:
        admin_dsn = _read_file(
            os.environ.get("MARKLETTO_ADMIN_DATABASE_URL_FILE", "/config/admin_database_url")
        )
        owner_dsn = _read_file(
            os.environ.get(
                "MARKLETTO_OWNER_DATABASE_URL_FILE", "/migrateconfig/owner_database_url"
            )
        )
        app_dsn = _read_file(
            os.environ.get("MARKLETTO_APP_DATABASE_URL_FILE", "/appconfig/app_database_url")
        )
        setup_database(admin_dsn, owner_dsn, app_dsn)
    except Exception as error:  # noqa: BLE001 - never print DSNs or passwords
        print(f"database setup failed: {type(error).__name__}", file=sys.stderr)
        return 1
    print("Database roles and grants are ready.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
