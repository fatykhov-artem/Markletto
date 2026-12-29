# Development

[Back to Markletto](../README.md)

## Technology stack

- **Backend:** Python 3.12+, FastAPI, Uvicorn, SQLAlchemy 2, psycopg 3, PostgreSQL, Alembic, Jinja2.
- **Markdown and media:** markdown-it-py, nh3, Pygments, Pillow.
- **Frontend:** vanilla JavaScript, ProseMirror, CodeMirror 6, Tailwind CSS 4, Lucide SVG icons, Noto Sans font.
- **Optional local AI:** WebLLM 0.2.89 in a dedicated Web Worker, with a pinned model catalog.
- **Tooling:** `uv` for Python, Node.js and npm for frontend builds, Docker Compose for the local stack.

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
