# Configuration

[Back to Markletto](../README.md)

All settings are read from the environment or `.env`. The Compose services
pass the relevant variables through to the application. Secrets should never
be committed to Git or baked into an image.

## Application settings

| Variable | Default | Purpose |
| --- | --- | --- |
| `MARKLETTO_DATABASE_URL` | required unless `_FILE` is set | SQLAlchemy DSN using `postgresql+psycopg://` and an explicit database name. Inside Compose use host `db:5432` and the runtime role. URL-encode special characters. Remote hosts (anything except loopback, Unix socket and Compose hostname `db`) require `sslmode=verify-full` and a readable `sslrootcert` CA file. |
| `MARKLETTO_DATABASE_URL_FILE` | unset | Path to a file containing `MARKLETTO_DATABASE_URL`. Compose passes the runtime DSN file `/appconfig/app_database_url`; the app container never mounts the admin/migration config volumes. |
| `MARKLETTO_LOCAL_HTTP_MODE` | `false` | Explicitly enables plain HTTP only for an `http://localhost` or loopback `MARKLETTO_PUBLIC_ORIGIN`. Must stay `false` for public deployments. |
| `MARKLETTO_PUBLIC_ORIGIN` | `https://localhost:8000` (development); required in production | Exact public origin (no path, credentials, query, or fragment) used for writes, permanent links, Open Graph metadata and frame policy. Must be HTTPS unless local HTTP mode is enabled for a loopback origin. |
| `MARKLETTO_MEDIA_DIR` | `var/media` (Compose: `/data/media`) | Persistent directory for uploaded images outside the static directory. |
| `MARKLETTO_LISTEN_HOST` | `0.0.0.0` | Uvicorn listen address inside the container. Compose controls host exposure separately; production publishes only on `127.0.0.1`. |
| `MARKLETTO_LISTEN_PORT` | `8000` | Uvicorn listen port inside the container. |
| `MARKLETTO_TLS_CERTFILE` / `MARKLETTO_TLS_KEYFILE` | unset | Optional internal TLS certificate/key paths. Used by the development Compose stack; both must be set together. Production uses reverse-proxy TLS. |
| `MARKLETTO_FORWARDED_ALLOW_IPS` | unset (Compose production default `172.28.0.1`) | Comma-separated IPs/CIDRs of trusted reverse proxies. Uvicorn accepts `X-Forwarded-Proto`/`X-Forwarded-For` only from those peers. Do not set to `*` on a publicly reachable port. |
| `MARKLETTO_GRACEFUL_TIMEOUT` | `30` | Uvicorn graceful shutdown timeout in seconds. |
| `MARKLETTO_CONFIG_DIR` | `/config` | Admin-side configuration directory used by the one-shot `init` job (bootstrap/admin DSN and role passwords). |
| `MARKLETTO_RUNTIME_CONFIG_DIR` | `/appconfig` | Directory for the runtime DSN file consumed by `app` and passed to `db-setup`. |
| `MARKLETTO_MIGRATION_CONFIG_DIR` | `/migrateconfig` | Directory for the migration-role DSN consumed by `migrate` and `db-setup`. |
| `MARKLETTO_HEALTHCHECK_URL` | derived | Optional explicit healthcheck URL. Must target a loopback host (`127.0.0.1`, `localhost`, `::1`); non-loopback overrides are rejected. |
| `MARKLETTO_AI_MODE` | `webllm` | `webllm`, `disabled` or `server`. See [AI provider settings, privacy and budgets](server-ai.md). |
| `AI_ENABLED` | `true` | Legacy switch. `false` overrides the mode and hides all AI controls. |
| `DEFAULT_THEME` | `dark` | Default editor theme: `dark` or `light`. Public article pages default to dark and accept `?theme=light` independently. |
| `THEME_SWITCHER_ENABLED` | `true` | Shows the editor theme switcher. When `false`, `DEFAULT_THEME` overrides saved editor preferences. |
| `TITLE_MAX_LENGTH` | `100` | Maximum title length for editor and server validation (1–200). Existing longer articles are not truncated. |
| `AUTHOR_NAME_MAX_LENGTH` | `50` | Maximum author name length for editor and server validation (1–120). |
| `MAX_JSON_BODY_BYTES` | `4194304` | Maximum JSON request body accepted before parsing (4 MiB, minimum 1024); larger bodies receive `413`. |
| `MAX_IMAGE_UPLOAD_BYTES` | `5242880` | Maximum incoming image size (5 MiB, minimum 1 byte). |
| `MAX_MEDIA_STORAGE_BYTES` | `536870912` | Maximum total size of files in the media directory (512 MiB, minimum 1 byte), enforced under the shared media advisory lock. |
| `MARKLETTO_MEDIA_ORPHAN_MIN_AGE_HOURS` | `5` | Unused-age threshold in hours (1–720) for automatic media cleanup. Legacy `MEDIA_ORPHAN_MIN_AGE_HOURS` is still accepted and an explicitly configured value is preserved. A file becomes eligible after 5 hours unused; deletion happens at the next cleanup pass (automatic pass runs hourly). |
| `MARKLETTO_ALLOW_EXTERNAL_IMAGES` | `true` | Allows external HTTPS images in editor, preview and published articles with `Referrer-Policy: no-referrer`. When `false`, external image URLs are not rendered/loaded in editor, preview, article HTML, metadata or CSP; local images keep working and stored Markdown is never rewritten. With `true` the external host sees the reader's network request (accepted product risk). |
| `MARKLETTO_ALLOW_INDEXING` | `true` | Allows indexing of published articles. When `false`, public responses include `X-Robots-Tag: noindex, nofollow` and `<meta name="robots" content="noindex, nofollow">`; no sitemap exists. It does not make a public link private or remove already indexed pages. |
| `MARKLETTO_API_DOCS_ENABLED` | `false` | Enables `/docs`, `/redoc` and `/openapi.json` for local development. Disabled in production by default; `compose.dev.yaml` sets `true`. |
| `MARKLETTO_RATE_LIMIT_WRITE_PER_MINUTE` | `30` | Shared PostgreSQL token-bucket budget for `/author`, `/articles`, article updates and draft publishing. Burst capacity is half the per-minute value (minimum 1); excess receives `429` with `Retry-After`. |
| `MARKLETTO_RATE_LIMIT_UPLOAD_PER_MINUTE` | `30` | Shared budget for `POST /media/images`, applied before reading/decoding the upload. Decode concurrency is limited to 2 with a bounded queue of 4; busy queue returns `429` with `Retry-After`. |
| `MARKLETTO_RATE_LIMIT_PREVIEW_PER_MINUTE` | `60` | Shared budget for `POST /preview`, applied before JSON parsing and Markdown rendering. |
| `MARKLETTO_TEST_DATABASE_URL` | unset | Dedicated PostgreSQL test DSN; database name must end with `_test`. |

Invalid types, empty numeric/boolean values, out-of-range values, unsafe
database TLS settings and unsafe origin combinations stop startup with the
parameter name in the error (secret values are hidden). Budgets are stored in
the database so multiple Uvicorn workers/processes share them; if the database
is temporarily unavailable, a bounded per-process fallback keeps the service
available until the shared table can be used again. Rate limiting and caching
are not a complete DDoS protection: apply connection/request limits at a
reverse proxy as described in [Production deployment](production.md).

## Local installation and development variables

| Variable | Default | Purpose |
| --- | --- | --- |
| `MARKLETTO_REGISTRY` | `ghcr.io` | Container registry for the release image. |
| `MARKLETTO_IMAGE_OWNER` | `fatykhov-artem` | GitHub owner/organization in the container image path. |
| `MARKLETTO_VERSION` | `0.0.2` | Exact release image tag used by `compose.yaml` and the development build label. |
| `MARKLETTO_HTTP_PORT` | `8000` | Loopback port for the local HTTP installation (`127.0.0.1:8000`). `MARKLETTO_PUBLIC_ORIGIN` follows this port. |
| `MARKLETTO_HTTPS_PORT` | `8000` | Loopback HTTPS port for the development stack. |
| `MARKLETTO_TLS_DIR` | `./certs` | Host directory containing `cert.pem` and `key.pem` for the development stack. |
| `MARKLETTO_POSTGRES_DB` / `MARKLETTO_POSTGRES_USER` | `markletto` | Database name and bootstrap/admin PostgreSQL user. The app never uses this admin user at runtime. |
| `MARKLETTO_MIGRATION_USER` / `MARKLETTO_RUNTIME_USER` | `markletto_owner` / `markletto_app` | Database migration owner and least-privilege runtime role names. |
| `MARKLETTO_POSTGRES_PORT` | `55440` | Development-only loopback PostgreSQL port. Production and local installation do not publish PostgreSQL. |
| `MARKLETTO_POSTGRES_PASSWORD` | generated in admin config volume | Bootstrap/admin password (or existing password when upgrading). Kept only in admin-side volumes. |
| `MARKLETTO_LAN_ADDRESS` | unset | Optional LAN address used by `compose.dev-lan.yaml` for phone testing. |

## Production variables

| Variable | Default | Purpose |
| --- | --- | --- |
| `MARKLETTO_IMAGE` | required | Exact release image reference, for example `ghcr.io/fatykhov-artem/markletto:0.0.2` or an image digest. Production deployments should use an exact version or digest, not `latest`/`edge`. |
| `MARKLETTO_APP_PORT` | `8001` | Loopback port published for the host reverse proxy (`127.0.0.1:8001`). |
| `MARKLETTO_NETWORK_SUBNET` | `172.28.0.0/24` | Subnet of the edge Compose network. Keep `MARKLETTO_FORWARDED_ALLOW_IPS` synchronized with its host gateway. The database is attached only to a separate `internal: true` backend network. |
| `MARKLETTO_FORWARDED_ALLOW_IPS` | `172.28.0.1` | Trusted host reverse-proxy address on the edge network. Uvicorn accepts `X-Forwarded-Proto`/`X-Forwarded-For` only from this peer; untrusted forwarded headers are ignored. |
| `MARKLETTO_APP_CPUS` / `MARKLETTO_APP_MEMORY` | `1.0` / `512m` | Container resource limits for the app (configurable). |
| `MARKLETTO_DB_CPUS` / `MARKLETTO_DB_MEMORY` | `1.0` / `512m` | Container resource limits for PostgreSQL (configurable). |
| `MARKLETTO_INIT_CPUS` / `MARKLETTO_INIT_MEMORY` | `0.5` / `128m` | Resource limits for the one-shot init/bootstrap/migration jobs. |
| `MARKLETTO_DATABASE_URL` / `MARKLETTO_POSTGRES_PASSWORD` | unset | Optional existing bootstrap/admin credentials for upgrading an existing database. New installations leave them unset; the `init` job generates random admin/role passwords into the admin-side volumes. |
| `MARKLETTO_APP_DATABASE_URL` / `MARKLETTO_MIGRATION_DATABASE_URL` | unset | Optional explicit runtime/migration DSNs for externally managed databases whose roles already exist. The init job writes them to the runtime/migration volumes without copying admin secrets into `app`. |

## Application settings in Compose

- **Local HTTP mode:** set only in `compose.yaml` together with
  `MARKLETTO_PUBLIC_ORIGIN=http://localhost:<port>` and loopback-only port
  publishing. Plain HTTP writes require the explicit setting, a loopback
  origin, exact `Host`/`Origin` and `X-Markletto-Intent`.
- **Production HTTPS:** `MARKLETTO_LOCAL_HTTP_MODE=false` and an HTTPS
  `MARKLETTO_PUBLIC_ORIGIN`. The host reverse proxy terminates TLS and sends
  `X-Forwarded-Proto: https`; Uvicorn trusts forwarded information only from
  `MARKLETTO_FORWARDED_ALLOW_IPS`.
- **AI:** Only `webllm` serves the browser worker. Only `server` exposes
  `POST /ai/generate`. Neither route is available in `disabled` mode.
- **Theme:** `DEFAULT_THEME=dark|light` controls the initial editor theme;
  `THEME_SWITCHER_ENABLED=false` hides the editor switcher.
- **Field limits:** title and author limits are passed to the editor and
  enforced by all write endpoints. Existing records longer than a lowered limit
  are not modified unless that field is edited.
- **Request/media limits:** JSON body limits apply before FastAPI parses a
  request; rate budgets apply before body parsing; image upload, decode queue,
  worker limits and storage limits are enforced by the media pipeline.
- **Reverse proxy alignment:** keep the proxy body limit above
  `MAX_IMAGE_UPLOAD_BYTES`/`MAX_JSON_BODY_BYTES` (the example uses
  `client_max_body_size 6m` for the 5 MiB upload limit) and configure proxy
  connection/request limits as an additional layer; do not raise the app's
  upload limit above the proxy limit. The app enforces its own write, upload
  and preview budgets.

## Secrets and first-run configuration

The `init` job (`python -m app.init_config`) writes secrets once into
separate persistent volumes with owner-only permissions:

- admin volume `config`: `postgres_password`, `admin_database_url`,
  `owner_password`, `app_password`; existing files are preserved on restart;
- runtime volume `appconfig`: `app_database_url` (only this file is mounted by
  the `app` container);
- migration volume `migrateconfig`: `owner_database_url` (mounted only by the
  migration job and `db-setup`).

On a clean volume PostgreSQL initializes with the admin bootstrap user.
`db-setup` (`python -m app.db_setup`) then creates/updates the non-superuser
`markletto_owner` (migration) and `markletto_app` (runtime) roles, transfers
schema/object ownership to the migration role (including existing volumes),
revokes PUBLIC access and grants the runtime role only DML on application
tables and usage/select on sequences plus default privileges for future
migration-created objects. `migrate` (`python -m app.db_migrate`) runs Alembic
with the migration role; the app entrypoint verifies the database is at the
expected migration head before serving and runs as the runtime role with no
migration rights. Existing legacy `database_url` files are preserved; a legacy
DSN is used only as the admin source for the one-time role transition and is
never mounted into the app container.

Values are never logged. Back up the admin/runtime/migration volumes together
with PostgreSQL and media when using generated secrets. See
[Backup and restore](backup.md), [Upgrade and rollback](upgrade.md) and
[Production deployment](production.md).
