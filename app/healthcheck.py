"""Container healthcheck for both HTTP and optional internal HTTPS mode."""

from __future__ import annotations

import json
import os
import ssl
import sys
import urllib.request


def health_url() -> str:
    override = os.environ.get("MARKLETTO_HEALTHCHECK_URL")
    if override:
        return override
    tls = bool(os.environ.get("MARKLETTO_TLS_CERTFILE")) and bool(
        os.environ.get("MARKLETTO_TLS_KEYFILE")
    )
    scheme = "https" if tls else "http"
    port = os.environ.get("MARKLETTO_LISTEN_PORT", "8000")
    return f"{scheme}://127.0.0.1:{port}/health"


def check(timeout: float = 2.0) -> bool:
    url = health_url()
    context = ssl._create_unverified_context() if url.startswith("https://") else None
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
