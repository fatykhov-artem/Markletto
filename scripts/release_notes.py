#!/usr/bin/env python3
"""Build GitHub Release notes from the matching CHANGELOG section."""

from __future__ import annotations

import argparse
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def changelog_section(changelog: str, version: str) -> str:
    pattern = re.compile(rf"(?ms)^## \[{re.escape(version)}\][^\n]*\n(.*?)(?=^## \[|\Z)")
    match = pattern.search(changelog)
    return match.group(1).strip() if match else ""


def build_notes(version: str, changelog: str, owner: str = "fatykhov-artem") -> str:
    section = changelog_section(changelog, version)
    prerelease = "-" in version.split("+", 1)[0]
    lines = [
        f"# Markletto v{version}",
        "",
        f"Image: `ghcr.io/{owner}/markletto:{version}`",
        "",
        "```sh",
        "docker compose -f oci://ghcr.io/"
        f"{owner}/markletto-compose:{version} up -d",
        "```",
        "",
        "Or pin the image explicitly with `compose.yaml`:",
        "",
        "```sh",
        f"MARKLETTO_IMAGE_OWNER={owner} MARKLETTO_VERSION={version} docker compose up -d",
        "```",
        "",
    ]
    if section:
        lines.extend(["## Changes", "", section, ""])
    if prerelease:
        lines.extend(["This is a pre-release. It does not update the `latest` tag.", ""])
    return "\n".join(lines).rstrip() + "\n"


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("version")
    parser.add_argument("--root", type=Path, default=ROOT)
    parser.add_argument("--owner", default="fatykhov-artem")
    parser.add_argument("--output", type=Path)
    args = parser.parse_args(argv)
    changelog = (args.root / "CHANGELOG.md").read_text(encoding="utf-8")
    notes = build_notes(args.version, changelog, args.owner)
    if not changelog_section(changelog, args.version):
        print(f"error: CHANGELOG.md has no section for {args.version}", file=sys.stderr)
        return 1
    if args.output:
        args.output.write_text(notes, encoding="utf-8")
    else:
        sys.stdout.write(notes)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
