import socket

import httpx
import pytest
from asgi_lifespan import LifespanManager
from fastapi import Depends, Response
from pydantic import ValidationError

from app.authors import require_same_origin

LOCAL_ORIGIN = "http://localhost:8000"
LOCAL_HEADERS = {"Origin": LOCAL_ORIGIN, "X-Markletto-Intent": "author-write"}

pytestmark = pytest.mark.anyio


def _unused_database(monkeypatch):
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    monkeypatch.setenv("MARKLETTO_DATABASE_URL", f"postgresql+psycopg://127.0.0.1:{port}/unused")


async def _app_client(monkeypatch, *, origin: str, local_http: bool, base_url: str | None = None):
    from app.main import create_app

    _unused_database(monkeypatch)
    monkeypatch.setenv("MARKLETTO_PUBLIC_ORIGIN", origin)
    monkeypatch.setenv("MARKLETTO_LOCAL_HTTP_MODE", "true" if local_http else "false")
    app = create_app()

    @app.post("/_test/write")
    def test_write(_: None = Depends(require_same_origin)):
        return Response(status_code=204)

    manager = await LifespanManager(app).__aenter__()
    client = httpx.AsyncClient(
        transport=httpx.ASGITransport(app=manager.app),
        base_url=base_url or origin,
    )
    return manager, client


@pytest.mark.parametrize(
    "origin",
    [
        "http://localhost:8000",
        "http://127.0.0.1:8000",
        "http://[::1]:8000",
        "https://localhost:8443",
        "https://markletto.example.com",
    ],
)
def test_local_http_mode_accepts_only_loopback_http_origins(monkeypatch, origin):
    from app.config import Settings

    monkeypatch.setenv("MARKLETTO_DATABASE_URL", "postgresql+psycopg://localhost/unused")
    local_http = origin.startswith("http://")
    settings = Settings(
        public_origin=origin, local_http_mode=local_http, _env_file=None
    )
    assert str(settings.public_origin).rstrip("/") == origin.rstrip("/")


@pytest.mark.parametrize(
    ("origin", "local_http"),
    [
        ("http://localhost:8000", False),
        ("http://my-host.local:8000", True),
        ("http://192.168.1.2:8000", True),
        ("http://example.com:8000", True),
        ("https://localhost:8000", True),
    ],
)
def test_settings_reject_unsafe_local_http_combinations(monkeypatch, origin, local_http):
    from app.config import Settings

    monkeypatch.setenv("MARKLETTO_DATABASE_URL", "postgresql+psycopg://localhost/unused")
    with pytest.raises(ValidationError):
        Settings(public_origin=origin, local_http_mode=local_http, _env_file=None)


def test_settings_read_database_url_file(monkeypatch, tmp_path):
    from app.config import Settings

    path = tmp_path / "database_url"
    path.write_text("postgresql+psycopg://markletto:secret@db:5432/markletto\n", encoding="utf-8")
    monkeypatch.delenv("MARKLETTO_DATABASE_URL", raising=False)
    monkeypatch.setenv("MARKLETTO_DATABASE_URL_FILE", str(path))
    settings = Settings(_env_file=None)
    assert settings.database_url.get_secret_value() == (
        "postgresql+psycopg://markletto:secret@db:5432/markletto"
    )
    assert "secret" not in repr(settings)


def test_settings_reject_missing_or_invalid_database_url_file(monkeypatch, tmp_path):
    from app.config import Settings

    monkeypatch.delenv("MARKLETTO_DATABASE_URL", raising=False)
    monkeypatch.setenv("MARKLETTO_DATABASE_URL_FILE", str(tmp_path / "missing"))
    with pytest.raises(ValidationError):
        Settings(_env_file=None)
    invalid = tmp_path / "invalid"
    invalid.write_text("sqlite:///bad.db\n", encoding="utf-8")
    monkeypatch.setenv("MARKLETTO_DATABASE_URL_FILE", str(invalid))
    with pytest.raises(ValidationError):
        Settings(_env_file=None)


async def test_local_http_write_accepts_exact_localhost_origin_and_host(monkeypatch):
    manager, client = await _app_client(
        monkeypatch, origin=LOCAL_ORIGIN, local_http=True, base_url=LOCAL_ORIGIN
    )
    try:
        async with client:
            response = await client.post("/_test/write", headers=LOCAL_HEADERS)
            assert response.status_code == 204
            accepted_127 = await client.post(
                "/_test/write",
                headers={**LOCAL_HEADERS, "Host": "127.0.0.1:8000"},
            )
            assert accepted_127.status_code == 204
            wrong_host = await client.post(
                "/_test/write", headers={**LOCAL_HEADERS, "Host": "evil.example:8000"}
            )
            assert wrong_host.status_code == 403
            wrong_origin = await client.post(
                "/_test/write", headers={**LOCAL_HEADERS, "Origin": "http://127.0.0.1:8000"}
            )
            assert wrong_origin.status_code == 403
            missing_intent = await client.post("/_test/write", headers={"Origin": LOCAL_ORIGIN})
            assert missing_intent.status_code == 403
    finally:
        await manager.__aexit__(None, None, None)


async def test_production_mode_rejects_http_and_untrusted_proxy_header(monkeypatch):
    manager, client = await _app_client(
        monkeypatch,
        origin="https://localhost:8000",
        local_http=False,
        base_url="http://localhost:8000",
    )
    try:
        async with client:
            headers = {
                "Origin": "https://localhost:8000",
                "X-Markletto-Intent": "author-write",
                "X-Forwarded-Proto": "https",
                "X-Forwarded-Host": "localhost:8000",
            }
            response = await client.post("/_test/write", headers=headers)
            assert response.status_code == 403
    finally:
        await manager.__aexit__(None, None, None)


async def test_production_mode_rejects_untrusted_host_over_https(monkeypatch):
    manager, client = await _app_client(
        monkeypatch,
        origin="https://localhost:8000",
        local_http=False,
        base_url="https://localhost:8000",
    )
    try:
        async with client:
            headers = {
                "Origin": "https://localhost:8000",
                "X-Markletto-Intent": "author-write",
            }
            assert (await client.post("/_test/write", headers=headers)).status_code == 204
            untrusted = await client.post(
                "/_test/write", headers={**headers, "Host": "attacker.example"}
            )
            assert untrusted.status_code == 403
    finally:
        await manager.__aexit__(None, None, None)


async def test_version_endpoint_matches_version_file(monkeypatch):
    from app import __version__

    manager, client = await _app_client(
        monkeypatch, origin="https://localhost:8000", local_http=False
    )
    try:
        async with client:
            response = await client.get("/version")
            assert response.status_code == 200
            assert response.json() == {"version": __version__}
    finally:
        await manager.__aexit__(None, None, None)
