# Production deployment

[Back to Markletto](../README.md)

Production uses the same release image as the local installation, with a
separate `compose.prod.yaml` configuration. The server needs Docker with
Compose v2 and an HTTPS reverse proxy such as Nginx; it does not need Python,
Node.js, build tools, or the Markletto source tree.

## Architecture

- Reverse proxy terminates public HTTPS on ports 80/443.
- The app image listens on HTTP port 8000 inside the Compose network and is
  published only on `127.0.0.1:8001` for the host proxy.
- Uvicorn trusts `X-Forwarded-Proto` only from the configured proxy address
  (`MARKLETTO_FORWARDED_ALLOW_IPS`, default `172.28.0.1` on the
  `172.28.0.0/24` Compose network). Direct plain HTTP writes are rejected.
- PostgreSQL runs in a separate container on the internal Compose network with
  **no published ports**. Uploaded images stay on the local persistent `media`
  volume; S3 is not required.
- `init` runs once and creates durable configuration/secrets in the `config`
  volume. `pgdata`, `media`, and `config` survive container recreation.

## Prepare the server

1. Install Docker Engine with Compose v2 and Nginx. Open only 80/443 publicly.
2. Copy `compose.prod.yaml` to a server directory, for example
   `/opt/markletto/compose.prod.yaml`. No source checkout is needed.
3. Create `.env` next to `compose.prod.yaml` with at least:

   ```sh
   MARKLETTO_IMAGE=ghcr.io/fatykhov-artem/markletto:0.0.1
   MARKLETTO_PUBLIC_ORIGIN=https://markletto.example.com
   MARKLETTO_APP_PORT=8001
   MARKLETTO_NETWORK_SUBNET=172.28.0.0/24
   MARKLETTO_FORWARDED_ALLOW_IPS=172.28.0.1
   ```

   Use an exact release version or digest for `MARKLETTO_IMAGE`. New
   installations normally leave `MARKLETTO_POSTGRES_PASSWORD` and
   `MARKLETTO_DATABASE_URL` unset; the first start generates a random password
   and matching DSN inside the persistent `config` volume. When migrating an
   existing database, keep its existing credentials in `.env` instead (see
   [Upgrade and rollback](upgrade.md)).

   Optional application settings such as `AI_ENABLED`, `DEFAULT_THEME`,
   `THEME_SWITCHER_ENABLED`, title/author limits and media limits can be added
   as documented in [Configuration](configuration.md). Resource limits can be
   tuned with `MARKLETTO_APP_CPUS`, `MARKLETTO_APP_MEMORY`,
   `MARKLETTO_DB_CPUS`, and `MARKLETTO_DB_MEMORY`.

4. Make sure the Docker daemon can pull the public image without host-side
   credentials. If your GitHub organization keeps the package private, run
   `docker login ghcr.io` with a read-only package token before starting.

## Nginx example

```nginx
upstream markletto_app {
    server 127.0.0.1:8001;
    keepalive 16;
}

server {
    listen 80;
    server_name markletto.example.com;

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

    client_max_body_size 6m;

    location / {
        proxy_pass http://127.0.0.1:8001;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_read_timeout 60s;
    }
}
```

Keep `Host` and `X-Forwarded-Proto` set exactly as shown. The app validates the
`Host` header against `MARKLETTO_PUBLIC_ORIGIN` and only accepts forwarded
proto information from the trusted proxy peer. If you change
`MARKLETTO_APP_PORT`, update the upstream port. If you change
`MARKLETTO_NETWORK_SUBNET`, update `MARKLETTO_FORWARDED_ALLOW_IPS` to the new
network gateway (normally `.1` of that subnet) — otherwise Uvicorn will ignore
the forwarded HTTPS scheme and write actions will be rejected. Do not publish
`8001` or the PostgreSQL port to the public interface.

## Start and verify

```sh
docker compose -f compose.prod.yaml up -d --wait
docker compose -f compose.prod.yaml ps
curl -fsS https://markletto.example.com/health
curl -fsS https://markletto.example.com/version
```

Expected `/health` response: `{"status":"ok"}`. The version endpoint returns
the version embedded in `VERSION` and the image (for example
`{"version":"0.0.1"}`). Check logs without printing secrets:

```sh
docker compose -f compose.prod.yaml logs --tail=100 app db
```

Open the public HTTPS URL, publish a test article, verify the public short URL
and Open Graph metadata use `MARKLETTO_PUBLIC_ORIGIN`, then edit it from the
same browser to confirm owner cookie handling.

## Health, restarts, and resources

- `app` and `db` use `restart: unless-stopped`; the one-shot `init` service
  uses `restart: "no"`.
- The image healthcheck calls `/health` and checks PostgreSQL connectivity.
- Resource limits are configurable through the environment variables listed
  above; adjust them to the server capacity.
- Logs use the Docker `json-file` driver with `10m` rotation and 3 files per
  container. Application logs do not include database passwords or author
  cookie tokens.
- The app runs as UID/GID `10001` with `cap_drop: [ALL]` and
  `no-new-privileges`. No container mounts the Docker socket or arbitrary host
  paths.

## Backups, upgrades, and limitations

- See [Backup and restore](backup.md) before upgrades or maintenance.
- See [Upgrade and rollback](upgrade.md) for updating versions and migrating
  an existing deployment.
- The app has no built-in rate limiter; configure request limits at Nginx if
  needed in addition to `MAX_JSON_BODY_BYTES` and media limits.
- Optional AI runs entirely in the visitor's browser. No AI model is stored or
  run on the server; browsers need a secure context (`https://` in production),
  WebGPU, Web Workers, and Web Locks.
- Do not run automatic production deployment from CI or GitHub Releases; an
  operator explicitly applies each release on the server.
