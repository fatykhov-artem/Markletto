"""Shared token-bucket rate limiting for anonymous writes and expensive actions.

Budgets are stored in PostgreSQL so multiple workers/processes share the same
allowance. Requests consume both a per-source-IP bucket and (when a valid
browser session exists) a per-session bucket: rotating session cookies from
one source cannot reset the source budget, while separate clients behind a
small NAT keep reasonable per-session allowance. The database work runs in a
worker thread so a slow database does not block the event loop. When the
database is unavailable the limiter keeps the service available with a bounded
per-process fallback and retries the shared table later.
"""

from __future__ import annotations

import asyncio
import math
import re
import threading
import time
from collections import OrderedDict
from hashlib import sha256

from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session
from starlette.responses import JSONResponse

from app.security_log import log_event

COOKIE_NAME = "__Host-markletto-author"
TOKEN_PATTERN = re.compile(r"[A-Za-z0-9_-]{43}")
UPDATE_PATH = re.compile(r"^/articles/[0-9a-fA-F-]{36}$")
DRAFT_PUBLISH_PATH = re.compile(r"^/drafts/[0-9a-fA-F-]{36}/publish$")
MAX_LOCAL_KEYS = 4096


def classify_rate_limit(method: str, path: str) -> tuple[str, str] | None:
    normalized = path.rstrip("/") or "/"
    if method == "POST":
        if normalized == "/media/images":
            return "upload", "/media/images"
        if normalized == "/preview":
            return "preview", "/preview"
        if normalized in {"/author", "/articles"}:
            return "write", normalized
        if DRAFT_PUBLISH_PATH.fullmatch(normalized):
            return "write", "/drafts/{article_id}/publish"
    if method == "PUT" and UPDATE_PATH.fullmatch(normalized):
        return "write", "/articles/{public_id}"
    return None


def _cookie_token(scope) -> str | None:
    for key, value in scope.get("headers", []):
        if key.lower() != b"cookie":
            continue
        for part in value.decode("latin-1").split(";"):
            name, _, raw = part.strip().partition("=")
            if name == COOKIE_NAME:
                candidate = raw.strip()
                return candidate if TOKEN_PATTERN.fullmatch(candidate) else None
    return None


class SharedRateLimiter:
    def __init__(self, *, budgets: dict[str, int]):
        self.budgets = budgets
        self.engine = None
        self._lock = threading.Lock()
        self._local: OrderedDict[str, tuple[float, float]] = OrderedDict()
        self._db_failed_until = 0.0

    def set_engine(self, engine) -> None:
        self.engine = engine

    def _rule(self, category: str) -> tuple[float, int]:
        per_minute = max(1, int(self.budgets.get(category, 60)))
        capacity = max(1, per_minute // 2)
        rate = per_minute / 60.0
        return rate, capacity

    def _local_consume(self, key: str, rate: float, capacity: float) -> tuple[bool, int]:
        now = time.monotonic()
        with self._lock:
            if key in self._local:
                self._local.move_to_end(key)
            tokens, updated = self._local.get(key, (capacity, now))
            tokens = min(capacity, tokens + max(0.0, now - updated) * rate)
            if tokens >= 1.0:
                tokens -= 1.0
                self._local[key] = (tokens, now)
                allowed, retry = True, 0
            else:
                self._local[key] = (tokens, now)
                wait = max(1, math.ceil((1.0 - tokens) / rate))
                allowed, retry = False, min(wait, 3600)
            while len(self._local) > MAX_LOCAL_KEYS:
                self._local.popitem(last=False)
            return allowed, retry

    def consume(self, category: str, key_suffix: str) -> tuple[bool, int]:
        rate, capacity = self._rule(category)
        key = f"{category}:{key_suffix}"
        engine = self.engine
        if category == "ai":
            # Never grant a process-local fallback for metered requests.
            return self._consume_db(engine, key, rate, capacity)
        if engine is not None and time.monotonic() >= self._db_failed_until:
            try:
                allowed, retry = self._consume_db(engine, key, rate, capacity)
                return allowed, retry
            except SQLAlchemyError:
                self._db_failed_until = time.monotonic() + 5.0
        return self._local_consume(key, rate, capacity)

    def _consume_db(self, engine, key: str, rate: float, capacity: int) -> tuple[bool, int]:
        with Session(engine) as session:
            session.execute(
                text(
                    "INSERT INTO rate_limit_buckets (bucket_key, tokens, updated_at) "
                    "VALUES (:key, :capacity, now()) ON CONFLICT (bucket_key) DO NOTHING"
                ),
                {"key": key, "capacity": float(capacity)},
            )
            tokens = session.execute(
                text(
                    "UPDATE rate_limit_buckets SET "
                    "tokens = LEAST(:capacity, tokens + GREATEST(0, EXTRACT(EPOCH FROM (now() - updated_at))) * :rate) - 1, "
                    "updated_at = now() "
                    "WHERE bucket_key = :key AND "
                    "LEAST(:capacity, tokens + GREATEST(0, EXTRACT(EPOCH FROM (now() - updated_at))) * :rate) >= 1 "
                    "RETURNING tokens"
                ),
                {"key": key, "capacity": float(capacity), "rate": rate},
            ).scalar()
            if tokens is not None:
                session.commit()
                return True, 0
            remaining = session.execute(
                text(
                    "SELECT LEAST(:capacity, tokens + GREATEST(0, EXTRACT(EPOCH FROM (now() - updated_at))) * :rate) "
                    "FROM rate_limit_buckets WHERE bucket_key = :key"
                ),
                {"key": key, "capacity": float(capacity), "rate": rate},
            ).scalar()
            session.rollback()
        deficit = max(0.0, 1.0 - float(remaining or 0.0))
        wait = max(1, math.ceil(deficit / rate))
        return False, min(wait, 3600)

    def resolve_session_id(self, scope) -> str | None:
        """Resolve a valid browser session id for budget keying only."""
        engine = self.engine
        if engine is None or time.monotonic() < self._db_failed_until:
            return None
        token = _cookie_token(scope)
        if not token:
            return None
        try:
            with Session(engine) as session:
                session_id = session.execute(
                    text(
                        "SELECT id FROM browser_sessions WHERE token_hash = :digest "
                        "AND revoked_at IS NULL AND expires_at > now()"
                    ),
                    {"digest": sha256(token.encode("ascii")).digest()},
                ).scalar()
                return str(session_id) if session_id else None
        except SQLAlchemyError:
            self._db_failed_until = time.monotonic() + 5.0
            return None

    def consume_pair(self, category: str, session_id: str | None, host: str) -> tuple[bool, int]:
        keys = [f"ip:{host}"]
        if session_id:
            keys.append(f"session:{session_id}")
        for suffix in keys:
            allowed, retry = self.consume(category, suffix)
            if not allowed:
                return False, retry
        return True, 0

    def consume_request(self, category: str, scope) -> tuple[bool, int]:
        session_id = self.resolve_session_id(scope)
        client = scope.get("client")
        host = client[0] if isinstance(client, (tuple, list)) and client else "unknown"
        return self.consume_pair(category, session_id, host)


def session_id_from_scope(limiter: SharedRateLimiter, scope) -> str | None:
    """Backwards-compatible helper; performs blocking DB work in a worker thread."""
    return limiter.resolve_session_id(scope)


class RateLimitMiddleware:
    """Apply shared budgets before FastAPI reads/parses request bodies."""

    def __init__(self, app, limiter: SharedRateLimiter):
        self.app = app
        self.limiter = limiter

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return await self.app(scope, receive, send)
        classified = classify_rate_limit(scope.get("method", ""), scope.get("path", ""))
        if classified is None:
            return await self.app(scope, receive, send)
        category, route_template = classified
        state = scope.setdefault("state", {})
        allowed, retry = await asyncio.to_thread(self.limiter.consume_request, category, scope)
        if allowed:
            return await self.app(scope, receive, send)
        request_id = state.get("request_id")
        log_event(
            "rate_limit.exceeded",
            status=429,
            route=route_template,
            request_id=request_id,
            reason=category,
        )
        response = JSONResponse(
            {"detail": "Too many requests. Try again later."},
            status_code=429,
            headers={"Retry-After": str(retry), "Cache-Control": "no-store"},
        )
        await response(scope, receive, send)
