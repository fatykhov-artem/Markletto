from pathlib import Path
from typing import Literal

from pydantic import AnyHttpUrl, Field, SecretStr, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict
from sqlalchemy.engine import make_url
from sqlalchemy.exc import ArgumentError

TITLE_MAX_LENGTH = 100
AUTHOR_NAME_MAX_LENGTH = 50
MAX_JSON_BODY_BYTES = 4 * 1024 * 1024
MAX_IMAGE_UPLOAD_BYTES = 5 * 1024 * 1024
MAX_MEDIA_STORAGE_BYTES = 512 * 1024 * 1024
MEDIA_ORPHAN_MIN_AGE_HOURS = 24


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_prefix="MARKLETTO_",
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
        hide_input_in_errors=True,
    )

    database_url: SecretStr
    public_origin: AnyHttpUrl = AnyHttpUrl("https://localhost:8000")
    media_dir: Path = Path("var/media")
    ai_enabled: bool = Field(default=True, validation_alias="AI_ENABLED")
    default_theme: Literal["dark", "light"] = Field(default="dark", validation_alias="DEFAULT_THEME")
    theme_switcher_enabled: bool = Field(default=True, validation_alias="THEME_SWITCHER_ENABLED")
    # Existing article columns keep larger legacy values; new writes use these limits.
    title_max_length: int = Field(
        default=TITLE_MAX_LENGTH, ge=1, le=200, validation_alias="TITLE_MAX_LENGTH"
    )
    author_name_max_length: int = Field(
        default=AUTHOR_NAME_MAX_LENGTH, ge=1, le=120, validation_alias="AUTHOR_NAME_MAX_LENGTH"
    )
    max_json_body_bytes: int = Field(
        default=MAX_JSON_BODY_BYTES, ge=1024, validation_alias="MAX_JSON_BODY_BYTES"
    )
    max_image_upload_bytes: int = Field(
        default=MAX_IMAGE_UPLOAD_BYTES, ge=1, validation_alias="MAX_IMAGE_UPLOAD_BYTES"
    )
    max_media_storage_bytes: int = Field(
        default=MAX_MEDIA_STORAGE_BYTES, ge=1, validation_alias="MAX_MEDIA_STORAGE_BYTES"
    )
    media_orphan_min_age_hours: int = Field(
        default=MEDIA_ORPHAN_MIN_AGE_HOURS, ge=1, validation_alias="MEDIA_ORPHAN_MIN_AGE_HOURS"
    )

    @field_validator("public_origin")
    @classmethod
    def require_https_origin(cls, value: AnyHttpUrl) -> AnyHttpUrl:
        if (
            value.scheme != "https"
            or value.path not in (None, "/")
            or value.username is not None
            or value.password is not None
            or value.query is not None
            or value.fragment is not None
        ):
            raise ValueError("Use an HTTPS origin without credentials, path, query or fragment")
        return value

    @field_validator("database_url")
    @classmethod
    def require_postgresql(cls, value: SecretStr) -> SecretStr:
        message = "Use postgresql+psycopg:// with an explicit database name"
        try:
            url = make_url(value.get_secret_value())
        except (ArgumentError, ValueError):
            raise ValueError(message) from None
        if url.drivername != "postgresql+psycopg" or not url.database:
            raise ValueError(message)
        if "dbname" in url.query:
            raise ValueError("Specify the database name only in the URL path, not in dbname")
        return value
