#!/usr/bin/env python3
"""Build and verify Markletto's local Docker Compose environment."""

from __future__ import annotations

import hashlib
import json
import re
import ssl
import subprocess
import sys
import time
import urllib.parse
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
GENERATED_FILES = {
    "app/static/editor/visual-editor.js",
    "app/static/editor/THIRD-PARTY.txt",
    "app/static/css/tailwind.css",
    "app/editor_runtime/local-ai-worker.js",
}
COMPOSE_ARGS = ("-f", "compose.dev.yaml")
COPY_INPUTS = ("LICENSE", "VERSION", "alembic.ini")
CONTAINER_BUILT_FILES = (
    "app/static/editor/visual-editor.js",
    "app/static/css/design-system.css",
    "app/static/css/tailwind.css",
    "app/editor_runtime/local-ai-worker.js",
)
HTML_ASSETS = (
    ("visual-editor.js", "app/static/editor/visual-editor.js", True, True),
    ("design-system.css", "app/static/css/design-system.css", True, True),
    ("tailwind.css", "app/static/css/tailwind.css", True, True),
    ("local-ai-worker.js", "app/editor_runtime/local-ai-worker.js", False, False),
)


def run(args: list[str], *, capture: bool = False, timeout: int | None = None) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        args,
        cwd=ROOT,
        check=True,
        text=True,
        capture_output=capture,
        timeout=timeout,
    )


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def fetch(url: str, timeout: int = 15) -> tuple[bytes, dict[str, str]]:
    context = ssl._create_unverified_context()
    request = urllib.request.Request(url, headers={"Cache-Control": "no-cache"})
    with urllib.request.urlopen(request, context=context, timeout=timeout) as response:
        return response.read(), {key.lower(): value for key, value in response.headers.items()}


def local_url() -> str:
    output = run(["docker", "compose", *COMPOSE_ARGS, "port", "app", "8000"], capture=True).stdout.strip()
    if not output:
        raise RuntimeError("docker compose did not report the published app port")
    address = output.splitlines()[0].strip()
    port = address.rsplit(":", 1)[-1]
    if not port.isdigit():
        raise RuntimeError(f"unexpected app port mapping: {address}")
    return f"https://localhost:{port}/"


def report_tls_trust(base_url: str) -> None:
    """Report whether the local certificate is also trusted by this host."""
    try:
        with urllib.request.urlopen(
            urllib.parse.urljoin(base_url, "health"),
            context=ssl.create_default_context(),
            timeout=5,
        ) as response:
            response.read()
    except Exception:  # noqa: BLE001 - informational check; browser trust is separate
        print(
            "TLS note: this host's Python does not trust the local certificate; "
            "verify that the browser trusts it before using the UI."
        )


def wait_for_health(base_url: str, attempts: int = 20) -> None:
    last_error: Exception | None = None
    for _ in range(attempts):
        try:
            body, _ = fetch(urllib.parse.urljoin(base_url, "health"))
            if json.loads(body.decode("utf-8")).get("status") == "ok":
                return
        except Exception as error:  # noqa: BLE001 - healthcheck retries network errors
            last_error = error
        time.sleep(1)
    raise RuntimeError(f"application health check failed: {last_error}")


def container_hashes(paths: tuple[str, ...]) -> dict[str, str]:
    result = run(
        ["docker", "compose", *COMPOSE_ARGS, "exec", "-T", "app", "sha256sum", *(f"/app/{path}" for path in paths)],
        capture=True,
    )
    hashes: dict[str, str] = {}
    for line in result.stdout.splitlines():
        parts = line.split()
        if len(parts) >= 2:
            hashes[parts[1].removeprefix("/app/")] = parts[0]
    return hashes


def source_files() -> tuple[str, ...]:
    paths = [*COPY_INPUTS]
    for directory in ("app", "migrations"):
        for path in sorted((ROOT / directory).rglob("*")):
            if not path.is_file():
                continue
            relative = path.relative_to(ROOT).as_posix()
            if relative in GENERATED_FILES or "__pycache__" in path.parts or path.suffix in {".pyc", ".pyo"}:
                continue
            paths.append(relative)
    return tuple(paths)


def verify_sources() -> int:
    files = source_files()
    container = container_hashes(files)
    for source in files:
        local_hash = sha256_bytes((ROOT / source).read_bytes())
        if local_hash != container.get(source):
            raise RuntimeError(f"container source hash mismatch for {source}")
    return len(files)


def verify_source_and_assets(base_url: str) -> None:
    source_count = verify_sources()

    html, _ = fetch(base_url)
    html_text = html.decode("utf-8")
    asset_urls = sorted(set(re.findall(r'(?:src|href)="([^"]*?/static/[^"]+)"', html_text)))
    worker_match = re.search(r'data-worker-url="([^"]+)"', html_text)
    if worker_match:
        asset_urls.append(worker_match.group(1))

    built_hashes = container_hashes(CONTAINER_BUILT_FILES)
    checked = 0
    for marker, container_path, versioned, required in HTML_ASSETS:
        matches = [url for url in asset_urls if marker in urllib.parse.urlsplit(url).path]
        if not matches:
            if required:
                raise RuntimeError(f"running page does not reference {marker}")
            continue
        for asset_url in matches:
            absolute = urllib.parse.urljoin(base_url, asset_url)
            body, headers = fetch(absolute)
            digest = sha256_bytes(body)
            if digest != built_hashes.get(container_path):
                raise RuntimeError(f"served asset does not match container file: {container_path}")
            if "no-cache" not in headers.get("cache-control", ""):
                raise RuntimeError(f"missing Cache-Control: no-cache for {absolute}")
            if versioned:
                version = urllib.parse.parse_qs(urllib.parse.urlsplit(absolute).query).get("v", [""])[0]
                if not re.fullmatch(r"[0-9a-f]{12}", version):
                    raise RuntimeError(f"missing content version for {absolute}")
                if not digest.startswith(version):
                    raise RuntimeError(f"content version mismatch for {absolute}")
            checked += 1
    if checked == 0:
        raise RuntimeError("no frontend assets were verified")
    print(f"Verified {checked} frontend assets and {source_count} source files.")


def main(argv: list[str]) -> int:
    action = argv[1] if len(argv) > 1 else "run"
    if action not in {"run", "verify"}:
        print("Usage: python scripts/local_env.py [run|verify]", file=sys.stderr)
        return 2
    if action == "run":
        run(["docker", "compose", *COMPOSE_ARGS, "up", "-d", "--build", "--wait"])
    base_url = local_url()
    wait_for_health(base_url)
    report_tls_trust(base_url)
    verify_source_and_assets(base_url)
    print(f"Markletto is ready at {base_url}")
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main(sys.argv))
    except Exception as error:  # noqa: BLE001 - report a concise startup failure
        print(f"Local environment check failed: {error}", file=sys.stderr)
        raise SystemExit(1)
