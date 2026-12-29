import asyncio
import json
import logging
import os
import socket
import subprocess
import sys
from pathlib import Path

import httpx
import pytest
from asgi_lifespan import LifespanManager
from pydantic import ValidationError

from test_author_requests import ORIGIN, WRITE_HEADERS

pytestmark = pytest.mark.anyio


def _app_client(monkeypatch, *, env=None, **transport_kwargs):
    from app.main import create_app

    monkeypatch.setenv("MARKLETTO_PUBLIC_ORIGIN", ORIGIN)
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    monkeypatch.setenv("MARKLETTO_DATABASE_URL", f"postgresql+psycopg://127.0.0.1:{port}/unused")
    for key, value in (env or {}).items():
        monkeypatch.setenv(key, value)
    app = create_app()
    return app, httpx.ASGITransport(app=app, **transport_kwargs)


def test_settings_defaults_aliases_validation_and_no_secret_leaks(tmp_path, monkeypatch):
    from app.config import Settings

    for key in list(os.environ):
        if key.startswith("MARKLETTO_") or key in {
            "MEDIA_ORPHAN_MIN_AGE_HOURS", "ALLOW_EXTERNAL_IMAGES", "ALLOW_INDEXING",
        }:
            monkeypatch.delenv(key, raising=False)
    monkeypatch.setenv("MARKLETTO_DATABASE_URL", "postgresql+psycopg://markletto:pw@127.0.0.1:5432/db")
    defaults = Settings(_env_file=None)
    assert defaults.media_orphan_min_age_hours == 5
    assert defaults.allow_external_images is True
    assert defaults.allow_indexing is True
    assert defaults.api_docs_enabled is False
    assert defaults.rate_limit_write_per_minute == 30
    assert defaults.rate_limit_upload_per_minute == 30
    assert defaults.rate_limit_preview_per_minute == 60

    monkeypatch.setenv("MARKLETTO_ALLOW_EXTERNAL_IMAGES", "false")
    monkeypatch.setenv("MARKLETTO_ALLOW_INDEXING", "0")
    monkeypatch.setenv("MARKLETTO_API_DOCS_ENABLED", "true")
    monkeypatch.setenv("MARKLETTO_RATE_LIMIT_PREVIEW_PER_MINUTE", "120")
    changed = Settings(_env_file=None)
    assert changed.allow_external_images is False
    assert changed.allow_indexing is False
    assert changed.api_docs_enabled is True
    assert changed.rate_limit_preview_per_minute == 120

    monkeypatch.delenv("MARKLETTO_ALLOW_EXTERNAL_IMAGES")
    monkeypatch.setenv("MEDIA_ORPHAN_MIN_AGE_HOURS", "24")
    assert Settings(_env_file=None).media_orphan_min_age_hours == 24

    for env, name in [
        ({"MARKLETTO_ALLOW_EXTERNAL_IMAGES": ""}, "MARKLETTO_ALLOW_EXTERNAL_IMAGES"),
        ({"MARKLETTO_MEDIA_ORPHAN_MIN_AGE_HOURS": "0"}, "MARKLETTO_MEDIA_ORPHAN_MIN_AGE_HOURS"),
        ({"MARKLETTO_MEDIA_ORPHAN_MIN_AGE_HOURS": "-2"}, "MARKLETTO_MEDIA_ORPHAN_MIN_AGE_HOURS"),
        ({"MARKLETTO_RATE_LIMIT_WRITE_PER_MINUTE": "0"}, "MARKLETTO_RATE_LIMIT_WRITE_PER_MINUTE"),
        ({"MARKLETTO_RATE_LIMIT_UPLOAD_PER_MINUTE": "-1"}, "MARKLETTO_RATE_LIMIT_UPLOAD_PER_MINUTE"),
        ({"MARKLETTO_RATE_LIMIT_PREVIEW_PER_MINUTE": "0"}, "MARKLETTO_RATE_LIMIT_PREVIEW_PER_MINUTE"),
    ]:
        with monkeypatch.context() as patch:
            for key in list(os.environ):
                if key.startswith("MARKLETTO_") and key != "MARKLETTO_DATABASE_URL":
                    patch.delenv(key, raising=False)
            for key, value in env.items():
                patch.setenv(key, value)
            with pytest.raises(ValidationError) as error:
                Settings(_env_file=None)
            assert name in str(error.value)

    # Remote databases require verify-full with a readable CA; errors never print the password.
    with monkeypatch.context() as patch:
        patch.setenv(
            "MARKLETTO_DATABASE_URL",
            "postgresql+psycopg://markletto:super-secret-password@db.example.test:5432/db",
        )
        with pytest.raises(ValidationError) as error:
            Settings(_env_file=None)
        assert "MARKLETTO_DATABASE_URL" in str(error.value)
        assert "super-secret-password" not in str(error.value)
    ca = tmp_path / "ca.pem"
    ca.write_text("dummy CA", encoding="utf-8")
    monkeypatch.setenv(
        "MARKLETTO_DATABASE_URL",
        "postgresql+psycopg://markletto:pw@db.example.test:5432/db"
        f"?sslmode=verify-full&sslrootcert={ca}",
    )
    assert Settings(_env_file=None).database_url is not None
    monkeypatch.setenv("MARKLETTO_DATABASE_URL", "postgresql+psycopg://markletto:pw@db:5432/db")
    assert Settings(_env_file=None).database_url is not None


async def test_global_headers_docs_and_safe_500(monkeypatch, caplog):
    caplog.set_level(logging.INFO, logger="markletto.security")
    app, transport = _app_client(monkeypatch)
    extra_route = getattr(app, "router", None)

    @app.get("/__boom")
    def boom():
        raise RuntimeError("private-marker-should-not-leak")

    async with LifespanManager(app) as manager:
        async with httpx.AsyncClient(transport=transport, base_url=ORIGIN) as client:
            home = await client.get("/", headers={"X-Request-ID": "request-12345678"})
            assert home.status_code == 200
            assert home.headers["x-content-type-options"] == "nosniff"
            assert home.headers["referrer-policy"] == "no-referrer"
            assert home.headers["x-frame-options"] == "DENY"
            assert "frame-ancestors 'none'" in home.headers["content-security-policy"]
            assert home.headers["cache-control"] == "no-store"
            assert home.headers["x-request-id"] == "request-12345678"
            assert "noindex" in home.headers["x-robots-tag"]

            bad_id = await client.get("/version", headers={"X-Request-ID": "bad id!"})
            assert bad_id.headers["x-request-id"] != "bad id!"
            assert bad_id.headers["x-content-type-options"] == "nosniff"
            assert "frame-ancestors 'none'" in bad_id.headers["content-security-policy"]

            for path in ("/docs", "/redoc", "/openapi.json"):
                response = await client.get(path)
                assert response.status_code == 404
                assert response.headers["x-content-type-options"] == "nosniff"
                assert response.headers["content-security-policy"] == (
                    "default-src 'none'; frame-ancestors 'none'"
                )
            missing = await client.get("/missing-page")
            assert missing.status_code == 404
            assert missing.headers["x-content-type-options"] == "nosniff"

            static = await client.get("/static/favicon.ico")
            assert static.status_code == 200
            assert static.headers["x-content-type-options"] == "nosniff"
            assert static.headers["cache-control"] == "no-cache"

            boom = await client.get("/__boom")
            assert boom.status_code == 500
            assert boom.headers["x-content-type-options"] == "nosniff"
            assert boom.headers["cache-control"] == "no-store"
            assert "private-marker-should-not-leak" not in boom.text
            assert "request.error" in caplog.text
            assert "private-marker-should-not-leak" not in caplog.text
            assert any(json.loads(line).get("type") == "request.error" for line in caplog.messages)


async def test_docs_can_be_enabled_for_local_development(monkeypatch):
    app, transport = _app_client(monkeypatch, env={"MARKLETTO_API_DOCS_ENABLED": "true"})
    async with LifespanManager(app) as manager:
        async with httpx.AsyncClient(transport=transport, base_url=ORIGIN) as client:
            docs = await client.get("/docs")
            assert docs.status_code == 200
            schema = await client.get("/openapi.json")
            assert schema.status_code == 200 and "openapi" in schema.json()


@pytest.mark.parametrize("external", [True, False])
async def test_preview_external_image_policy_and_csp(monkeypatch, external):
    app, transport = _app_client(
        monkeypatch, env={"MARKLETTO_ALLOW_EXTERNAL_IMAGES": "true" if external else "false"}
    )
    async with LifespanManager(app) as manager:
        async with httpx.AsyncClient(transport=transport, base_url=ORIGIN) as client:
            response = await client.post(
                "/preview",
                json={"markdown": '![Ext](https://example.test/a.png)\n\n![Local](/media/images/00000000-0000-0000-0000-000000000000)'},
            )
            assert response.status_code == 200
            csp = response.headers["content-security-policy"]
            if external:
                assert 'src="https://example.test/a.png"' in response.text
                assert "img-src 'self' https:" in csp
            else:
                assert "https://example.test/a.png" not in response.text
                assert 'alt="Ext"' in response.text
                assert "img-src 'self';" in csp and "https:" not in csp
            assert 'src="/media/images/00000000-0000-0000-0000-000000000000"' in response.text
            assert response.headers["x-content-type-options"] == "nosniff"
            assert "noindex" in response.headers["x-robots-tag"]


async def test_public_cache_bounds_single_flight_and_invalidation():
    from app.public_cache import PublicArticleCache

    cache = PublicArticleCache(max_entries=2, max_bytes=100)
    calls = []
    assert cache.get_or_render(("a", 1), lambda: calls.append(1) or "alpha") == "alpha"
    assert cache.get_or_render(("a", 1), lambda: calls.append(2) or "beta") == "alpha"
    assert calls == [1]
    cache.get_or_render(("b", 1), lambda: "b")
    cache.get_or_render(("c", 1), lambda: "c")
    assert len(cache) == 2
    assert cache.get_or_render(("a", 1), lambda: "again") == "again"
    cache.invalidate("c")
    assert cache.get_or_render(("c", 1), lambda: "refetch") == "refetch"

    import threading
    import time

    concurrent = PublicArticleCache(max_entries=4, max_bytes=1000)
    calls = []

    def render():
        calls.append(1)
        time.sleep(0.1)
        return "slow"

    results = []
    threads = [
        threading.Thread(target=lambda: results.append(concurrent.get_or_render(("same",), render)))
        for _ in range(4)
    ]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    assert results == ["slow"] * 4
    assert len(calls) == 1
    oversized = PublicArticleCache(max_entries=2, max_bytes=4)
    assert oversized.get_or_render(("big",), lambda: "12345") == "12345"
    assert len(oversized) == 0


async def test_rate_limit_local_fallback_blocks_before_render_and_recovers(monkeypatch, caplog):
    caplog.set_level(logging.INFO, logger="markletto.security")
    app, transport = _app_client(
        monkeypatch, env={"MARKLETTO_RATE_LIMIT_PREVIEW_PER_MINUTE": "60"}
    )
    async with LifespanManager(app) as manager:
        async with httpx.AsyncClient(transport=transport, base_url=ORIGIN) as client:
            for _ in range(30):
                response = await client.post("/preview", json={"markdown": "ok"})
                assert response.status_code == 200
            limited = await client.post("/preview", json={"markdown": "**blocked**"})
            assert limited.status_code == 429
            assert int(limited.headers["retry-after"]) >= 1
            assert limited.headers["cache-control"] == "no-store"
            assert "blocked" not in limited.text
            assert "rate_limit.exceeded" in caplog.text
            assert (await client.get("/")).status_code == 200
            await asyncio.sleep(1.15)
            recovered = await client.post("/preview", json={"markdown": "ok"})
            assert recovered.status_code == 200
            keys = list(app.state.rate_limiter._local)
            assert any(key.startswith("preview:ip:127.0.0.1") for key in keys)


async def test_rate_limit_ignores_untrusted_forwarded_header(monkeypatch):
    app, transport = _app_client(
        monkeypatch, env={"MARKLETTO_RATE_LIMIT_PREVIEW_PER_MINUTE": "60"},
        client=("203.0.113.9", 1234),
    )
    async with LifespanManager(app) as manager:
        async with httpx.AsyncClient(transport=transport, base_url=ORIGIN) as client:
            response = await client.post(
                "/preview", json={"markdown": "ok"},
                headers={"X-Forwarded-For": "198.51.100.77"},
            )
            assert response.status_code == 200
    assert any(key == "preview:ip:203.0.113.9" for key in app.state.rate_limiter._local)
    assert not any("198.51.100.77" in key for key in app.state.rate_limiter._local)


async def test_rate_limit_rejects_oversized_body_before_json_limit(monkeypatch):
    app, transport = _app_client(
        monkeypatch,
        env={"MARKLETTO_RATE_LIMIT_PREVIEW_PER_MINUTE": "60", "MAX_JSON_BODY_BYTES": "1024"},
    )
    async with LifespanManager(app) as manager:
        async with httpx.AsyncClient(transport=transport, base_url=ORIGIN) as client:
            for _ in range(30):
                assert (await client.post("/preview", json={"markdown": "x"})).status_code == 200
            response = await client.post(
                "/preview", content=b'{"markdown":"' + b"x" * 5000 + b'"}',
                headers={"Content-Type": "application/json"},
            )
            assert response.status_code == 429
            assert "Retry-After" in response.headers


def test_security_log_events_and_dedupe(caplog):
    from app.security_log import log_event, reset_dedupe

    reset_dedupe()
    caplog.set_level(logging.INFO, logger="markletto.security")
    log_event("access.denied", status=403, route="/articles", request_id="req-12345678", reason="untrusted_origin")
    record = json.loads(caplog.messages[-1])
    assert record["type"] == "access.denied"
    assert record["status"] == 403 and record["route"] == "/articles"
    assert record["request_id"] == "req-12345678" and record["reason"] == "untrusted_origin"
    log_event("access.denied", status=404, route="/x?secret=1", request_id="cookie-secret bad", reason="a b")
    record = json.loads(caplog.messages[-1])
    assert record["route"] == "unknown"
    assert record["request_id"] == "-"
    assert record["reason"] == "unknown"
    log_event("access.denied", status=404, route="/articles/{public_id}", request_id="req-12345678",
              reason="no_article_permission")
    record = json.loads(caplog.messages[-1])
    assert record["route"] == "/articles/{public_id}"
    for _ in range(100):
        log_event("noise.event", status=429, route="/preview", request_id="req-12345678", reason="preview")
    assert caplog.text.count('"noise.event"') <= 40


def test_rate_limiter_local_fallback_is_bounded():
    from app.rate_limit import MAX_LOCAL_KEYS, SharedRateLimiter

    limiter = SharedRateLimiter(budgets={"preview": 6000})
    for index in range(5000):
        limiter.consume("preview", f"ip:10.1.{index // 256}.{index % 256}")
    assert len(limiter._local) <= MAX_LOCAL_KEYS


def test_security_logging_emits_json_to_stdout_without_root_info_level():
    root = Path(__file__).resolve().parents[1]
    code = (
        "import logging\n"
        "logging.getLogger().setLevel(logging.WARNING)\n"
        "from app.security_log import log_event\n"
        "log_event('runtime.event', status=403, route='/articles/{public_id}', "
        "request_id='req-12345678', reason='test')\n"
    )
    result = subprocess.run(
        [sys.executable, "-c", code], cwd=root, capture_output=True, text=True, check=True,
        env={**os.environ, "PYTHONPATH": str(root)},
    )
    assert '"type":"runtime.event"' in result.stdout
    assert '"/articles/{public_id}"' in result.stdout
    assert result.stdout.strip().startswith("{")
