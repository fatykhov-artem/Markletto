#!/usr/bin/env python3
"""Validate that VERSION is the single source of truth for the release."""

from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SEMVER = re.compile(
    r"^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)"
    r"(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)"
    r"(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?"
    r"(?:\+([0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*))?$"
)


def read_version(root: Path = ROOT) -> str:
    return (root / "VERSION").read_text(encoding="utf-8").strip()


def validate(root: Path = ROOT, *, tag: str | None = None) -> tuple[str, list[str]]:
    errors: list[str] = []
    version = read_version(root)
    if not SEMVER.fullmatch(version):
        errors.append(f"VERSION is not valid Semantic Versioning: {version!r}")
    if "+" in version:
        errors.append("VERSION must not include build metadata (+) for container image tags")

    compose = (root / "compose.yaml").read_text(encoding="utf-8")
    compose_versions = set(re.findall(r"\$\{MARKLETTO_VERSION:-([^}]+)\}", compose))
    if compose_versions != {version}:
        errors.append("compose.yaml MARKLETTO_VERSION default does not match VERSION")

    pyproject = (root / "pyproject.toml").read_text(encoding="utf-8")
    match = re.search(r'(?m)^version\s*=\s*"([^"]+)"\s*$', pyproject)
    if not match or match.group(1) != version:
        errors.append("pyproject.toml version does not match VERSION")

    package = json.loads((root / "package.json").read_text(encoding="utf-8"))
    if package.get("version") != version:
        errors.append("package.json version does not match VERSION")

    lock = json.loads((root / "package-lock.json").read_text(encoding="utf-8"))
    if lock.get("version") != version or lock.get("packages", {}).get("", {}).get("version") != version:
        errors.append("package-lock.json version does not match VERSION")

    uv_lock = (root / "uv.lock").read_text(encoding="utf-8")
    uv_match = re.search(r'name = "markletto"\nversion = "([^"]+)"', uv_lock)
    if not uv_match or uv_match.group(1) != version:
        errors.append("uv.lock markletto version does not match VERSION")

    changelog = (root / "CHANGELOG.md").read_text(encoding="utf-8")
    if not re.search(rf"(?m)^## \[{re.escape(version)}\]", changelog):
        errors.append(f"CHANGELOG.md has no ## [{version}] section")

    if tag is not None:
        normalized = tag[1:] if tag.startswith("v") else tag
        if normalized != version:
            errors.append(f"Tag {tag!r} does not match VERSION {version!r}")
    return version, errors


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--tag", help="Git tag (with or without a leading v) expected to match VERSION")
    parser.add_argument("--root", type=Path, default=ROOT)
    args = parser.parse_args(argv)
    version, errors = validate(args.root, tag=args.tag)
    if errors:
        for error in errors:
            print(f"error: {error}", file=sys.stderr)
        return 1
    print(f"Version {version} is consistent.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
