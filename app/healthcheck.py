"""Container healthcheck for HTTP or optional internal HTTPS mode.

The default destination is the container loopback interface. An explicit
override is restricted to loopback hosts so the healthcheck cannot be pointed
at an arbitrary remote endpoint.
"""

from __future__ import annotations

import json
import os
import ssl
import sys
import urllib.request
from ipaddress import ip_address
from urllib.parse import urlsplit


def _is_loopback(host: str | None) -> bool:
    if not host:
        return False
    if host.lower() == "localhost":
        return True
    try:
        return ip_address(host.strip("[]")).is_loopback
    except ValueError:
        return False


def health_url() -> str:
    override = os.environ.get("MARKLETTO_HEALTHCHECK_URL")
    if override:
        parsed = urlsplit(override)
        if parsed.scheme not in {"http", "https"} or not _is_loopback(parsed.hostname):
            raise ValueError("MARKLETTO_HEALTHCHECK_URL must target a loopback host")
        return override
    tls = bool(os.environ.get("MARKLETTO_TLS_CERTFILE")) and bool(
        os.environ.get("MARKLETTO_TLS_KEYFILE")
    )
    scheme = "https" if tls else "http"
    port = os.environ.get("MARKLETTO_LISTEN_PORT", "8000")
    return f"{scheme}://127.0.0.1:{port}/health"


def check(timeout: float = 2.0) -> bool:
    url = health_url()
    parsed = urlsplit(url)
    context = None
    if url.startswith("https://"):
        # Internal TLS can use a self-signed development certificate; the
        # destination is restricted to loopback by health_url().
        context = ssl._create_unverified_context()
    if parsed.hostname and not _is_loopback(parsed.hostname):
        raise ValueError("Healthcheck destination must be loopback")
    with urllib.request.urlopen(url, context=context, timeout=timeout) as response:
        if response.status != 200:
            return False
        payload = json.load(response)
    return isinstance(payload, dict) and payload.get("status") == "ok"


def main() -> int:
    try:
        healthy = check()
    except Exception as error:  # noqa: BLE001 - healthcheck reports a concise failure
        print(f"healthcheck failed: {type(error).__name__}", file=sys.stderr)
        return 1
    return 0 if healthy else 1


if __name__ == "__main__":
    raise SystemExit(main())
