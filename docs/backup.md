# Backup and restore

[Back to Markletto](../README.md)

Back up data before upgrades, cleanup, or any operation that can modify
PostgreSQL or uploaded images. Never test restore commands against a
production database without an explicit maintenance decision.

## What to back up

| Item | Location | How |
| --- | --- | --- |
| PostgreSQL logical dump | `pgdata` volume / container `db` | `pg_dump` inside the database container |
| Uploaded images | `media` volume, mounted at `/data/media` | Copy `/data/media` from the app container or a helper container |
| Generated secrets/config | `config` volume, mounted at `/config` | Copy `/config` from the `init` container or a helper container |
| Explicit deployment config | `.env`, certificate files, reverse-proxy config | Keep separately outside the project directory |

The local installation (`compose.yaml`) and production stack
(`compose.prod.yaml`) use the same project name `markletto`, so their default
volumes are `markletto_pgdata`, `markletto_media`, and `markletto_config`.
When using explicit existing credentials in `.env` instead of generated
secrets, keep `.env` (or the secret manager source) backed up separately; the
`config` volume is still used by the init service and should be included for
consistency.

## Consistent backup

Briefly stop the app to freeze writes, then dump PostgreSQL and copy files.

```sh
# Local installation: use "docker compose"; production: use
# "docker compose -f compose.prod.yaml".
COMPOSE="docker compose -f compose.prod.yaml"

$COMPOSE stop app
$COMPOSE exec -T db sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB"' \
  > markletto-db-$(date +%Y%m%d-%H%M).sql
docker cp "$($COMPOSE ps -a -q app):/data/media" ./markletto-media-$(date +%Y%m%d-%H%M)
docker cp "$($COMPOSE ps -a -q init):/config" ./markletto-config-$(date +%Y%m%d-%H%M)
$COMPOSE start app
```

The dump command uses the `POSTGRES_USER` and `POSTGRES_DB` variables inside
the database container, so custom database names in `.env` are respected.
`docker compose ps -a -q app` works because `docker compose stop` keeps the
containers. Store backups outside the server or in encrypted storage, restrict
permissions, and never place the `config` password or `.env` in Git. Keeping
the app stopped during `pg_dump` and the media copy ensures the database and
references to uploaded images are consistent.

Check the dump is non-empty and starts with a PostgreSQL dump header, and
verify the copied media directory contains expected image files before
deleting any older backup.

## Restore

Restore is destructive: it replaces the current database and media data.
First take a fresh backup of the current state if anything might still be
needed. Stop the app before restoring.

1. Start only the database (and init, if using a fresh stack):

   ```sh
   $COMPOSE up -d db
   ```

2. Recreate an empty database and load the dump:

   ```sh
   $COMPOSE exec -T db sh -c 'psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d postgres \
     -c "DROP DATABASE IF EXISTS \"$POSTGRES_DB\" WITH (FORCE);" \
     -c "CREATE DATABASE \"$POSTGRES_DB\" OWNER \"$POSTGRES_USER\";"'
   $COMPOSE exec -T db sh -c 'psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"' \
     < markletto-db-YYYYMMDD-HHMM.sql
   ```

   The logical dump includes the `alembic_version` table and the schema, so
   the restored database matches the version that produced the dump.

3. Restore the media directory while the app is stopped:

   ```sh
   $COMPOSE create app
   docker cp ./markletto-media-YYYYMMDD-HHMM/. "$($COMPOSE ps -a -q app):/data/media/"
   $COMPOSE up -d --wait
   ```

   Ensure the copied files remain owned by UID/GID `10001` inside the
   container; if necessary recreate the `media` volume from the backup and
   preserve permissions (`chown -R 10001:10001` inside the container).

4. Verify `/health`, a known public article URL, its canonical URL, and an
   uploaded image. Confirm the article UUIDs and Open Graph URLs did not change.

If a restored database predates an Alembic migration that a newer image
expects, start the matching image version (or run `alembic upgrade head` with
the intended image) and verify data before switching traffic back.
