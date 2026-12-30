# Local installation

[Back to Markletto](../README.md)

## Requirements

- Docker Engine or Docker Desktop with Docker Compose v2.
- A modern browser (Chromium-based recommended for local AI).
- No Python, Node.js, npm, uv, PostgreSQL, mkcert, or other build tools are needed on the host.

Markletto is distributed as a prebuilt multi-architecture Docker image and used
through Docker Compose. The same image is used for local installations and
production deployments.

## Quick Start

The shortest path uses the published Docker Compose OCI artifact (requires a
Docker Compose release with `oci://` artifact support):

```sh
docker compose -f oci://ghcr.io/fatykhov-artem/markletto-compose:0.0.1 up -d
```

Then open <http://localhost:8000>.

### Standard Compose file

If your Docker installation does not support OCI Compose artifacts, copy
`compose.yaml` from this repository to an empty directory and run:

```sh
docker compose up -d
```

`compose.yaml` uses the published release image
`ghcr.io/fatykhov-artem/markletto:0.0.2`. Override the version or owner if you
use another registry or fork:

```sh
MARKLETTO_IMAGE_OWNER=my-org MARKLETTO_VERSION=0.0.2 docker compose up -d
```

The default port is `8000`. To use another local port:

```sh
MARKLETTO_HTTP_PORT=8080 docker compose up -d
```

The public origin is derived from `MARKLETTO_HTTP_PORT`, so the browser URL is
<http://localhost:8080> in this example. The Compose file publishes the port
only on `127.0.0.1`.

## What happens on first start

1. The one-shot `init` service creates persistent admin/runtime/migration
   config volumes and generates separate random passwords/DSNs for the
   bootstrap admin, migration role and runtime role with file mode `0600`.
   Secrets are never baked into the image or a public default.
2. PostgreSQL initializes its persistent `pgdata` volume using the admin
   password. It has no published port.
3. The one-shot `db-setup` job creates/updates non-superuser migration and
   runtime roles, transfers schema/object ownership to the migration role,
   revokes PUBLIC access and grants the runtime role only DML/sequence rights
   (including future migration-created objects).
4. The one-shot `migrate` job runs `alembic upgrade head` with the migration
   role. The app entrypoint verifies the schema head, then starts Uvicorn on
   HTTP with the runtime role; the app container mounts only the runtime DSN
   file, not admin secrets.
5. The healthcheck calls `/health` over a loopback destination, verifying
   PostgreSQL connectivity.
6. Uploaded images are stored in the persistent `media` volume at `/data/media`;
   unused uploads follow the 5-hour threshold and automatic hourly cleanup
   (see [Operations](operations.md)).

The stack exposes only `http://localhost:8000` on the host. PostgreSQL has no
published port, and the local HTTP mode is explicitly enabled only for
`localhost`/loopback origins. Plain HTTP is intended only for a local
installation isolated on the loopback interface; public deployments must use
HTTPS (see [Production deployment](production.md)).

On subsequent starts, existing secrets, configuration, database data, and
images are preserved. Re-running `docker compose up -d` does not regenerate
secrets or overwrite existing configuration. Do not use
`docker compose down -v` unless you intentionally want to remove all data.

## Everyday commands

```sh
# Start or recreate containers with the same data
docker compose up -d --wait

# Stop without deleting volumes
docker compose stop

# Start again
docker compose start

# Show status and logs
docker compose ps
docker compose logs --tail=100 app db

# Check the version inside the image
docker compose exec -T app python -c "import app; print(app.__version__)"

# Stop and remove containers/networks but keep named volumes
docker compose down
```

The Compose project name is `markletto`, so the default volumes are
`markletto_config` (admin secrets), `markletto_appconfig` (runtime DSN),
`markletto_migrateconfig` (migration DSN), `markletto_pgdata`, and
`markletto_media`.

## Local HTTPS for testing from phones

A separate development stack (`compose.dev.yaml`) preserves the local HTTPS
workflow with trusted mkcert certificates and builds from local sources. See
[Development](development.md). To expose that HTTPS stack to another device on
the same LAN, use the optional overlay:

```sh
MARKLETTO_PUBLIC_ORIGIN=https://192.168.1.50:8000 \
MARKLETTO_LAN_ADDRESS=192.168.1.50 \
docker compose -f compose.dev.yaml -f compose.dev-lan.yaml up -d --build --wait
```

The certificate must include the LAN IP address in its subject alternative
names. Plain HTTP local mode is deliberately not bound to a LAN address.

## Configuration and troubleshooting

- Optional local settings can be placed in `.env` next to `compose.yaml`
  (`MARKLETTO_HTTP_PORT`, `MARKLETTO_IMAGE_OWNER`, `MARKLETTO_VERSION`,
  `AI_ENABLED`, theme and limit variables).
- `MARKLETTO_AI_MODE=disabled` hides AI controls. For server inference, see [AI configuration](server-ai.md).
- Local AI models are downloaded by the browser only after the user selects
  one; no model is included in the image or downloaded at startup.
- If port `8000` is in use, change `MARKLETTO_HTTP_PORT`; keep the URL in sync
  with the port you open in the browser.
- See [Configuration](configuration.md) and [Operations](operations.md).
