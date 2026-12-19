"""Create persistent first-run configuration and secrets inside the config volume."""

from __future__ import annotations

import os
import secrets
from pathlib import Path
from urllib.parse import quote

DEFAULT_CONFIG_DIR = Path("/config")
PASSWORD_FILE = "postgres_password"
DATABASE_URL_FILE = "database_url"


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


def ensure_config(
    directory: Path,
    *,
    password_env: str | None = None,
    database_url_env: str | None = None,
    database_host: str = "db",
    database_port: int = 5432,
    database_name: str = "markletto",
    database_user: str = "markletto",
) -> dict[str, str]:
    """Persist a generated password and DSN once; never replace existing values."""
    directory.mkdir(parents=True, exist_ok=True)
    password_path = directory / PASSWORD_FILE
    url_path = directory / DATABASE_URL_FILE

    password = _read_existing(password_path)
    if password is None:
        provided = (password_env or "").strip()
        password = provided or secrets.token_urlsafe(32)
        _write_atomic(password_path, password)
        # A concurrent init may have created the file first; always build the
        # DSN from the value that is actually persisted.
        password = _read_existing(password_path)
        if password is None:
            raise RuntimeError(f"Could not create configuration file: {password_path}")

    existing_url = _read_existing(url_path)
    if existing_url is None:
        provided_url = (database_url_env or "").strip()
        if provided_url:
            database_url = provided_url
        else:
            user = quote(database_user, safe="")
            encoded_password = quote(password, safe="")
            host = database_host
            if ":" in host and not host.startswith("["):
                host = f"[{host}]"
            database_name_quoted = quote(database_name, safe="")
            database_url = (
                f"postgresql+psycopg://{user}:{encoded_password}@{host}:{database_port}/"
                f"{database_name_quoted}"
            )
        _write_atomic(url_path, database_url)
        existing_url = database_url

    return {"password_file": str(password_path), "database_url_file": str(url_path)}


def main() -> int:
    directory = Path(os.environ.get("MARKLETTO_CONFIG_DIR", str(DEFAULT_CONFIG_DIR)))
    ensure_config(
        directory,
        password_env=os.environ.get("MARKLETTO_POSTGRES_PASSWORD"),
        database_url_env=os.environ.get("MARKLETTO_DATABASE_URL"),
        database_host=os.environ.get("MARKLETTO_POSTGRES_HOST", "db"),
        database_port=int(os.environ.get("MARKLETTO_POSTGRES_PORT", "5432")),
        database_name=os.environ.get("MARKLETTO_POSTGRES_DB", "markletto"),
        database_user=os.environ.get("MARKLETTO_POSTGRES_USER", "markletto"),
    )
    print(f"Markletto configuration is ready in {directory}.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
