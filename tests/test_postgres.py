import httpx
import pytest
from alembic import command
from alembic.config import Config
from asgi_lifespan import LifespanManager
from sqlalchemy import text

pytestmark = pytest.mark.integration


@pytest.mark.anyio
async def test_health_queries_separate_postgresql(test_database):
    from app.main import create_app

    app = create_app()
    async with LifespanManager(app) as manager:
        transport = httpx.ASGITransport(app=manager.app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            response = await client.get("/health")
            assert response.status_code == 200
            assert response.json() == {"status": "ok"}
        with app.state.engine.connect() as conn:
            assert conn.scalar(text("SELECT current_database()")) == test_database
            assert conn.scalar(text("SELECT 1")) == 1


def test_alembic_can_inspect_separate_postgresql(migrated_database):
    command.current(Config("alembic.ini"))
    command.check(Config("alembic.ini"))
