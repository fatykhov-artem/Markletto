# Markletto

Markletto is a small, registration-free Markdown publishing app inspired by [Telegraph](https://telegra.ph/). Write in a visual editor and publish an article at a permanent public URL. The first public release is **v0.0.1** (pre-release MVP).

## Features

- Visual Markdown editor built on ProseMirror: headings, bold, italic, strikethrough, underline, links, lists, quotes, tables, images, horizontal rules, and fenced code blocks with syntax highlighting and copy/expand controls.
- Block menu (`+`) for inserting blocks, block drag/reorder, a formatting toolbar, and undo/redo with up to 100 logical operations.
- Image uploads with PNG, JPEG, and WebP validation. Images are stored locally and become publicly readable only after publication.
- Permanent public article URLs with server-rendered title, description, canonical URL, and Open Graph metadata.
- Owner editing on the public URL using a browser cookie; no accounts or passwords.
- First-publication idempotency and versioned updates with conflict detection.
- Light and dark themes for the editor and public article pages.
- Optional local AI writing assistant powered by WebLLM in the browser, with an embedded model catalog and install/delete management.
- Responsive mobile and desktop editor, including a mobile bottom sheet for the AI panel and touch-friendly block controls.

## Technology stack

- **Backend:** Python 3.12+, FastAPI, Uvicorn, SQLAlchemy 2, psycopg 3, PostgreSQL, Alembic, Jinja2.
- **Markdown and media:** markdown-it-py, nh3, Pygments, Pillow.
- **Frontend:** vanilla JavaScript, ProseMirror, CodeMirror 6, Tailwind CSS 4, Lucide SVG icons, Noto Sans font.
- **Optional local AI:** WebLLM 0.2.89 in a dedicated Web Worker, with a pinned model catalog.
- **Tooling:** `uv` for Python, Node.js and npm for frontend builds, Docker Compose for the local stack.

## System requirements

- **Docker Compose path:** Docker with Compose v2, and a modern browser with Web Locks support. A locally trusted HTTPS certificate for `localhost` is required for publishing (the app serves HTTPS on loopback).
- **Local development:** Python 3.12+, [uv](https://docs.astral.sh/uv/), Node.js 22+ with npm, and PostgreSQL 17 (or the PostgreSQL service from Compose).
- **Local AI (optional):** A Chromium-based browser or another browser with WebGPU, Web Workers, Web Locks, and a secure context (HTTPS). FP16 models additionally require the `shader-f16` WebGPU feature. No WebLLM model is downloaded at application startup; models are downloaded only when selected by the user.

No AI agents or pre-downloaded WebLLM models are required to run Markletto.

## Quick start with Docker Compose

The Compose stack exposes HTTPS on loopback only (`127.0.0.1`) and runs Alembic migrations before starting Uvicorn.

1. Copy `.env.example` to `.env` and replace both `replace_me` placeholders with the same random hex password. For example, generate one with `openssl rand -hex 24` (or `python -c "import secrets; print(secrets.token_hex(24))"`). Do not commit `.env`.
2. Create a trusted local certificate for `localhost` and place the files at `certs/cert.pem` and `certs/key.pem`. With [mkcert](https://github.com/FiloSottile/mkcert):

   ```sh
   mkdir -p certs
   mkcert -install
   mkcert -cert-file certs/cert.pem -key-file certs/key.pem localhost
   ```

   On native Linux with bind mounts, make sure the app's UID/GID `10001:10001` can read the key (for example `sudo chgrp 10001 certs/key.pem && chmod 640 certs/key.pem`). Never make the private key world-readable or publish it.
3. Start the stack:

   ```sh
   docker compose up --build -d --wait
   ```

   Alternatively, run `python scripts/local_env.py run` (on Windows `.venv/Scripts/python.exe scripts/local_env.py run`) to build, wait for `/health`, verify source hashes, and check that served frontend assets match the container.
4. Open <https://localhost:8000/> in a browser that trusts the local certificate. The container healthcheck calls `https://127.0.0.1:8000/health`, which checks PostgreSQL connectivity.

PostgreSQL and uploaded media are initialized from scratch on first start. The Compose project uses two named volumes:

- `pgdata` for PostgreSQL data;
- `media` for uploaded images, mounted at `/data/media`.

The `.env.example` PostgreSQL values initialize a **new** volume only; changing them later does not change credentials on an existing volume. Markletto does not require S3-compatible storage or credentials: images are stored in the local `media` volume (or `MARKLETTO_MEDIA_DIR` for non-Compose runs). Back up both volumes together.

If a local port is already in use, set `MARKLETTO_HTTPS_PORT` and `MARKLETTO_POSTGRES_PORT` in `.env`. Keep `MARKLETTO_PUBLIC_ORIGIN` in sync with the browser URL when changing the hostname or external port.

## Local development

1. Install Python and Node dependencies:

   ```sh
   uv sync --locked
   npm ci
   ```

2. Build frontend assets. The generated files are committed for Docker/server runtime, but rebuild them after changing `app/editor/` or styles:

   ```sh
   npm run build:editor
   npm run build:css
   ```

3. Start PostgreSQL. The simplest option is to reuse the Compose database container:

   ```sh
   docker compose up -d db
   ```

   Use a separate database when running tests. For host-side development, point `MARKLETTO_DATABASE_URL` at the published loopback port, for example `postgresql+psycopg://markletto:<password>@127.0.0.1:55440/markletto`, and set `MARKLETTO_MEDIA_DIR=var/media`. Environment variables override values from `.env`.

4. Apply migrations and start the HTTPS development server:

   ```sh
   uv run --locked alembic upgrade head
   uv run --locked uvicorn app.main:create_app --factory \
     --host 127.0.0.1 --port 8000 --no-proxy-headers \
     --ssl-certfile certs/cert.pem --ssl-keyfile certs/key.pem
   ```

   Open <https://localhost:8000/>. HTTPS is required for browser author cookies and image uploads. A plain HTTP server may serve read-only pages, but write actions will be rejected.

5. Run the automated checks:

   ```sh
   npm test
   uv run --locked pytest
   ```

   PostgreSQL integration tests are skipped unless `MARKLETTO_TEST_DATABASE_URL` is set to a separate database whose name ends with `_test`. The test suite never uses `MARKLETTO_DATABASE_URL` as a fallback.

## Keyboard shortcuts

The editor registers shortcuts through one ProseMirror-aligned mechanism and uses the same formatting commands as the floating toolbar. Shortcuts ignore IME/composition input, unrelated form fields, and code blocks where the operation is unavailable. `Mod` is `Ctrl` on Windows/Linux and `Cmd` on macOS; `Alt` is `Option` on macOS.

| Action | Windows/Linux | macOS |
| --- | --- | --- |
| Bold | `Ctrl+B` | `Cmd+B` |
| Italic | `Ctrl+I` | `Cmd+I` |
| Underline | `Ctrl+U` | `Cmd+U` |
| Strikethrough | `Ctrl+Shift+S` | `Cmd+Shift+S` |
| Link popover | `Ctrl+K` | `Cmd+K` |
| Undo | `Ctrl+Z` | `Cmd+Z` |
| Redo | `Ctrl+Shift+Z`, `Ctrl+Y` | `Cmd+Shift+Z`, `Cmd+Y` |
| Paragraph | `Ctrl+Alt+0` | `Cmd+Option+0` |
| Heading 1–4 | `Ctrl+Alt+1` … `Ctrl+Alt+4` | `Cmd+Option+1` … `Cmd+Option+4` |
| Numbered list | `Ctrl+Shift+7` | `Cmd+Shift+7` |
| Bulleted list | `Ctrl+Shift+8` | `Cmd+Shift+8` |
| Code block | `Ctrl+Alt+C` | `Cmd+Option+C` |
| Ask AI | `Alt+I` | `Control+L` |
| Paste without formatting | `Ctrl+Shift+V` | `Cmd+Shift+V` |

Formatting shortcuts toggle on repeated use where supported and can be undone/redone as single history operations. Lists and code blocks convert the selected paragraph/heading blocks and toggle back; unsupported blocks such as tables or images are left unchanged. Links open the existing link popover and require a text selection.

Ask AI opens the existing panel: with a selection it fills **Selected text** and focuses the prompt; without a selection it keeps the current insertion point in generate mode. An already open panel is not closed, its context is updated for a new selection, and focus moves to the prompt. When no model is ready the panel opens its model picker. If AI is disabled (`AI_ENABLED=false`), the shortcut is not intercepted. Inside the panel, `Enter` sends, `Shift+Enter` inserts a new line, and `Esc` stops generation.

On Windows/Linux the AI shortcut is `Alt+I` (matching Microsoft Word Copilot); `Ctrl+L` is intentionally not used there because browsers reserve it for the address bar. On macOS the shortcut is `Control+L` (`Cmd+L` remains the browser address bar). Editor shortcuts consume the keystroke only while focus is in the editor (or the AI prompt), so browser and page shortcuts outside those contexts keep their native behavior; unsupported blocks such as code blocks still allow the code-block toggle to convert back.

Native browser editing remains intact: Select All, Copy, Cut, Paste, Enter/Shift+Enter, Backspace/Delete, and arrow/Shift+arrow navigation are not intercepted. Markdown typing shortcuts (headings H1–H4, bold, italic, strikethrough, bulleted/numbered lists, quotes, dividers, fenced code blocks) and Markdown paste conversion keep their two-step history, so Undo after auto-conversion restores the literal Markdown symbols. Tooltips for Bold, Italic, Underline, Link, and Ask AI show the shortcut for the current operating system.

## Environment variables

All settings are read from the environment or `.env`. The Compose service passes the settings below through to the application.

| Variable | Default | Purpose |
| --- | --- | --- |
| `MARKLETTO_POSTGRES_DB` | `markletto` | Database created for a new Compose PostgreSQL volume. |
| `MARKLETTO_POSTGRES_USER` | `markletto` | Database user created for a new Compose volume. |
| `MARKLETTO_POSTGRES_PASSWORD` | required | Password for a new Compose volume; use the same password in the DSN. |
| `MARKLETTO_POSTGRES_PORT` | `55440` | Loopback port exposed for host-side database tools. |
| `MARKLETTO_DATABASE_URL` | required | SQLAlchemy DSN using `postgresql+psycopg://` and an explicit database name. Inside Compose use host `db:5432`. URL-encode special characters. |
| `MARKLETTO_PUBLIC_ORIGIN` | `https://localhost:8000` | Exact public HTTPS origin (no path, query, credentials, or fragment) used for writes, permanent links, and metadata. |
| `MARKLETTO_HTTPS_PORT` | `8000` | Loopback HTTPS port published by Compose. |
| `MARKLETTO_TLS_DIR` | `./certs` | Host directory containing `cert.pem` and `key.pem` for Compose. |
| `MARKLETTO_MEDIA_DIR` | `var/media` (Compose: `/data/media`) | Persistent directory for uploaded images outside the static directory. |
| `AI_ENABLED` | `true` | Enables AI controls and the local AI worker. `false` hides/disables AI editing controls and returns 404 for the worker; the dock AI button remains visible and disabled. |
| `DEFAULT_THEME` | `dark` | Default editor theme: `dark` or `light`. Public article pages default to dark and accept `?theme=light` independently. |
| `THEME_SWITCHER_ENABLED` | `true` | Shows the editor theme switcher. When `false`, `DEFAULT_THEME` overrides saved editor preferences. |
| `TITLE_MAX_LENGTH` | `100` | Maximum title length for editor and server validation (1–200). Existing longer articles are not truncated. |
| `AUTHOR_NAME_MAX_LENGTH` | `50` | Maximum author name length for editor and server validation (1–120). |
| `MAX_JSON_BODY_BYTES` | `4194304` | Maximum JSON request body accepted before parsing (4 MiB); larger bodies receive `413`. |
| `MAX_IMAGE_UPLOAD_BYTES` | `5242880` | Maximum incoming image size (5 MiB). |
| `MAX_MEDIA_STORAGE_BYTES` | `536870912` | Maximum total size of files in the media directory (512 MiB). |
| `MEDIA_ORPHAN_MIN_AGE_HOURS` | `24` | Minimum age of unused uploads considered by `python -m app.media_cleanup`. |
| `MARKLETTO_TEST_DATABASE_URL` | unset | Dedicated PostgreSQL test DSN; database name must end with `_test`. |

### Application settings

- **AI enabled:** `AI_ENABLED=false` hides AI editing controls, leaves the dock AI button visible but disabled, and disables the worker route (`404`). It does not require any model files.
- **Theme:** `DEFAULT_THEME=dark|light` controls the initial editor theme; `THEME_SWITCHER_ENABLED=false` hides the editor switcher. Public article pages default to dark and accept `?theme=light` independently of editor preferences.
- **Field limits:** title and author limits are passed to the editor and enforced by all write endpoints. Existing records longer than a newly lowered limit are not modified unless that field is edited.
- **Request/media limits:** JSON body limits apply before FastAPI parses a request; image upload and storage limits are enforced by the media pipeline.

## Local AI with WebLLM

The **AI** button in the bottom dock opens the unified Ask AI panel. AI is optional: the editor, publishing, images, code blocks, themes, and public reading work without it. No model is downloaded on page load or startup.

- When no model is ready, choose a model from the embedded catalog and click **Install** (or **Use model** if it is already cached). Model files come from pinned Hugging Face/GitHub URLs and are stored in the browser's Cache Storage by WebLLM.
- The catalog contains pinned model builds (Qwen 3.5/3/2.5/2, Ministral 3, DeepSeek R1 Distill, Phi 3.5 Mini, Gemma 4 E2B; recommended models are listed first). Download sizes are shown in decimal MB/GB; `Downloaded` requires all required model files to be cached. `Free space` is based on `navigator.storage.estimate()` and is not GPU memory.
- Models can be deleted from the catalog with the trash button and confirmation; shared WASM resources are preserved when another cached model uses them. Interrupted downloads can be removed and retried. A warning is shown before installation when known download size exceeds free storage.
- The panel opens from the dock AI button, **Edit with AI** in the formatting toolbar, or **Generate with AI** in the **+** menu. **Change** switches models while preserving context, draft, and target. **Stop** interrupts generation without unloading the model.
- Conversation history is kept only in the browser, scoped to the current article/draft, capped at 40 messages, and never sent to the Markletto backend or shown on public article pages. **Clear** removes only conversation history. The greeting shown for an empty conversation is not sent to the model.
- Local inference runs in a dedicated Web Worker. Only the instruction, conversation messages within the model budget, and (for editing) the selected Markdown are sent to the local model. AI edits are undone/redone through the editor history and become public only after **Publish**.

**Browser requirements for AI:** HTTPS/secure context, WebGPU with a compatible adapter, Web Workers, Web Locks, and sufficient browser storage for the chosen model. FP16 models require WebGPU `shader-f16`. A missing GPU or unsupported browser shows the existing error state; the rest of Markletto remains usable. `AI_ENABLED=false` disables AI without downloading or checking models.

## Article ownership through cookie

There are no accounts or login screens. The first publish creates an author identity and sets a `__Host-markletto-author` cookie (`Secure`, `HttpOnly`, `SameSite=Lax`, `Path=/`, valid for 365 days). The same browser can edit the article at its public URL; other visitors see the published read-only page. The server validates the owner cookie and same-origin write headers for mutations.

Clearing cookies, using another browser/device, or cookie expiry makes editing access unrecoverable; save the article URL and keep the browser profile/cookie if you need future edits. First-publication requests use a browser-generated idempotency key (`X-Markletto-Publish-Key`) so a lost response does not create a duplicate article; republishing uses `If-Match` and reports version conflicts instead of silently overwriting.

## Data, backups, and media cleanup

Uploaded images are not deleted automatically. Remove old uploads not referenced by any published article or saved draft with:

```sh
python -m app.media_cleanup --dry-run
python -m app.media_cleanup
```

`--older-than-hours N` overrides `MEDIA_ORPHAN_MIN_AGE_HOURS`. Back up PostgreSQL and the media volume together before cleanup. Files referenced by published articles or drafts, recent uploads, and unknown files are preserved.

For a consistent backup, stop writes (`docker compose stop app`), dump PostgreSQL with `pg_dump`, copy `/data/media` from the app container, and keep `.env`/TLS material separate. On update, leave the existing `pgdata` and `media` volumes in place and run `docker compose up --build --wait` with the same Compose project name; do not use `docker compose down -v`.

## Version and release

The current release is **v0.0.1**, the first public MVP pre-release. See [CHANGELOG.md](CHANGELOG.md) for release notes.

## MVP limitations

- No accounts, article dashboard, deletion, unpublishing, version history, collaboration, or autosave.
- Editing access depends on the owner cookie as described above; there is no recovery flow.
- Uploaded media uses local filesystem storage; S3-compatible storage, CDN, and image processing pipelines are not included.
- The built-in Compose stack binds to loopback and has no application-level rate limiter. Put a rate-limiting reverse proxy in front before exposing it publicly, in addition to `MAX_JSON_BODY_BYTES` and media limits.
- External HTTPS images display in articles, but social cards use the first available public Markletto upload. The loopback instance is not reachable by external social crawlers; cards omit the image when no suitable upload exists.
- Browser smoke tests and real WebGPU model inference require an external browser/GPU environment; mocked worker tests do not replace real WebGPU verification.

## Credits and license

Markletto is released under the [MIT License](LICENSE), Copyright 2026 Artem Fatykhov.

The interface follows the minimal editor design of [Telegraph](https://telegra.ph/) as a design reference; the Markletto implementation is independent. Bundled icons are based on [Lucide](https://lucide.dev) (ISC) and the bundled font is Noto Sans (SIL Open Font License); see `app/static/icons/markletto/LICENSE-LUCIDE.txt`, `app/static/fonts/noto-sans/OFL.txt`, and bundled dependency notices in `app/static/editor/THIRD-PARTY.txt`.
