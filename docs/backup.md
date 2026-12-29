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
| Admin secrets/config | `config` volume, mounted at `/config` | Copy `/config` from the `init` container or a helper container (contains bootstrap/admin DSN and role passwords) |
| Runtime DSN config | `appconfig` volume, mounted at `/appconfig` | Copy `/appconfig` (runtime role DSN only) |
| Migration DSN config | `migrateconfig` volume, mounted at `/migrateconfig` | Copy `/migrateconfig` (migration role DSN only) |
| Explicit deployment config | `.env`, certificate files, reverse-proxy config | Keep separately outside the project directory |

The local installation (`compose.yaml`) and production stack
(`compose.prod.yaml`) use the same project name `markletto`, so their default
volumes include `markletto_pgdata`, `markletto_media`, `markletto_config`,
`markletto_appconfig`, and `markletto_migrateconfig`. Back up all three config
volumes together: restoring only some of them can leave mismatched role
passwords. When using explicit existing credentials in `.env` instead of
generated secrets, keep `.env` (or the secret manager source) backed up
separately; the admin `config` volume is still used by init/db-setup and
should be included for consistency. Never copy admin credentials into the
`appconfig` volume or `.env` of the app container.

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
docker cp "$($COMPOSE ps -a -q init):/appconfig" ./markletto-appconfig-$(date +%Y%m%d-%H%M)
docker cp "$($COMPOSE ps -a -q init):/migrateconfig" ./markletto-migrateconfig-$(date +%Y%m%d-%H%M)
$COMPOSE up -d --wait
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

   `db` needs the admin `config` volume; after restoring the database and
   media, start the full stack so `db-setup`, `migrate` and `app` validate the
   role grants and schema head.

2. Recreate an empty database and load the dump:

   ```sh
   $COMPOSE exec -T db sh -c 'psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d postgres \
     -c "DROP DATABASE IF EXISTS \"$POSTGRES_DB\" WITH (FORCE);" \
     -c "CREATE DATABASE \"$POSTGRES_DB\" OWNER \"$POSTGRES_USER\";"'
   $COMPOSE exec -T db sh -c 'psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"' \
     < markletto-db-YYYYMMDD-HHMM.sql
   # Recreate/verify migration and runtime roles and object ownership/grants
   # (the dump restored objects with the original owner; db-setup transfers
   # pre-existing objects and re-applies least-privilege grants):
   $COMPOSE up -d --wait init db
   $COMPOSE run --rm db-setup
   $COMPOSE run --rm migrate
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

4. Restore `appconfig`/`migrateconfig` files (or let `init` recreate missing
   role files only when restoring into a fresh stack; mismatched passwords are
   corrected by re-running `db-setup`).
5. Verify `/health`, a known public article URL, its canonical URL, its
   uploaded image, and that an anonymous reader gets no owner editor. Confirm
   article UUIDs and Open Graph URLs did not change.
6. Verify the runtime role (`SELECT current_user` shows `markletto_app`, no
   superuser/schema-owner rights). If a restored database predates an Alembic
   migration expected by the image, start the matching image version or run
   `python -m app.db_migrate` with the migration role and verify data before
   switching traffic back. A pre-0007 backup restores the old insecure
   author-recovery schema and tokens: if restored, do not expose that old
   version to untrusted writers (see [Upgrade and rollback](upgrade.md)).
