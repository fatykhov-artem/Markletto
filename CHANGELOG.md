# Changelog

All notable changes to Markletto are documented in this file.

## [Unreleased]

## [0.0.2]

- Configurable AI modes, consent before server inference, OpenAI-compatible Chat Completions, shared generation limits and PostgreSQL daily spending reservations. See [server AI](docs/server-ai.md) before enabling paid inference.

## [0.0.1] - 2026-12-20

First public MVP release.

### Added

- Prebuilt release Docker image, local HTTP Quick Start on `http://localhost:8000`, and automatic first-run secret/database configuration.
- Production Compose deployment with isolated PostgreSQL, persistent volumes, configurable resource limits, and HTTPS reverse-proxy support.
- Semantic version validation, GitHub Actions CI and release workflows, GHCR image publishing, and Docker Compose OCI artifact publishing foundations.
- Cross-platform favicon and web app icons (SVG, PNG, ICO, Apple Touch Icon, and web app manifest) shared by the editor and published articles.
- Registration-free Markdown editor and permanent public article pages.
- ProseMirror visual editor with block insertion/reordering, formatting toolbar, tables, images, and Markdown round-tripping.
- Fenced code blocks with language selection, syntax highlighting, collapse/expand, copy, and editor height controls.
- Undo/redo history with grouped typing, cursor/block boundaries, paste, formatting, images, and code blocks.
- Image upload pipeline with PNG/JPEG/WebP validation, local persistent storage, owner/public access rules, and cleanup command.
- Owner cookie flow (`__Host-markletto-author`) with same-origin write protection, first-publication idempotency, and version conflict detection.
- Public article metadata (title, description, canonical URL, Open Graph) and light/dark article themes.
- Optional local AI writing assistant using WebLLM in a Web Worker, embedded pinned model catalog, model management, conversation history, Edit/Generate modes, and stop/cancel support.
- Responsive editor, mobile bottom navigation, mobile AI sheet, touch block controls, and light/dark editor themes.
- Docker Compose local HTTPS stack with PostgreSQL, automatic Alembic migrations, healthcheck, persistent volumes, and `.env.example`.
- Comprehensive Python, PostgreSQL integration, and Node.js frontend tests.

### Changed

- Local development Compose stack moved to `compose.dev.yaml` (local HTTPS and phone LAN testing); `compose.yaml` now uses the published release image.
- Frontend secure-context checks accept `http://localhost` while keeping HTTPS required for public deployments.

### Security

- Secure HttpOnly author cookies, CSRF/intent checks for writes, JSON body limits, upload/storage limits, path-safe media handling, and strict worker CSP.
- No S3-compatible storage dependency; uploaded files stay on local persistent storage.

### Documentation

- English README with Docker Compose and local development setup, environment variables, application settings, cookie ownership, AI browser requirements, backups, and MVP limitations.
- Third-party license notices for Lucide, Noto Sans, and bundled JavaScript dependencies.
