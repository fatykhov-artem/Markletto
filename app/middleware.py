"""Outermost HTTP security context: request ids, safe 500s and default headers."""

from __future__ import annotations

import re
import secrets

from starlette.datastructures import MutableHeaders
from starlette.responses import JSONResponse

from app.security_log import log_event

REQUEST_ID_PATTERN = re.compile(r"[A-Za-z0-9._-]{8,64}")
DEFAULT_CSP = "default-src 'none'; frame-ancestors 'none'"


class SecurityMiddleware:
    def __init__(self, app, *, local_http_mode: bool = False):
        self.app = app
        self.local_http_mode = local_http_mode

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return await self.app(scope, receive, send)
        state = scope.setdefault("state", {})
        request_id = None
        for key, value in scope.get("headers", []):
            if key.lower() == b"x-request-id":
                candidate = value.decode("latin-1").strip()
                if REQUEST_ID_PATTERN.fullmatch(candidate):
                    request_id = candidate
                break
        request_id = request_id or secrets.token_hex(8)
        state["request_id"] = request_id
        started = False

        async def send_wrapper(message):
            nonlocal started
            if message["type"] == "http.response.start":
                started = True
                headers = MutableHeaders(scope=message)
                headers.setdefault("X-Content-Type-Options", "nosniff")
                headers.setdefault("Referrer-Policy", "no-referrer")
                headers.setdefault("Cache-Control", "private, no-store")
                headers.setdefault(
                    "Permissions-Policy", "camera=(), microphone=(), geolocation=()"
                )
                csp = headers.get("Content-Security-Policy")
                if csp is None:
                    csp = DEFAULT_CSP
                    headers["Content-Security-Policy"] = csp
                if "X-Frame-Options" not in headers and "frame-ancestors https:" not in csp:
                    headers["X-Frame-Options"] = "DENY"
                if (
                    not self.local_http_mode
                    and scope.get("scheme") == "https"
                    and "Strict-Transport-Security" not in headers
                ):
                    headers["Strict-Transport-Security"] = "max-age=31536000"
                headers["X-Request-ID"] = request_id
            await send(message)

        try:
            await self.app(scope, receive, send_wrapper)
        except Exception:
            if started:
                raise
            route = getattr(scope.get("route"), "path", None) or "unmatched"
            log_event("request.error", status=500, route=route, request_id=request_id)
            response = JSONResponse(
                {"detail": "Internal server error"},
                status_code=500,
                headers={"Cache-Control": "no-store"},
            )
            await response(scope, receive, send_wrapper)
