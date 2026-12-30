import os

import pytest
from alembic import command
from alembic.config import Config
from pydantic import ValidationError
from sqlalchemy.engine import make_url


@pytest.fixture
def anyio_backend():
    return "asyncio"


@pytest.fixture
def default_editor_settings(monkeypatch):
    for key in ("MARKLETTO_MEDIA_ORPHAN_MIN_AGE_HOURS", "MARKLETTO_ALLOW_EXTERNAL_IMAGES",
                "MARKLETTO_ALLOW_INDEXING", "MARKLETTO_API_DOCS_ENABLED",
                "MARKLETTO_RATE_LIMIT_WRITE_PER_MINUTE", "MARKLETTO_RATE_LIMIT_UPLOAD_PER_MINUTE",
                "MARKLETTO_RATE_LIMIT_PREVIEW_PER_MINUTE"):
        monkeypatch.delenv(key, raising=False)
    monkeypatch.setenv("AI_ENABLED", "true")
    monkeypatch.setenv("DEFAULT_THEME", "dark")
    monkeypatch.setenv("THEME_SWITCHER_ENABLED", "true")
    monkeypatch.setenv("TITLE_MAX_LENGTH", "100")
    monkeypatch.setenv("AUTHOR_NAME_MAX_LENGTH", "50")
    monkeypatch.setenv("MAX_JSON_BODY_BYTES", str(4 * 1024 * 1024))
    monkeypatch.setenv("MAX_IMAGE_UPLOAD_BYTES", str(5 * 1024 * 1024))
    monkeypatch.setenv("MAX_MEDIA_STORAGE_BYTES", str(512 * 1024 * 1024))
    monkeypatch.setenv("MEDIA_ORPHAN_MIN_AGE_HOURS", "5")


@pytest.fixture
def test_database(monkeypatch):
    url = os.environ.get("MARKLETTO_TEST_DATABASE_URL")
    if not url:
        pytest.skip("Set MARKLETTO_TEST_DATABASE_URL for a dedicated PostgreSQL test database")
    from app.config import Settings

    test_settings = Settings(database_url=url, _env_file=None)
    test_url = make_url(test_settings.database_url.get_secret_value())
    if not test_url.database or not test_url.database.endswith("_test"):
        pytest.fail("Use a database with a name ending in _test", pytrace=False)
    try:
        app_url = make_url(Settings().database_url.get_secret_value())
    except ValidationError:
        # A development database URL is optional for the integration suite.
        app_url = None
    if app_url is not None and test_url.database == app_url.database:
        pytest.fail("Use a separate test database", pytrace=False)
    monkeypatch.setenv("MARKLETTO_DATABASE_URL", url)
    return test_url.database


@pytest.fixture
def migrated_database(test_database):
    from sqlalchemy import create_engine, text

    command.upgrade(Config("alembic.ini"), "head")
    engine = create_engine(os.environ["MARKLETTO_TEST_DATABASE_URL"])
    try:
        with engine.begin() as connection:
            connection.execute(text(
                "TRUNCATE TABLE article_images, article_permissions, media_images, "
                "articles, browser_sessions, authors, rate_limit_buckets, ai_daily, ai_slots CASCADE"
            ))
    finally:
        engine.dispose()
    return test_database
