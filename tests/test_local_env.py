import hashlib
import importlib.util
import urllib.parse
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
SPEC = importlib.util.spec_from_file_location("local_env", ROOT / "scripts" / "local_env.py")
local_env = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(local_env)


def test_source_inventory_covers_build_inputs_and_excludes_generated_artifacts():
    files = set(local_env.source_files())
    for required in (
        "app/editor/index.mjs",
        "app/editor/ai/worker.mjs",
        "app/styles/tailwind.css",
        "app/static/editor/visual-editor.css",
        "app/templates/base.html",
        "app/main.py",
    ):
        assert required in files
    assert not files & local_env.GENERATED_FILES


def test_verify_sources_detects_a_changed_runtime_input(monkeypatch):
    monkeypatch.setattr(local_env, "container_hashes", lambda paths: {path: "stale" for path in paths})
    with pytest.raises(RuntimeError, match="container source hash mismatch"):
        local_env.verify_sources()


def test_compose_healthcheck_checks_application_health_endpoint(monkeypatch):
    from app import healthcheck as healthcheck_module

    compose = (ROOT / "compose.dev.yaml").read_text(encoding="utf-8")
    assert 'test: ["CMD", "python", "-m", "app.healthcheck"]' in compose
    assert "MARKLETTO_TLS_CERTFILE: /tls/cert.pem" in compose
    assert "MARKLETTO_TLS_KEYFILE: /tls/key.pem" in compose
    monkeypatch.setenv("MARKLETTO_TLS_CERTFILE", "/tls/cert.pem")
    monkeypatch.setenv("MARKLETTO_TLS_KEYFILE", "/tls/key.pem")
    monkeypatch.delenv("MARKLETTO_HEALTHCHECK_URL", raising=False)
    assert healthcheck_module.health_url() == "https://127.0.0.1:8000/health"
    monkeypatch.delenv("MARKLETTO_TLS_CERTFILE")
    monkeypatch.delenv("MARKLETTO_TLS_KEYFILE")
    assert healthcheck_module.health_url() == "http://127.0.0.1:8000/health"


def test_verify_accepts_page_without_optional_ai_worker(monkeypatch, capsys):
    contents = {
        "app/static/editor/visual-editor.js": b"editor bundle",
        "app/static/css/design-system.css": b"design system",
        "app/static/css/tailwind.css": b"tailwind",
    }
    hashes = {path: hashlib.sha256(content).hexdigest() for path, content in contents.items()}
    html = (
        f'<link href="https://localhost:8000/static/css/design-system.css?v={hashes["app/static/css/design-system.css"][:12]}">'
        f'<link href="https://localhost:8000/static/css/tailwind.css?v={hashes["app/static/css/tailwind.css"][:12]}">'
        f'<script src="https://localhost:8000/static/editor/visual-editor.js?v={hashes["app/static/editor/visual-editor.js"][:12]}"></script>'
    )
    by_path = {
        "/static/editor/visual-editor.js": "app/static/editor/visual-editor.js",
        "/static/css/design-system.css": "app/static/css/design-system.css",
        "/static/css/tailwind.css": "app/static/css/tailwind.css",
    }

    def fake_fetch(url):
        if url == "https://localhost:8000/":
            return html.encode(), {}
        path = by_path[urllib.parse.urlsplit(url).path]
        return contents[path], {"cache-control": "no-cache"}

    monkeypatch.setattr(local_env, "verify_sources", lambda: 5)
    monkeypatch.setattr(local_env, "container_hashes", lambda paths: {path: hashes[path] for path in paths if path in hashes})
    monkeypatch.setattr(local_env, "fetch", fake_fetch)
    local_env.verify_source_and_assets("https://localhost:8000/")
    assert "Verified 3 frontend assets" in capsys.readouterr().out
