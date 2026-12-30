# Production deployment

[Back to Markletto](../README.md)

Production uses the same release image as the local installation, with a
separate `compose.prod.yaml` configuration. The server needs Docker with
Compose v2 and an HTTPS reverse proxy such as Nginx; it does not need Python,
Node.js, build tools, or the Markletto source tree.

## Architecture and trust boundaries

- Reverse proxy terminates public HTTPS on ports 80/443.
- The app image listens on HTTP port 8000 inside Compose and is published only
  on `127.0.0.1:8001` for the host proxy. Uvicorn trusts forwarded headers only
  from `MARKLETTO_FORWARDED_ALLOW_IPS` (default `172.28.0.1` on the edge
  network `172.28.0.0/24`). Untrusted `X-Forwarded-For`/`X-Forwarded-Proto`
  headers are ignored by Uvicorn and by the application rate limiting. Direct
  plain HTTP writes are rejected.
- PostgreSQL is attached only to a separate `internal: true` Compose network
  (`backend`) shared with the one-shot setup/migration jobs; it has **no
  published ports** and cannot initiate outbound connections. The app is on
  both `backend` and the host-reachable `edge` network. Container-network
  isolation is a trust boundary, **not encryption**; anything with access to
  the Docker host/network namespace can inspect loopback/bridge traffic.
- Uploaded images stay on the local persistent `media` volume; S3 is not
  required. Images are decoded by a short-lived separate process with a minimal
  environment (no DB secrets), temporary working directory, resource limits
  and a bounded queue (see [Operations](operations.md)).
- Role separation: `init` writes admin-side secrets only to the `config`
  volume; `app` mounts only the runtime DSN file from `appconfig` plus `media`.
  `migrate` mounts only the migration DSN from `migrateconfig`. `db-setup`
  (privileged one-shot job) creates/updates the non-superuser migration role
  `markletto_owner` and runtime role `markletto_app`; runtime has only DML on
  application tables/sequences (plus SELECT on `alembic_version`) and no
  SUPERUSER/CREATEDB/CREATEROLE/schema ownership. Migrations never run in the
  serving app process; the app verifies the schema head before starting.
- `pgdata`, `media`, `config`, `appconfig`, `migrateconfig` survive container
  recreation. Back up the admin, runtime and migration config volumes together
  with the database and media.
- Application docs (`/docs`, `/redoc`, `/openapi.json`) are disabled by
  default (`MARKLETTO_API_DOCS_ENABLED=false`); enable only for local
  development.

## External PostgreSQL

The bundled Compose database is on the internal container network without
TLS (documented residual risk above). For an externally managed PostgreSQL,
the application requires a verifiable TLS connection:

- DSN host other than loopback/Unix socket/Compose `db` must use
  `sslmode=verify-full` and `sslrootcert=/path/to/trusted-ca.pem` (readable CA
  file). Missing verification or CA fails startup with `MARKLETTO_DATABASE_URL`
  in the error and without printing secrets.
- Pre-create separate migration and runtime roles with least privileges and
  pass their DSNs via `MARKLETTO_MIGRATION_DATABASE_URL` /
  `MARKLETTO_APP_DATABASE_URL` (or provision the Compose roles and grants with
  `python -m app.db_setup` against the external admin bootstrap connection).
- Verify the certificate chain/hostname with an explicit negative test using a
  wrong CA before relying on it.

## Prepare the server

1. Install Docker Engine with Compose v2 and Nginx. Open only 80/443 publicly.
2. Copy `compose.prod.yaml` to a server directory, for example
   `/opt/markletto/compose.prod.yaml`. No source checkout is needed.
3. Create `.env` next to `compose.prod.yaml` with at least:

   ```sh
   MARKLETTO_IMAGE=ghcr.io/fatykhov-artem/markletto:0.0.2
   MARKLETTO_PUBLIC_ORIGIN=https://markletto.example.com
   MARKLETTO_APP_PORT=8001
   MARKLETTO_NETWORK_SUBNET=172.28.0.0/24
   MARKLETTO_FORWARDED_ALLOW_IPS=172.28.0.1
   ```

   Use an exact release version or digest for `MARKLETTO_IMAGE`. New
   installations leave bootstrap/role credentials unset; `init` generates them
   into the admin/runtime/migration volumes and `db-setup` creates the roles.
   When migrating an existing database, keep its existing bootstrap/admin
   credentials in `.env` as described in [Upgrade and rollback](upgrade.md).

   Optional policy/limit settings are documented in
   [Configuration](configuration.md) (`MARKLETTO_ALLOW_EXTERNAL_IMAGES`,
   `MARKLETTO_ALLOW_INDEXING`, `MARKLETTO_MEDIA_ORPHAN_MIN_AGE_HOURS`, rate
   budgets, field/media limits, AI/theme settings). Resource limits use
   `MARKLETTO_APP_CPUS`, `MARKLETTO_APP_MEMORY`, `MARKLETTO_DB_CPUS`,
   `MARKLETTO_DB_MEMORY`.

4. Make sure the Docker daemon can pull the public image without host-side
   credentials (or run `docker login ghcr.io` with a read-only package token).

## Nginx example

```nginx
upstream markletto_app {
    server 127.0.0.1:8001;
    keepalive 16;
}

# Log the path without query strings; never log cookies or authorization data.
log_format markletto_safe '$remote_addr - [$time_local] "$request_method $uri $server_protocol" '
                          '$status $body_bytes_sent "$http_user_agent"';

limit_req_zone $binary_remote_addr zone=markletto_writes:10m rate=5r/s;
limit_conn_zone $binary_remote_addr zone=markletto_conn:10m;

server {
    listen 80;
    server_name markletto.example.com;

    access_log /var/log/nginx/markletto.access.log markletto_safe;

    location /.well-known/acme-challenge/ {
        root /var/www/acme;
    }

    location / {
        return 308 https://$host$request_uri;
    }
}

server {
    listen 443 ssl http2;
    server_name markletto.example.com;

    ssl_certificate     /etc/letsencrypt/live/markletto.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/markletto.example.com/privkey.pem;

    client_max_body_size 6m;       # above MAX_IMAGE_UPLOAD_BYTES (5 MiB)
    limit_conn markletto_conn 20;

    access_log /var/log/nginx/markletto.access.log markletto_safe;
    error_log  /var/log/nginx/markletto.error.log warn;

    location / {
        limit_req zone=markletto_writes burst=10 nodelay;
        proxy_pass http://127.0.0.1:8001;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_read_timeout 60s;
        proxy_hide_header X-Powered-By;
    }
}
```

Keep `Host` and `X-Forwarded-Proto` set exactly as shown. If you change
`MARKLETTO_APP_PORT`, update the upstream port. If you change
`MARKLETTO_NETWORK_SUBNET`, update `MARKLETTO_FORWARDED_ALLOW_IPS` to the new
edge network gateway (normally `.1` of that subnet) or forwarded HTTPS scheme
information will be ignored and writes rejected. Do not publish `8001` or the
PostgreSQL port to the public interface. Do not add conflicting global
`X-Frame-Options: DENY` or restrictive `Content-Security-Policy` headers at the
proxy: the application emits `X-Frame-Options: DENY` and
`frame-ancestors 'none'` for editor/private/API responses, while guest
published article and `/embed/<uuid>` views intentionally allow read-only
embedding with `frame-ancestors https:` on third-party HTTPS pages. Proxy must
pass through the application's CSP/security headers and may add HSTS
(`Strict-Transport-Security: max-age=31536000`; the app also emits it for HTTPS
requests outside local mode). Keep the proxy error log free of request bodies,
cookies and query strings. Align proxy connection/request limits with the
application's JSON/media limits and shared write/upload/preview budgets; the
proxy limits are an additional layer and not a complete DDoS protection.

## Start and verify

```sh
docker compose -f compose.prod.yaml up -d --wait
docker compose -f compose.prod.yaml ps
curl -fsS https://markletto.example.com/health
curl -fsS https://markletto.example.com/version
```

Expected `/health` response: `{"status":"ok"}`. `/version` returns the image
version. Check logs without printing secrets:

```sh
docker compose -f compose.prod.yaml logs --tail=100 init db-setup migrate app db
```

Open the public HTTPS URL, publish a test article, verify the public short URL,
Open Graph metadata, headers (`X-Content-Type-Options: nosniff`,
`Referrer-Policy: no-referrer`, `Content-Security-Policy`, `X-Request-ID`,
`Cache-Control: private, no-cache` + `ETag` for guest public articles,
`private, no-store` for editor/API/media), embedding from a test HTTPS page on
another origin, and refetch after an edit. Confirm the owner editor is never
cacheable and guest reads do not receive editing controls.

## Health, restarts, and resources

- `app` and `db` use `restart: unless-stopped`; one-shot jobs use
  `restart: "no"`. Resource limits are configurable with the variables above.
- The healthcheck calls `/health` over loopback and checks PostgreSQL; a custom
  override is restricted to a loopback destination.
- Logs use Docker `json-file` with `10m` rotation and 3 files per container.
  The app writes structured security events with request IDs/route templates
  and never logs cookies, keys, DSNs, content or full query URLs; Uvicorn
  access logging is disabled in the container entrypoint. See
  [Operations](operations.md) for retention guidance.
- The app runs as UID/GID `10001` with `cap_drop: [ALL]` and
  `no-new-privileges`. No container mounts the Docker socket or arbitrary host
  paths. The app mounts only the runtime DSN file, not admin secrets.

## Backups, upgrades, and limitations

- See [Backup and restore](backup.md) for the full backup/restore procedure and
  [Upgrade and rollback](upgrade.md) for version updates, role transition and
  the loss of old editing permissions.
- External HTTPS images are allowed by default
  (`MARKLETTO_ALLOW_EXTERNAL_IMAGES=true`): a reader's browser contacts the
  external image host directly without a Referer, so the external host sees
  the network request. There is no server-side image proxy/import. Set the
  policy to `false` if the installation must not load external images.
- Public article HTML uses a bounded in-process cache with a version/policy
  key, ETag/conditional requests and per-key single-flight rendering; owner
  editor/draft/preview/private-media responses are never placed in it. The
  cache is invalidated on publication/update/takedown and policy-key change;
  it is not a CDN/DDoS shield. Rate limits are shared through PostgreSQL and
  return `429` with `Retry-After`; long-term database growth by authenticated
  authors remains an operator capacity concern.
- Optional AI runs entirely in the visitor's browser; no AI model/history is
  stored or processed on the server.
- Do not run automatic production deployment from CI or GitHub Releases; an
  operator explicitly applies each release on the server.
