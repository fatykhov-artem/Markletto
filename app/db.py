from sqlalchemy import MetaData, create_engine
from sqlalchemy.engine import Engine
from sqlalchemy.pool import NullPool

from app.config import Settings

metadata = MetaData()


def build_engine(settings: Settings, *, migrations: bool = False) -> Engine:
    return create_engine(
        settings.database_url.get_secret_value(),
        connect_args={"connect_timeout": 3},
        poolclass=NullPool if migrations else None,
        pool_pre_ping=not migrations,
        hide_parameters=True,
    )
