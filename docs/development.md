# Development

[Back to Markletto](../README.md)

## Technology stack

- **Backend:** Python 3.12+, FastAPI, Uvicorn, SQLAlchemy 2, psycopg 3, PostgreSQL, Alembic, Jinja2.
- **Markdown and media:** markdown-it-py, nh3, Pygments, Pillow.
- **Frontend:** vanilla JavaScript, ProseMirror, CodeMirror 6, Tailwind CSS 4, Lucide SVG icons, Noto Sans font.
- **Optional local AI:** WebLLM 0.2.89 in a dedicated Web Worker, with a pinned model catalog.
- **Tooling:** `uv` for Python, Node.js and npm for frontend builds, Docker Compose for the local stack.

## Markdown round trips

The editor (`app/editor/markdown.mjs`) and reader (`app/markdown.py`) use
the CommonMark presets of markdown-it and markdown-it-py. The reference is
[CommonMark 0.31.2](https://spec.commonmark.org/0.31.2/), with
[GFM tables](tables.md) and double-tilde strikethrough. This is not a full
GFM or raw HTML renderer.

- ATX headings support levels 1–6, including typed prefixes. Setext supports
  levels 1–2. The existing menus and keyboard commands offer levels 1–4;
  no additional type sizes or controls are defined for levels 5–6.
- Lists and quotes can contain headings, paragraphs, nested lists and quotes,
  thematic breaks, tables, fenced or indented code. List starts and direct
  paragraph tightness are significant.
- Quote and list nesting is limited to 10 container levels in the editor.
  Block quotes, bulleted lists and numbered lists share the same counter;
  nested list items do not add another level. Typing, Tab and list tools keep
  the current level when an eleventh level would be created. Markdown paste is
  clamped to the available depth by unwrapping excess containers while
  retaining their text. Existing documents deeper than 10 open unchanged and
  can still be reduced; only visual indentation beyond level 10 is capped.
  The Markdown parsers are bounded at `maxNesting=256`, which is enough for
  100 nested lists plus inline tokens without truncating allowed content.
- Inline content supports emphasis, strong emphasis, code, images, links
  (including linked images), angle-bracket autolinks, and controlled
  `<u>` and `<br>` syntax. Bare domains are not automatically linked.
  Raw HTML is escaped; URL, image and sanitization policies still apply.
- A soft break displays as whitespace. A hard break stays in its block.
  One blank line separates sibling blocks. Extra lines between blocks,
  including inside a quote or list item, become empty paragraphs. After an
  edit these use the existing standalone U+200B marker. Enter can also save
  empty paragraphs at the end; the editor's last continuation slot is not
  content. Leading/trailing whitespace in imported Markdown and gaps between
  list items are not independent editable blocks.
- An unchanged document retains its source. Edits can normalize delimiters,
  reference links, redundant nested marks, whitespace around emphasis and
  fence style. Compare document structure and rendered content, not Markdown
  bytes. `table_settings` and `code_settings` follow document order, not
  Markdown syntax. Preview accepts Markdown alone; published pages also use
  the metadata and code highlighting. Both renderers use the same scroll
  wrapper and alignment attributes for tables.

`tests/frontend/markdown-lifecycle.test.cjs` checks selected original
[spec examples](https://spec.commonmark.org/0.31.2/spec.json) and edits
the parsed document before reopening. `tests/test_markdown_lifecycle.py`
checks both rendering modes; `tests/test_tables_postgres.py` exercises the
owner and reader views with a separate test database.

## Local development with Docker Compose

The development stack is `compose.dev.yaml`. It builds the image from local
sources and serves local HTTPS with mkcert certificates, preserving the
existing development workflow and phone LAN testing.

1. Install Python and Node dependencies on the host for host-side tests:

   ```sh
   uv sync --locked
   npm ci
   ```

2. Copy `.env.example` to `.env` and optionally fill in a random local
   password and matching DSN (if left empty, the first-run init job generates
   persistent credentials; existing values are preserved):

   ```sh
   MARKLETTO_POSTGRES_PASSWORD=<random-password>
   MARKLETTO_DATABASE_URL=postgresql+psycopg://markletto:<random-password>@db:5432/markletto
   ```

3. Create a trusted local certificate for `localhost` at `certs/cert.pem` and
   `certs/key.pem`:

   ```sh
   mkdir -p certs
   mkcert -install
   mkcert -cert-file certs/cert.pem -key-file certs/key.pem localhost 127.0.0.1
   ```

4. Build and start the stack:

   ```sh
   docker compose -f compose.dev.yaml up -d --build --wait
   ```

   Or use the existing helper, which builds, waits for `/health`, verifies
   source hashes and served frontend assets, and prints the URL:

   ```sh
   python scripts/local_env.py run
   ```

5. Open <https://localhost:8000/> in a browser that trusts the local
   certificate. Compose runs separate one-shot `init`, `db-setup` and `migrate`
   jobs before starting Uvicorn; the app uses the least-privilege runtime
   database role and verifies that the schema is at head. `compose.dev.yaml`
   enables `/docs` for local development only (`MARKLETTO_API_DOCS_ENABLED=true`)
   and publishes the dev PostgreSQL port on loopback for tooling.

The helper uses `compose.dev.yaml`. To stop the development stack:

```sh
docker compose -f compose.dev.yaml stop
docker compose -f compose.dev.yaml down
```

For phone/LAN HTTPS testing, use the overlay as described in
[Local installation](installation.md#local-https-for-testing-from-phones).

## Running without Docker

Use a separate PostgreSQL database and point `MARKLETTO_DATABASE_URL` at it,
for example `postgresql+psycopg://markletto:<password>@127.0.0.1:55440/markletto`.
Environment variables override `.env`.

```sh
npm run build:editor
npm run build:css
uv run --locked alembic upgrade head
```

For production-like role separation, run `python -m app.db_setup` once with an
admin DSN, then `python -m app.db_migrate` with the migration DSN before
starting the app with the runtime DSN. The app entrypoint runs
`python -m app.schema_check`; direct host-side Uvicorn runs skip that wrapper
and should be pointed at an up-to-date test database.

For a local HTTP development server on loopback, enable local HTTP mode
explicitly:

```sh
MARKLETTO_LOCAL_HTTP_MODE=true \
MARKLETTO_PUBLIC_ORIGIN=http://localhost:8000 \
MARKLETTO_MEDIA_DIR=var/media \
uv run --locked uvicorn app.main:create_app --factory --host 127.0.0.1 --port 8000 --no-proxy-headers
```

For an HTTPS development server, use the previous Uvicorn command with
`--ssl-certfile certs/cert.pem --ssl-keyfile certs/key.pem`,
`MARKLETTO_PUBLIC_ORIGIN=https://localhost:8000`, and leave local HTTP mode
disabled. Plain HTTP requests are rejected unless local HTTP mode is enabled
and the configured origin is an `http://localhost` or loopback origin.

## Tests and build verification

```sh
npm test
npm run build:editor
npm run build:css
uv run --locked pytest
```

PostgreSQL integration tests are skipped unless `MARKLETTO_TEST_DATABASE_URL`
is set to a separate database whose name ends with `_test`. The test suite
never uses `MARKLETTO_DATABASE_URL` as a fallback.

Docker image and Compose checks:

```sh
docker compose -f compose.yaml config -q
docker compose -f compose.prod.yaml config -q
docker build --build-arg APP_VERSION="$(tr -d '\r\n' < VERSION)" -t markletto:dev .
bash scripts/smoke_local.sh http://localhost:18000
```

`scripts/smoke_local.sh` expects a running local installation; run it against
`compose.yaml` (with a local image override for an unreleased build) or a test
instance.

After changing `app/editor/` or styles, rebuild `visual-editor.js`,
`local-ai-worker.js`, and `tailwind.css`; these generated artifacts are
committed for runtime use.
