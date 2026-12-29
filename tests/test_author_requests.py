import socket

import httpx
import pytest
from asgi_lifespan import LifespanManager
from pydantic import ValidationError

ORIGIN = "https://localhost:8000"
WRITE_HEADERS = {"Origin": ORIGIN, "X-Markletto-Intent": "author-write"}
COOKIE = "__Host-markletto-author"

pytestmark = pytest.mark.anyio


async def establish_session(client, headers=WRITE_HEADERS):
    response = await client.post("/author", headers=headers)
    assert response.status_code == 204
    return response


@pytest.fixture
async def client(monkeypatch, anyio_backend):
    from app.main import create_app

    monkeypatch.setenv("MARKLETTO_PUBLIC_ORIGIN", ORIGIN)
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
        monkeypatch.setenv("MARKLETTO_DATABASE_URL", f"postgresql+psycopg://127.0.0.1:{port}/unused")
        async with LifespanManager(create_app()) as manager:
            transport = httpx.ASGITransport(app=manager.app)
            async with httpx.AsyncClient(transport=transport, base_url=ORIGIN) as client:
                yield client


@pytest.mark.parametrize(
    "headers",
    [
        {},
        {"Origin": ORIGIN},
        {"X-Markletto-Intent": "author-write"},
        {**WRITE_HEADERS, "Origin": "null"},
        {**WRITE_HEADERS, "Origin": "https://other.example"},
        [*WRITE_HEADERS.items(), ("Origin", "https://other.example")],
    ],
)
async def test_author_write_rejects_untrusted_requests(client, headers):
    response = await client.post("/author", headers=headers)
    assert response.status_code == 403
    assert "set-cookie" not in response.headers


async def test_page_visit_does_not_issue_author_cookie(client):
    response = await client.get("/")
    assert response.status_code == 200
    assert "set-cookie" not in response.headers


async def test_author_write_rejects_plain_http(client):
    response = await client.post("http://localhost:8000/author", headers=WRITE_HEADERS)
    assert response.status_code == 403
    assert "set-cookie" not in response.headers


@pytest.mark.parametrize("origin", ["http://localhost", "https://example.test/other", "*"])
def test_public_origin_requires_a_single_https_origin(origin):
    from app.config import Settings

    with pytest.raises(ValidationError):
        Settings(
            database_url="postgresql+psycopg://localhost/unused",
            public_origin=origin,
            _env_file=None,
        )
