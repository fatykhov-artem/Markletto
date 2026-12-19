# Upgrade and rollback

[Back to Markletto](../README.md)

Production updates are explicit manual actions. Neither a branch push nor a
GitHub Release automatically deploys to a production server.

## Determine the current version

On the server:

```sh
# Image running in production
docker compose -f compose.prod.yaml ps
docker inspect "$(docker compose -f compose.prod.yaml ps -q app)" \
  --format '{{index .Config.Labels "org.opencontainers.image.version"}}'

# Application version and database migration head
docker compose -f compose.prod.yaml exec -T app python -c \
  "import app; print(app.__version__)"
docker compose -f compose.prod.yaml exec -T app alembic current
```

For the previous Git-based deployment, the version is also in `VERSION` or
`git describe --tags --always`, and the database migration state is available
with `docker compose exec -T app alembic current`.

## Standard upgrade from release images

1. **Check compatibility.** Read `CHANGELOG.md` for the target version and
   review `migrations/versions/` for new migrations. Do not skip schema changes
   without checking their order.
2. **Back up.** Follow [Backup and restore](backup.md): take a fresh `pg_dump`,
   copy `/data/media`, copy `/config` (or preserve your explicit `.env`
   credentials), and keep the previous image reference/digest noted. Stop
   writes briefly while making the consistent backup.
3. **Load the new image.** Set `MARKLETTO_IMAGE` in `.env` to the exact new
   version or digest, then pull it:

   ```sh
   docker compose -f compose.prod.yaml pull app init
   ```

4. **Update containers and run migrations.** The image entrypoint runs
   `alembic upgrade head` before starting Uvicorn. Recreate the stack without
   deleting volumes:

   ```sh
   docker compose -f compose.prod.yaml up -d --wait
   ```

   Never use `down -v` for an upgrade: it removes the persistent volumes.
   If the migration fails, the app container exits non-zero; inspect
   `docker compose -f compose.prod.yaml logs app db` and do not retry blindly.
5. **Check health and behavior:**

   ```sh
   docker compose -f compose.prod.yaml ps
   curl -fsS https://markletto.example.com/health
   curl -fsS https://markletto.example.com/version
   docker compose -f compose.prod.yaml exec -T app alembic current
   ```

   Then verify an existing public article URL, its images, owner editing from
   the original browser, and that its UUID/canonical URL did not change.
6. **Rollback if needed.** See [Rollback](#rollback) below.

The same image upgrade procedure applies to a local installation by changing
`MARKLETTO_VERSION` (or the image reference) in `.env` and running
`docker compose pull` then `docker compose up -d --wait`. Named volumes and
generated secrets are preserved.

## Migrating the previous production deployment (Git + local build)

The previous deployment ran `compose.yaml` with `build: .`, local source, and
internal Uvicorn HTTPS on `127.0.0.1:8001` behind host Nginx. To switch it to
release images:

1. Record the current version, commit/tag, Nginx configuration, and database
   migration state.
2. Perform the full backup from [Backup and restore](backup.md), including
   `pg_dump`, the `markletto_media` volume contents, `.env`, and TLS files.
3. Keep the existing `.env` PostgreSQL credentials (`MARKLETTO_POSTGRES_PASSWORD`
   and `MARKLETTO_DATABASE_URL`). Copy `compose.prod.yaml` to the project
   directory (or a new directory with the same Compose project name
   `markletto`). Add `MARKLETTO_IMAGE`, `MARKLETTO_PUBLIC_ORIGIN=https://...`,
   `MARKLETTO_APP_PORT=8001`, and keep the existing credentials so the `init`
   service writes the same database password into the new `config` volume.
   Because the Compose project and volume names stay `markletto_pgdata` and
   `markletto_media`, the existing PostgreSQL data and uploaded images are
   reused. Do not delete or recreate those volumes.
4. Update the Nginx upstream for Markletto from
   `proxy_pass https://127.0.0.1:8001` to
   `proxy_pass http://127.0.0.1:8001;` and keep `Host` and
   `X-Forwarded-Proto $scheme` headers. Run `nginx -t` and reload Nginx once
   the new app is ready. The new app treats the host gateway on the Compose
   network as its trusted proxy (`MARKLETTO_FORWARDED_ALLOW_IPS=172.28.0.1`
   by default; adjust if you change `MARKLETTO_NETWORK_SUBNET`).
5. Stop the old stack (`docker compose down` without `-v`), then start the new
   one:

   ```sh
   docker compose -f compose.prod.yaml up -d --wait
   ```

6. Verify `/health`, `/version`, an existing article URL, owner editing,
   uploaded images, and Open Graph metadata. Existing publication UUIDs,
   author records (and therefore existing owner cookies), media files, and
   public URLs must remain unchanged. The first migration run is expected to
   report the current head (for v0.0.1, `0006_code_block_settings`).
7. Keep the previous Git deployment and backups until verification is
   complete. Remove old source/build directories only after a successful
   verification period, and never remove the shared volumes.

## Rollback

### Image rollback when the database schema is compatible

Set `MARKLETTO_IMAGE` back to the previous exact version or digest and recreate
the containers:

```sh
docker compose -f compose.prod.yaml up -d --wait
```

This preserves the persistent volumes. It is safe when the new version did not
change the database schema incompatibly and no data was written in a format the
old application cannot understand. Verify `/health`, `/version`, article
reading/editing, and uploaded images after recreating.

### Rollback when a migration is not backward compatible

A Docker image rollback does **not** roll back PostgreSQL schema or data.
Restoring only the old image while the database stays at the newer schema can
fail with missing/extra columns or produce incorrect behavior. In that case:

1. Stop the app.
2. Restore the PostgreSQL dump taken before the upgrade and, if needed, the
   media and config backups, as described in [Backup and restore](backup.md).
3. Start the previous image version.
4. Verify `/health`, the migration head, existing articles, images, and owner
   access.

Restoring from backup returns the database and media to the backup moment.
Articles, edits, image uploads, and author identities created or changed after
that backup are lost. Keep the failed deployment's logs and a copy of the
post-failure database if investigation is needed. If the new version created
a new Alembic revision and you need to inspect downgrade behavior, review the
migration in source; the deployment does not run destructive downgrade steps
automatically.
