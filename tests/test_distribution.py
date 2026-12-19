import io
import json
import os
import stat
from pathlib import Path
from urllib.parse import urlsplit

import pytest

from app import init_config
from app import healthcheck

ROOT = Path(__file__).resolve().parents[1]


def test_init_config_generates_secure_password_and_consistent_dsn(tmp_path):
    result = init_config.ensure_config(tmp_path)
    password_path = Path(result["password_file"])
    url_path = Path(result["database_url_file"])
    password = password_path.read_text(encoding="utf-8").strip()
    dsn = url_path.read_text(encoding="utf-8").strip()
    assert len(password) >= 32
    assert dsn.startswith("postgresql+psycopg://markletto:")
    assert dsn.endswith("@db:5432/markletto")
    assert password in dsn or "%" in dsn
    if os.name != "nt":
        assert stat.S_IMODE(password_path.stat().st_mode) == 0o600
        assert stat.S_IMODE(url_path.stat().st_mode) == 0o600


def test_init_config_is_idempotent_and_preserves_existing_values(tmp_path):
    first = init_config.ensure_config(tmp_path)
    password = Path(first["password_file"]).read_text(encoding="utf-8")
    dsn = Path(first["database_url_file"]).read_text(encoding="utf-8")
    second = init_config.ensure_config(tmp_path, password_env="replacement", database_url_env="postgresql+psycopg://other/ignored")
    assert second == first
    assert Path(second["password_file"]).read_text(encoding="utf-8") == password
    assert Path(second["database_url_file"]).read_text(encoding="utf-8") == dsn


def test_init_config_uses_provided_existing_credentials_without_fixed_defaults(tmp_path):
    result = init_config.ensure_config(
        tmp_path,
        password_env="existing-password",
        database_url_env="postgresql+psycopg://markletto:existing-password@db:5432/markletto",
    )
    assert Path(result["password_file"]).read_text(encoding="utf-8").strip() == "existing-password"
    assert "existing-password" in Path(result["database_url_file"]).read_text(encoding="utf-8")


def test_init_config_rejects_empty_existing_file(tmp_path):
    (tmp_path / "postgres_password").write_text("", encoding="utf-8")
    with pytest.raises(RuntimeError):
        init_config.ensure_config(tmp_path)


def test_write_atomic_never_replaces_an_existing_file(tmp_path):
    path = tmp_path / "postgres_password"
    path.write_text("original\n", encoding="utf-8")
    init_config._write_atomic(path, "replacement")
    assert path.read_text(encoding="utf-8") == "original\n"


def test_healthcheck_reads_http_and_https_urls(monkeypatch):
    monkeypatch.delenv("MARKLETTO_HEALTHCHECK_URL", raising=False)
    monkeypatch.delenv("MARKLETTO_TLS_CERTFILE", raising=False)
    monkeypatch.delenv("MARKLETTO_TLS_KEYFILE", raising=False)
    monkeypatch.setenv("MARKLETTO_LISTEN_PORT", "9000")
    assert healthcheck.health_url() == "http://127.0.0.1:9000/health"
    monkeypatch.setenv("MARKLETTO_TLS_CERTFILE", "/tls/cert.pem")
    monkeypatch.setenv("MARKLETTO_TLS_KEYFILE", "/tls/key.pem")
    assert healthcheck.health_url() == "https://127.0.0.1:9000/health"


def test_healthcheck_parses_status_response(monkeypatch):
    class Response(io.BytesIO):
        status = 200

        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

    def fake_urlopen(url, context=None, timeout=None):
        assert url.endswith("/health")
        return Response(json.dumps({"status": "ok"}).encode())

    monkeypatch.setattr(healthcheck.urllib.request, "urlopen", fake_urlopen)
    assert healthcheck.check() is True


def test_compose_files_define_separate_local_production_and_dev_modes():
    local = (ROOT / "compose.yaml").read_text(encoding="utf-8")
    prod = (ROOT / "compose.prod.yaml").read_text(encoding="utf-8")
    dev = (ROOT / "compose.dev.yaml").read_text(encoding="utf-8")

    assert "build:" not in local and "build:" not in prod
    assert "MARKLETTO_LOCAL_HTTP_MODE: \"true\"" in local
    assert "MARKLETTO_PUBLIC_ORIGIN: \"http://localhost:${MARKLETTO_HTTP_PORT:-8000}\"" in local
    assert '127.0.0.1:${MARKLETTO_HTTP_PORT:-8000}:8000' in local
    assert "MARKLETTO_DATABASE_URL_FILE: /config/database_url" in local
    assert "entrypoint: [\"python\", \"-m\", \"app.init_config\"]" in local
    assert "POSTGRES_PASSWORD_FILE: /config/postgres_password" in local
    assert "config:/config" in local and "pgdata:/var/lib/postgresql/data" in local

    assert "MARKLETTO_LOCAL_HTTP_MODE: \"false\"" in prod
    assert "MARKLETTO_PUBLIC_ORIGIN: ${MARKLETTO_PUBLIC_ORIGIN:?Set the public HTTPS origin}" in prod
    assert '127.0.0.1:${MARKLETTO_APP_PORT:-8001}:8000' in prod
    assert "MARKLETTO_IMAGE:?Set MARKLETTO_IMAGE" in prod
    assert "MARKLETTO_FORWARDED_ALLOW_IPS" in prod
    assert "restart: unless-stopped" in prod and "deploy:" in prod and "limits:" in prod
    assert "postgres:17.9-alpine" in local and "postgres:17.9-alpine" in prod

    db_section = prod.split("\n  db:\n", 1)[1].split("\n  app:\n", 1)[0]
    assert "ports:" not in db_section
    db_local = local.split("\n  db:\n", 1)[1].split("\n  app:\n", 1)[0]
    assert "ports:" not in db_local

    assert "build:" in dev
    assert "MARKLETTO_TLS_CERTFILE: /tls/cert.pem" in dev
    assert "127.0.0.1:${MARKLETTO_HTTPS_PORT:-8000}:8000" in dev
    assert (ROOT / "compose.dev-lan.yaml").is_file()


def test_dockerfile_runtime_is_unprivileged_and_contains_no_dev_toolchain():
    dockerfile = (ROOT / "Dockerfile").read_text(encoding="utf-8")
    runtime = dockerfile.split("AS runtime", 1)[1]
    assert "USER 10001:10001" in runtime
    assert "HEALTHCHECK" in runtime and "python" in runtime
    assert "ENTRYPOINT" in runtime and "CMD [\"serve\"]" in runtime
    assert "npm" not in runtime and "node" not in runtime.lower().replace("python:3.12.16-slim-bookworm", "")
    assert "ARG APP_VERSION" in runtime
    assert "org.opencontainers.image.version" in runtime
    assert "COPY --from=frontend" in runtime
    assert "COPY . ." not in dockerfile
    assert "ARG APP_VERSION" in dockerfile


def test_dockerignore_and_gitignore_exclude_local_material():
    dockerignore = (ROOT / ".dockerignore").read_text(encoding="utf-8")
    for pattern in ("**/.env*", "**/*.pem", "**/*.key", "markletto-ui/", "docs/", "tests/", "**/.ai/"):
        assert pattern in dockerignore
    gitignore = (ROOT / ".gitignore").read_text(encoding="utf-8")
    for pattern in (".env", "/certs/", "/secrets/", "/.ai/", "/.opencode/", "/markletto-ui/"):
        assert pattern in gitignore


def test_favicon_asset_set_is_complete_and_included_in_image():
    static = ROOT / "app" / "static"
    for name in (
        "apple-touch-icon.png",
        "favicon.ico",
        "favicon.svg",
        "favicon-96x96.png",
        "site.webmanifest",
        "web-app-manifest-192x192.png",
        "web-app-manifest-512x512.png",
    ):
        assert (static / name).is_file(), name
    assert not (ROOT / "favicon").exists()
    dockerfile = (ROOT / "Dockerfile").read_text(encoding="utf-8")
    assert "COPY app app" in dockerfile


def test_single_version_source_matches_release_metadata():
    import importlib.util

    spec = importlib.util.spec_from_file_location("check_version", ROOT / "scripts" / "check_version.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    version, errors = module.validate(ROOT, tag=f"v{module.read_version(ROOT)}")
    assert errors == [] and version == (ROOT / "VERSION").read_text(encoding="utf-8").strip()
    _, mismatched = module.validate(ROOT, tag="v9.9.9")
    assert mismatched
