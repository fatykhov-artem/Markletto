# Configuration

[Back to Markletto](../README.md)

All settings are read from the environment or `.env`. The Compose services
pass the relevant variables through to the application. Secrets should never
be committed to Git or baked into an image.

## Application settings

| Variable | Default | Purpose |
| --- | --- | --- |
| `MARKLETTO_DATABASE_URL` | required unless `_FILE` is set | SQLAlchemy DSN using `postgresql+psycopg://` and an explicit database name. Inside Compose use host `db:5432`. URL-encode special characters. |
| `MARKLETTO_DATABASE_URL_FILE` | unset | Path to a file containing `MARKLETTO_DATABASE_URL`. Used by Compose local/production stacks with the generated or mounted `config` volume. An explicit `MARKLETTO_DATABASE_URL` takes precedence in the application; `compose.prod.yaml` passes existing database credentials only to `init` so the app always reads the persisted file. |
| `MARKLETTO_LOCAL_HTTP_MODE` | `false` | Explicitly enables plain HTTP only for an `http://localhost` or loopback `MARKLETTO_PUBLIC_ORIGIN` (for example `http://localhost:8000`). Must stay `false` for public deployments. |
| `MARKLETTO_PUBLIC_ORIGIN` | `https://localhost:8000` (development); required in production | Exact public origin (no path, credentials, query, or fragment) used for writes, permanent links, and Open Graph metadata. Must be HTTPS unless local HTTP mode is enabled for a loopback origin. |
| `MARKLETTO_MEDIA_DIR` | `var/media` (Compose: `/data/media`) | Persistent directory for uploaded images outside the static directory. |
| `MARKLETTO_LISTEN_HOST` | `0.0.0.0` | Uvicorn listen address inside the container. The Compose files control host exposure separately; production publishes only on `127.0.0.1`. |
| `MARKLETTO_LISTEN_PORT` | `8000` | Uvicorn listen port inside the container. |
| `MARKLETTO_TLS_CERTFILE` / `MARKLETTO_TLS_KEYFILE` | unset | Optional internal TLS certificate/key paths. Used by the development Compose stack; both must be set together. Production uses reverse-proxy TLS. |
| `MARKLETTO_FORWARDED_ALLOW_IPS` | unset (Compose production default `172.28.0.1`) | Comma-separated IPs/CIDRs of trusted reverse proxies. When set, Uvicorn accepts `X-Forwarded-Proto`/`X-Forwarded-For` only from those peers and uses them for HTTPS detection. Do not set to `*` on a publicly reachable port. |
| `MARKLETTO_RUN_MIGRATIONS` | `true` | Runs `alembic upgrade head` before Uvicorn on container start. |
| `MARKLETTO_GRACEFUL_TIMEOUT` | `30` | Uvicorn graceful shutdown timeout in seconds. |
| `MARKLETTO_CONFIG_DIR` | `/config` | Directory used by the one-shot `init` service for generated persistent secrets. |
| `MARKLETTO_HEALTHCHECK_URL` | derived | Optional explicit URL for the container healthcheck. By default it calls `/health` over HTTP or internal HTTPS according to the TLS variables. |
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

## Local installation and development variables

| Variable | Default | Purpose |
| --- | --- | --- |
| `MARKLETTO_REGISTRY` | `ghcr.io` | Container registry for the release image. |
| `MARKLETTO_IMAGE_OWNER` | `fatykhov-artem` | GitHub owner/organization in the container image path. |
| `MARKLETTO_VERSION` | `0.0.1` | Exact release image tag used by `compose.yaml` and the development build label. |
| `MARKLETTO_HTTP_PORT` | `8000` | Loopback port for the local HTTP installation (`127.0.0.1:8000`). `MARKLETTO_PUBLIC_ORIGIN` follows this port. |
| `MARKLETTO_HTTPS_PORT` | `8000` | Loopback HTTPS port for the development stack. |
| `MARKLETTO_TLS_DIR` | `./certs` | Host directory containing `cert.pem` and `key.pem` for the development stack. |
| `MARKLETTO_POSTGRES_DB` / `MARKLETTO_POSTGRES_USER` | `markletto` | PostgreSQL database and user. |
| `MARKLETTO_POSTGRES_PORT` | `55440` | Development-only loopback PostgreSQL port. Production and local installation do not publish PostgreSQL. |
| `MARKLETTO_POSTGRES_PASSWORD` | generated in `config` volume | Development password or existing production password when migrating an existing database. |
| `MARKLETTO_LAN_ADDRESS` | unset | Optional LAN address used by `compose.dev-lan.yaml` for phone testing. |

## Production variables

| Variable | Default | Purpose |
| --- | --- | --- |
| `MARKLETTO_IMAGE` | required | Exact release image reference, for example `ghcr.io/fatykhov-artem/markletto:0.0.1` or an image digest. Production deployments should use an exact version or digest, not `latest`/`edge`. |
| `MARKLETTO_APP_PORT` | `8001` | Loopback port published for the host reverse proxy (`127.0.0.1:8001`). |
| `MARKLETTO_NETWORK_SUBNET` | `172.28.0.0/24` | Subnet of the internal Compose network. Keep `MARKLETTO_FORWARDED_ALLOW_IPS` synchronized with its host gateway. |
| `MARKLETTO_FORWARDED_ALLOW_IPS` | `172.28.0.1` | Trusted host reverse-proxy address on the Compose network. Uvicorn accepts `X-Forwarded-Proto` only from this peer. |
| `MARKLETTO_APP_CPUS` / `MARKLETTO_APP_MEMORY` | `1.0` / `512m` | Container resource limits for the app (configurable). |
| `MARKLETTO_DB_CPUS` / `MARKLETTO_DB_MEMORY` | `1.0` / `512m` | Container resource limits for PostgreSQL (configurable). |
| `MARKLETTO_INIT_CPUS` / `MARKLETTO_INIT_MEMORY` | `0.5` / `128m` | Resource limits for the one-shot configuration service. |
| `MARKLETTO_DATABASE_URL` / `MARKLETTO_POSTGRES_PASSWORD` | unset (auto-generated) | Optional existing credentials for migrating an existing database. New installations leave them unset; the `init` service generates a random password in the persistent `config` volume. |

## Application settings in Compose

- **Local HTTP mode:** set only in `compose.yaml` together with
  `MARKLETTO_PUBLIC_ORIGIN=http://localhost:<port>` and loopback-only port
  publishing. The server rejects plain HTTP writes unless the explicit setting
  and loopback origin are configured, validates the request `Host` and
  `Origin`, and still checks the `X-Markletto-Intent` header.
- **Production HTTPS:** `MARKLETTO_LOCAL_HTTP_MODE=false` and an HTTPS
  `MARKLETTO_PUBLIC_ORIGIN`. The host reverse proxy terminates TLS and sends
  `X-Forwarded-Proto: https`; Uvicorn trusts the header only from the
  configured proxy peer. Client-supplied `X-Forwarded-Proto` headers from other
  peers are ignored.
- **AI enabled:** `AI_ENABLED=false` hides AI editing controls, leaves the dock
  AI button visible but disabled, and disables the worker route (`404`).
- **Theme:** `DEFAULT_THEME=dark|light` controls the initial editor theme;
  `THEME_SWITCHER_ENABLED=false` hides the editor switcher.
- **Field limits:** title and author limits are passed to the editor and
  enforced by all write endpoints. Existing records longer than a newly lowered
  limit are not modified unless that field is edited.
- **Request/media limits:** JSON body limits apply before FastAPI parses a
  request; image upload and storage limits are enforced by the media pipeline.

## Secrets and first-run configuration

The `init` service (`python -m app.init_config`) writes
`/config/postgres_password` and `/config/database_url` once into the
persistent `config` volume with owner-only permissions. PostgreSQL reads the
password file through `POSTGRES_PASSWORD_FILE`; the app reads the DSN through
`MARKLETTO_DATABASE_URL_FILE`. Existing files are preserved on restart. If
`MARKLETTO_POSTGRES_PASSWORD`/`MARKLETTO_DATABASE_URL` are supplied, existing
values from the environment are used when creating the files for the first
time. Values are never logged. Back up the `config` volume together with
PostgreSQL when using generated secrets.
