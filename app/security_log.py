"""Structured, privacy-preserving security events.

Only explicit scalar fields are logged: timestamp, event type, numeric status,
route template, request identifier and a short reason code. Request bodies,
cookies, tokens, query strings, headers, file paths, DSNs and article content
must never be passed to this module.
"""

from __future__ import annotations

import json
import logging
import re
import sys
import threading
import time
from datetime import UTC, datetime

logger = logging.getLogger("markletto.security")
_SAFE = re.compile(r"[A-Za-z0-9_.:/{}\-]{1,120}")
_lock = threading.Lock()
_windows: dict[tuple[str, str, str], tuple[float, int, int]] = {}
WINDOW_SECONDS = 10.0
MAX_PER_WINDOW = 40


def configure_security_logging(stream=None) -> None:
    """Emit JSON security lines to stdout even when the root logger is WARNING.

    Uvicorn configures only its own loggers, so without an explicit handler
    INFO records from markletto.security would be dropped in the container.
    Propagation stays enabled so test/caplog handlers and operator-installed
    formatters still receive the records.
    """
    logger.setLevel(logging.INFO)
    if not any(getattr(handler, "_markletto_security", False) for handler in logger.handlers):
        handler = logging.StreamHandler(stream if stream is not None else sys.stdout)
        handler.setFormatter(logging.Formatter("%(message)s"))
        handler.setLevel(logging.INFO)
        handler._markletto_security = True
        logger.addHandler(handler)
    logger.propagate = True


def safe_value(value: object, fallback: str = "unknown") -> str:
    text = str(value)
    return text if _SAFE.fullmatch(text) else fallback


def log_event(
    event: str,
    *,
    status: int | None = None,
    route: str | None = None,
    request_id: str | None = None,
    reason: str | None = None,
    count: int | None = None,
) -> None:
    key = (safe_value(event), safe_value(route or "unknown"), safe_value(status if status is not None else "na"))
    now = time.monotonic()
    suppressed = 0
    with _lock:
        started, used, previous_suppressed = _windows.get(key, (now, 0, 0))
        if now - started >= WINDOW_SECONDS:
            suppressed = previous_suppressed + used if used > MAX_PER_WINDOW else 0
            started, used = now, 0
        if used >= MAX_PER_WINDOW:
            _windows[key] = (started, used + 1, previous_suppressed)
            return
        used += 1
        _windows[key] = (started, used, previous_suppressed)
        if used == MAX_PER_WINDOW and previous_suppressed:
            suppressed = previous_suppressed
        if used == 1 and now - started < 0.001 and previous_suppressed:
            suppressed = 0
    record: dict[str, object] = {
        "time": datetime.now(UTC).isoformat(),
        "type": safe_value(event),
        "route": safe_value(route or "unknown"),
        "request_id": safe_value(request_id or "-", "-"),
    }
    if status is not None:
        record["status"] = int(status)
    if reason:
        record["reason"] = safe_value(reason)
    if count is not None:
        record["count"] = int(count)
    if suppressed:
        record["suppressed"] = suppressed
    logger.info("%s", json.dumps(record, ensure_ascii=False, separators=(",", ":")))


def log_request_event(request, event: str, **fields) -> None:
    state = getattr(request, "state", None)
    request_id = getattr(state, "request_id", None) if state is not None else None
    route = None
    scope = getattr(request, "scope", None)
    if isinstance(scope, dict):
        route_obj = scope.get("route")
        route = getattr(route_obj, "path", None)
        if not route:
            route = fields.pop("route_template", "unmatched")
        if request_id is None:
            request_id = (scope.get("state") or {}).get("request_id")
    else:
        fields.pop("route_template", None)
    log_event(event, route=route, request_id=request_id, **fields)


def reset_dedupe() -> None:
    with _lock:
        _windows.clear()


configure_security_logging()
