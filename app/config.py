from decimal import Decimal
from ipaddress import ip_address
from pathlib import Path
from typing import Literal
from urllib.parse import urlsplit

from pydantic import AliasChoices, AnyHttpUrl, Field, SecretStr, field_validator, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict
from sqlalchemy.engine import make_url
from sqlalchemy.exc import ArgumentError

TITLE_MAX_LENGTH = 100
AUTHOR_NAME_MAX_LENGTH = 50
MAX_JSON_BODY_BYTES = 4 * 1024 * 1024
MAX_IMAGE_UPLOAD_BYTES = 5 * 1024 * 1024
MAX_MEDIA_STORAGE_BYTES = 512 * 1024 * 1024
MEDIA_ORPHAN_MIN_AGE_HOURS = 5
ALLOW_EXTERNAL_IMAGES = True
ALLOW_INDEXING = True
API_DOCS_ENABLED = False
RATE_LIMIT_WRITE_PER_MINUTE = 30
RATE_LIMIT_UPLOAD_PER_MINUTE = 30
RATE_LIMIT_PREVIEW_PER_MINUTE = 60
AI_MAX_MESSAGES = 42  # system prompt, 40 history entries, current instruction


def _validate_database_url(value: SecretStr) -> SecretStr:
    message = "Use postgresql+psycopg:// with an explicit database name"
    try:
        url = make_url(value.get_secret_value())
    except (ArgumentError, ValueError):
        raise ValueError(message) from None
    if url.drivername != "postgresql+psycopg" or not url.database:
        raise ValueError(message)
    if "dbname" in url.query:
        raise ValueError("Specify the database name only in the URL path, not in dbname")
    host = (url.host or "").strip()
    local_host = not host or host.lower() == "db" or _is_loopback_host(host)
    if not local_host:
        query = {str(key).lower(): str(item) for key, item in url.query.items()}
        sslmode = query.get("sslmode", "").lower()
        rootcert = query.get("sslrootcert", "").strip()
        if sslmode != "verify-full" or not rootcert or not Path(rootcert).is_file():
            raise ValueError(
                "Remote MARKLETTO_DATABASE_URL requires sslmode=verify-full and a readable sslrootcert CA file"
            )
    return value


def _is_loopback_host(hostname: str | None) -> bool:
    if not hostname:
        return False
    host = hostname.strip("[]")
    if host.lower() == "localhost":
        return True
    try:
        return ip_address(host).is_loopback
    except ValueError:
        return False


def _format_authority(hostname: str, port: int | None, scheme: str) -> str:
    host = hostname.lower()
    if ":" in host:
        host = f"[{host}]"
    default_port = 443 if scheme == "https" else 80
    if port is not None and port != default_port:
        return f"{host}:{port}"
    return host


def normalize_host_authority(value: str, scheme: str = "https") -> str | None:
    """Normalize a Host header value for an exact authority comparison."""
    if not value or any(char in value for char in "/\\?#@ \t\r\n"):
        return None
    try:
        parsed = urlsplit(f"//{value}")
        port = parsed.port
    except ValueError:
        return None
    if not parsed.hostname or parsed.username is not None or parsed.password is not None:
        return None
    if parsed.path not in ("", "/") or parsed.query or parsed.fragment:
        return None
    return _format_authority(parsed.hostname, port, scheme)


def trusted_host_authorities(public_origin: str, local_http_mode: bool) -> frozenset[str]:
    parsed = urlsplit(public_origin)
    if parsed.hostname is None:
        return frozenset()
    scheme = parsed.scheme
    default_port = 443 if scheme == "https" else 80
    port = parsed.port if parsed.port is not None else default_port
    authorities = {_format_authority(parsed.hostname, port, scheme)}
    if local_http_mode:
        for host in ("localhost", "127.0.0.1", "::1"):
            authorities.add(_format_authority(host, port, scheme))
    return frozenset(authorities)


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_prefix="MARKLETTO_",
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
        hide_input_in_errors=True,
    )

    database_url: SecretStr | None = None
    database_url_file: Path | None = None
    local_http_mode: bool = False
    public_origin: AnyHttpUrl = AnyHttpUrl("https://localhost:8000")
    media_dir: Path = Path("var/media")
    ai_enabled: bool = Field(default=True, validation_alias="AI_ENABLED")
    ai_mode: Literal["disabled", "webllm", "server"] = "webllm"
    ai_base_url: AnyHttpUrl | None = None
    ai_api_key: SecretStr = SecretStr("")
    ai_model: str = Field(default="", max_length=256)
    ai_model_name: str = Field(default="", max_length=256)
    ai_timeout_seconds: int = Field(default=90, ge=1, le=600)
    ai_max_output_tokens: int = Field(default=1024, ge=1, le=65536)
    ai_max_input_bytes: int = Field(default=32768, ge=1, le=1048576)
    ai_requests_per_minute: int = Field(default=10, ge=1, le=6000)
    ai_global_requests_per_minute: int = Field(default=30, ge=1, le=6000)
    ai_max_concurrent: int = Field(default=2, ge=1, le=100)
    ai_stream: bool = False
    ai_free: bool = False
    ai_daily_budget_usd: Decimal = Field(default=Decimal(0), ge=0, le=1000000, decimal_places=6)
    ai_max_request_usd: Decimal = Field(default=Decimal(0), ge=0, le=1000000, decimal_places=6)
    ai_usd_per_million_tokens: Decimal = Field(default=Decimal(0), ge=0, le=1000000, decimal_places=6)

    @field_validator("ai_base_url", mode="before")
    @classmethod
    def validate_ai_url(cls, value):
        if not value:
            return None
        url = urlsplit(str(value))
        if not url.hostname or url.username is not None or url.query or url.fragment or "\\" in str(value):
            raise ValueError("Use an HTTP(S) API base URL without credentials, query or fragment")
        return value

    @model_validator(mode="after")
    def validate_ai(self) -> "Settings":
        if not self.ai_enabled:  # Legacy kill switch.
            self.ai_mode = "disabled"
        self.ai_enabled = self.ai_mode != "disabled"
        if self.ai_mode != "server":
            return self
        self.ai_model = self.ai_model.strip()
        self.ai_model_name = self.ai_model_name.strip() or self.ai_model
        if not self.ai_base_url or not self.ai_model:
            raise ValueError("Server AI requires MARKLETTO_AI_BASE_URL and MARKLETTO_AI_MODEL")
        if self.ai_free:
            if (self.ai_api_key.get_secret_value() or self.ai_daily_budget_usd
                    or self.ai_max_request_usd or self.ai_usd_per_million_tokens):
                raise ValueError("Free mode is only for unmetered keyless servers without a budget")
        elif not 0 < self.ai_max_request_usd <= self.ai_daily_budget_usd:
            raise ValueError("Set positive MARKLETTO_AI_MAX_REQUEST_USD and MARKLETTO_AI_DAILY_BUDGET_USD")
        # Reject obviously insufficient reservations. Provider-specific template
        # overhead or fees may still require a higher operator-supplied ceiling.
        tokens = self.ai_max_input_bytes + 32 * AI_MAX_MESSAGES + self.ai_max_output_tokens
        if self.ai_max_request_usd * 1_000_000 < tokens * self.ai_usd_per_million_tokens:
            raise ValueError("Increase MARKLETTO_AI_MAX_REQUEST_USD to cover the configured token rate")
        return self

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
        default=MEDIA_ORPHAN_MIN_AGE_HOURS, ge=1, le=720,
        validation_alias=AliasChoices(
            "MARKLETTO_MEDIA_ORPHAN_MIN_AGE_HOURS", "MEDIA_ORPHAN_MIN_AGE_HOURS"
        ),
    )
    allow_external_images: bool = Field(
        default=ALLOW_EXTERNAL_IMAGES,
        validation_alias=AliasChoices("MARKLETTO_ALLOW_EXTERNAL_IMAGES", "ALLOW_EXTERNAL_IMAGES"),
    )
    allow_indexing: bool = Field(
        default=ALLOW_INDEXING,
        validation_alias=AliasChoices("MARKLETTO_ALLOW_INDEXING", "ALLOW_INDEXING"),
    )
    api_docs_enabled: bool = Field(
        default=API_DOCS_ENABLED,
        validation_alias=AliasChoices("MARKLETTO_API_DOCS_ENABLED", "API_DOCS_ENABLED"),
    )
    rate_limit_write_per_minute: int = Field(
        default=RATE_LIMIT_WRITE_PER_MINUTE, ge=1, le=6000,
        validation_alias=AliasChoices(
            "MARKLETTO_RATE_LIMIT_WRITE_PER_MINUTE", "RATE_LIMIT_WRITE_PER_MINUTE"
        ),
    )
    rate_limit_upload_per_minute: int = Field(
        default=RATE_LIMIT_UPLOAD_PER_MINUTE, ge=1, le=6000,
        validation_alias=AliasChoices(
            "MARKLETTO_RATE_LIMIT_UPLOAD_PER_MINUTE", "RATE_LIMIT_UPLOAD_PER_MINUTE"
        ),
    )
    rate_limit_preview_per_minute: int = Field(
        default=RATE_LIMIT_PREVIEW_PER_MINUTE, ge=1, le=6000,
        validation_alias=AliasChoices(
            "MARKLETTO_RATE_LIMIT_PREVIEW_PER_MINUTE", "RATE_LIMIT_PREVIEW_PER_MINUTE"
        ),
    )

    @field_validator("database_url", mode="before")
    @classmethod
    def empty_database_url_is_unset(cls, value):
        if value is None or (isinstance(value, str) and not value.strip()):
            return None
        return value

    @field_validator("database_url")
    @classmethod
    def require_postgresql(cls, value: SecretStr | None) -> SecretStr | None:
        return _validate_database_url(value) if value is not None else None

    @field_validator("public_origin")
    @classmethod
    def require_single_origin(cls, value: AnyHttpUrl) -> AnyHttpUrl:
        if (
            value.path not in (None, "/")
            or value.username is not None
            or value.password is not None
            or value.query is not None
            or value.fragment is not None
        ):
            raise ValueError("Use an origin without credentials, path, query or fragment")
        return value

    @model_validator(mode="after")
    def validate_origin_and_database(self) -> "Settings":
        origin = self.public_origin
        if self.local_http_mode:
            if origin.scheme != "http" or not _is_loopback_host(origin.host):
                raise ValueError(
                    "MARKLETTO_LOCAL_HTTP_MODE requires an http:// localhost or loopback public origin"
                )
        elif origin.scheme != "https":
            raise ValueError("Use an HTTPS origin for public deployments")
        if self.database_url is None:
            if self.database_url_file is None:
                raise ValueError("Set MARKLETTO_DATABASE_URL or MARKLETTO_DATABASE_URL_FILE")
            try:
                value = self.database_url_file.read_text(encoding="utf-8").strip()
            except OSError:
                raise ValueError("MARKLETTO_DATABASE_URL_FILE is not readable") from None
            if not value:
                raise ValueError("MARKLETTO_DATABASE_URL_FILE is empty")
            self.database_url = _validate_database_url(SecretStr(value))
        return self
