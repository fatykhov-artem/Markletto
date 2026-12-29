"""Create persistent first-run configuration and secrets inside config volumes.

Secrets are split so the application container only receives the runtime DSN:
- config volume: bootstrap/admin password and DSN, migration/runtime role passwords;
- runtime volume: runtime role DSN (only mounted read-only by app);
- migration volume: migration role DSN (only mounted by the migration step).

Existing files are never replaced on restart. Legacy installations keep their
admin password and legacy DSN file; missing role credentials are generated once.
"""

from __future__ import annotations

import os
import secrets
from pathlib import Path
from urllib.parse import quote

DEFAULT_CONFIG_DIR = Path("/config")
DEFAULT_RUNTIME_CONFIG_DIR = Path("/appconfig")
DEFAULT_MIGRATION_CONFIG_DIR = Path("/migrateconfig")
PASSWORD_FILE = "postgres_password"
LEGACY_DATABASE_URL_FILE = "database_url"
ADMIN_DATABASE_URL_FILE = "admin_database_url"
OWNER_PASSWORD_FILE = "owner_password"
APP_PASSWORD_FILE = "app_password"
OWNER_DATABASE_URL_FILE = "owner_database_url"
APP_DATABASE_URL_FILE = "app_database_url"


def _read_existing(path: Path) -> str | None:
    if not path.exists():
        return None
    value = path.read_text(encoding="utf-8").strip()
    if not value:
        raise RuntimeError(f"Existing configuration file is empty: {path}")
    try:
        path.chmod(0o600)
    except OSError:
        pass
    return value


def _write_atomic(path: Path, value: str) -> None:
    """Create the file once without ever replacing an existing file."""
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_name(f".{path.name}.{os.getpid()}.tmp")
    descriptor = os.open(temp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    try:
        with os.fdopen(descriptor, "w", encoding="utf-8", newline="\n") as handle:
            handle.write(value.rstrip("\n") + "\n")
            handle.flush()
            os.fsync(handle.fileno())
        try:
            # A hard link is created atomically and fails if the target exists.
            os.link(temp, path)
        except FileExistsError:
            pass
        except OSError:
            # Filesystems without hard links: fall back to exclusive creation.
            try:
                descriptor = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
            except FileExistsError:
                pass
            else:
                with os.fdopen(descriptor, "w", encoding="utf-8", newline="\n") as handle:
                    handle.write(value.rstrip("\n") + "\n")
                    handle.flush()
                    os.fsync(handle.fileno())
    finally:
        temp.unlink(missing_ok=True)


def _secret(path: Path, provided_env: str | None) -> str:
    existing = _read_existing(path)
    if existing is not None:
        return existing
    provided = (provided_env or "").strip()
    value = provided or secrets.token_urlsafe(32)
    _write_atomic(path, value)
    persisted = _read_existing(path)
    if persisted is None:
        raise RuntimeError(f"Could not create configuration file: {path}")
    return persisted


def _build_dsn(user: str, password: str, host: str, port: int, database: str) -> str:
    quoted_user = quote(user, safe="")
    quoted_password = quote(password, safe="")
    if ":" in host and not host.startswith("["):
        host = f"[{host}]"
    return (
        f"postgresql+psycopg://{quoted_user}:{quoted_password}@{host}:{port}/"
        f"{quote(database, safe='')}"
    )


def ensure_config(
    directory: Path,
    *,
    runtime_directory: Path | None = None,
    migration_directory: Path | None = None,
    password_env: str | None = None,
    database_url_env: str | None = None,
    database_host: str = "db",
    database_port: int = 5432,
    database_name: str = "markletto",
    database_user: str = "markletto",
    migration_user: str = "markletto_owner",
    runtime_user: str = "markletto_app",
    migration_password_env: str | None = None,
    runtime_password_env: str | None = None,
    runtime_database_url_env: str | None = None,
    migration_database_url_env: str | None = None,
) -> dict[str, str]:
    """Persist generated credentials and DSNs once; never replace existing values."""
    directory.mkdir(parents=True, exist_ok=True)
    runtime_dir = runtime_directory or directory
    migration_dir = migration_directory or directory
    runtime_dir.mkdir(parents=True, exist_ok=True)
    migration_dir.mkdir(parents=True, exist_ok=True)

    admin_password_path = directory / PASSWORD_FILE
    admin_password = _secret(admin_password_path, password_env)
    owner_password_path = directory / OWNER_PASSWORD_FILE
    owner_password = _secret(owner_password_path, migration_password_env)
    app_password_path = directory / APP_PASSWORD_FILE
    app_password = _secret(app_password_path, runtime_password_env)

    admin_url_path = directory / ADMIN_DATABASE_URL_FILE
    admin_url = _read_existing(admin_url_path)
    if admin_url is None:
        existing_legacy = _read_existing(directory / LEGACY_DATABASE_URL_FILE)
        if existing_legacy:
            admin_url = existing_legacy
        elif (database_url_env or "").strip():
            admin_url = (database_url_env or "").strip()
        else:
            admin_url = _build_dsn(
                database_user, admin_password, database_host, database_port, database_name
            )
        _write_atomic(admin_url_path, admin_url)
        admin_url = _read_existing(admin_url_path) or admin_url

    owner_url_path = migration_dir / OWNER_DATABASE_URL_FILE
    owner_url = _read_existing(owner_url_path)
    if owner_url is None:
        provided = (migration_database_url_env or "").strip()
        owner_url = provided or _build_dsn(
            migration_user, owner_password, database_host, database_port, database_name
        )
        _write_atomic(owner_url_path, owner_url)
        owner_url = _read_existing(owner_url_path) or owner_url

    app_url_path = runtime_dir / APP_DATABASE_URL_FILE
    app_url = _read_existing(app_url_path)
    if app_url is None:
        provided = (runtime_database_url_env or "").strip()
        app_url = provided or _build_dsn(
            runtime_user, app_password, database_host, database_port, database_name
        )
        _write_atomic(app_url_path, app_url)
        app_url = _read_existing(app_url_path) or app_url

    return {
        "password_file": str(admin_password_path),
        "database_url_file": str(app_url_path),
        "admin_database_url_file": str(admin_url_path),
        "owner_database_url_file": str(owner_url_path),
        "app_database_url_file": str(app_url_path),
        "owner_password_file": str(owner_password_path),
        "app_password_file": str(app_password_path),
    }


def main() -> int:
    directory = Path(os.environ.get("MARKLETTO_CONFIG_DIR", str(DEFAULT_CONFIG_DIR)))
    runtime_directory = Path(
        os.environ.get("MARKLETTO_RUNTIME_CONFIG_DIR", str(DEFAULT_RUNTIME_CONFIG_DIR))
    )
    migration_directory = Path(
        os.environ.get("MARKLETTO_MIGRATION_CONFIG_DIR", str(DEFAULT_MIGRATION_CONFIG_DIR))
    )
    ensure_config(
        directory,
        runtime_directory=runtime_directory,
        migration_directory=migration_directory,
        password_env=os.environ.get("MARKLETTO_POSTGRES_PASSWORD"),
        database_url_env=os.environ.get("MARKLETTO_DATABASE_URL"),
        database_host=os.environ.get("MARKLETTO_POSTGRES_HOST", "db"),
        database_port=int(os.environ.get("MARKLETTO_POSTGRES_PORT", "5432")),
        database_name=os.environ.get("MARKLETTO_POSTGRES_DB", "markletto"),
        database_user=os.environ.get("MARKLETTO_POSTGRES_USER", "markletto"),
        migration_user=os.environ.get("MARKLETTO_MIGRATION_USER", "markletto_owner"),
        runtime_user=os.environ.get("MARKLETTO_RUNTIME_USER", "markletto_app"),
        migration_password_env=os.environ.get("MARKLETTO_POSTGRES_OWNER_PASSWORD"),
        runtime_password_env=os.environ.get("MARKLETTO_POSTGRES_APP_PASSWORD"),
        runtime_database_url_env=os.environ.get("MARKLETTO_APP_DATABASE_URL"),
        migration_database_url_env=os.environ.get("MARKLETTO_MIGRATION_DATABASE_URL"),
    )
    print(f"Markletto configuration is ready in {directory}.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
