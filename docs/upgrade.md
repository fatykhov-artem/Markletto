# Upgrade and rollback

[Back to Markletto](../README.md)

Production updates are explicit manual actions. Neither a branch push nor a
GitHub Release automatically deploys to a production server.

> **Important: editing rights change in this release.** The security migration
> (`0007_security_remediation`) disables old long-lived author cookies and the
> first-publication recovery key. Existing public article UUIDs, URLs, content,
> media files, links and draft rows are preserved, but **old editing
> permissions are intentionally not restored**: after migration the previous
> browser cookie no longer opens editors and old private drafts are stored but
> not editable by anyone. Warn users before upgrading to keep copies of
> published URLs; publication links remain public and unchanged.

## Determine the current version

```sh
docker compose -f compose.prod.yaml ps
docker inspect "$(docker compose -f compose.prod.yaml ps -q app)" \
  --format '{{index .Config.Labels "org.opencontainers.image.version"}}'
docker compose -f compose.prod.yaml exec -T app python -c "import app; print(app.__version__)"
docker compose -f compose.prod.yaml run --rm --no-deps --entrypoint alembic migrate current
```

## Before starting an upgrade

1. Read `CHANGELOG.md`, this page and `migrations/versions/`. The new release
   adds `0007_security_remediation` (browser sessions, article permissions,
   media orphan lifecycle columns, rate-limit buckets) and changes database
   roles.
2. Back up PostgreSQL, the `media`, `config` (admin) volumes and, if already
   present, `appconfig` and `migrateconfig` volumes as described in
   [Backup and restore](backup.md). Keep the previous exact image reference.
   Verify the dump is non-empty and that media file count matches the database
   references before deleting any older backup.
3. For an existing installation created by an older release, the old `config`
   volume contains `postgres_password` and usually `database_url` with the
   existing bootstrap/admin (or legacy owner) DSN. Keep these files and any
   `.env` bootstrap credentials (`MARKLETTO_POSTGRES_PASSWORD`,
   `MARKLETTO_DATABASE_URL`). The new `init` job preserves them, generates
   separate migration/runtime role passwords/DSNs in the new `appconfig`
   and `migrateconfig` volumes, and `db-setup` uses the preserved bootstrap
   connection once to create the roles, transfer application object ownership
   to `markletto_owner`, revoke PUBLIC access and grant `markletto_app` only
   DML/sequence rights (plus future-object default privileges).
   The app container no longer mounts the admin `config` volume.
4. Set `MARKLETTO_IMAGE` (or local `MARKLETTO_VERSION`) to the new exact
   version/digest and pull.

## Standard upgrade

```sh
docker compose -f compose.prod.yaml pull init db-setup migrate app
docker compose -f compose.prod.yaml up -d --wait
```

The Compose ordering is: `init` → `db` (existing `pgdata` reused) →
`db-setup` → `migrate` (`python -m app.db_migrate`, owner role) → `app`. The
app entrypoint verifies the database is at the expected migration head before
serving; if `db-setup` or `migrate` fails, the app is not started and you must
inspect logs instead of retrying blindly:

```sh
docker compose -f compose.prod.yaml ps
docker compose -f compose.prod.yaml logs --tail=100 init db-setup migrate app db
```

Never use `down -v`: it removes persistent volumes.

## Verification after upgrade

```sh
curl -fsS https://markletto.example.com/health
curl -fsS https://markletto.example.com/version
docker compose -f compose.prod.yaml exec -T app python -m app.schema_check
docker compose -f compose.prod.yaml run --rm --no-deps --entrypoint alembic migrate current
```

Verify on a test copy before switching traffic:

- article count, titles, Markdown, draft rows, media row count and file count
  are unchanged;
- old public UUIDs/URLs still return `200` with canonical/Open Graph metadata
  and images (anonymous reader, no owner cookie);
- the old author cookie no longer opens the editor (`GET /<uuid>` returns the
  public read-only page without `draft-title`) and old publish keys do not
  grant cookies or permissions;
- a new browser session (`POST /author` via the editor) can publish a test
  article, reopen it as owner, edit it and see the new public version;
- runtime role cannot create schemas/tables or use superuser features
  (`SELECT current_user` shows `markletto_app`).

Check that `/config/postgres_password` and other persisted secrets did not
change across container recreation, and that `app` cannot read `/config` in its
container mounts.

## Rollback

### Preferred: forward recovery / fix-forward

Keep the previous image and the pre-upgrade backup available. Do not restore a
pre-upgrade database while exposing the old application version to untrusted
writers: the old schema and code still contain the legacy recovery path and
old long-lived author cookie behavior.

### Image rollback without restoring the database

A Docker image rollback does not downgrade the database. If the new schema
remains, the old image cannot use `browser_sessions`/`article_permissions`; the
migration invalidated old author token digests and disabled
`publish_author_created`, so old cookies/keys do not restore access. Public
reading of published articles still works, but treat the old image as
**read-only / administrative localhost-only mode**: stop public writes, keep
the reverse proxy serving only read paths or keep the stack on loopback, and
do not advertise editing. Create a new publishing instance or restore a backup
into an isolated environment if editing must continue on old code.

### Database/application rollback from backup

1. Stop `app` and `migrate`.
2. Restore the pre-upgrade PostgreSQL dump, media and admin config volumes as
   described in [Backup and restore](backup.md), using the previous image.
3. Because a pre-upgrade backup contains the old schema, old author token
   digests and old recovery behavior, start the restored old version only in an
   isolated loopback/administrative mode until the old credentials are rotated
   or the instance is upgraded again. Never expose it publicly as-is.
4. Verify `/health`, `/version`, article count, UUIDs, media files and content.
   Edits made after the backup are lost.

### Alembic downgrade

`alembic downgrade 0006_code_block_settings` drops only the new security/media/
rate-limit tables and columns. It deliberately does **not** restore old author
token digests or `publish_author_created=true`, so the old insecure recovery
path remains disabled. Running downgrade does not change the image; use it only
as part of a controlled maintenance procedure, not as automatic deployment
rollback.
