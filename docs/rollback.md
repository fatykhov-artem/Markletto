# Rollback

[Back to Markletto](../README.md)

Rollback steps and database/schema caveats are documented together with the
upgrade procedure in [Upgrade and rollback](upgrade.md#rollback). Use exact
previous image versions or digests, never `latest`, and remember:

- Changing the Docker image back preserves volumes, but **does not undo**
  Alembic migrations or data changes.
- If the newer version changed the database schema incompatibly, restore the
  pre-upgrade PostgreSQL dump (and media/config backup if needed) from
  [Backup and restore](backup.md), then start the previous image.
- Data written after the backup (articles, edits, uploads, author records) is
  lost when restoring a backup.
- Never use `docker compose down -v` during rollback unless you intentionally
  remove all persistent data.

- The security migration deliberately invalidates legacy author cookie
  digests and disables first-publication recovery; `alembic downgrade` does
  not restore them. A pre-upgrade backup still contains the old insecure
  behavior and old tokens, so an old version restored from that backup must
  not be exposed publicly to untrusted writers (use loopback/read-only mode or
  upgrade again). See [Upgrade and rollback](upgrade.md#rollback).
