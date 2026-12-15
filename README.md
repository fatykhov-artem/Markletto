# Markletto

Markletto v0.1.0 is a small, registration-free Markdown publishing app inspired by [TapNote](https://github.com/vorniches/tapnote). Write an article, preview it, and publish it at a permanent URL.

## Features

- Markdown preview with tables, highlighted code on published pages, and copy buttons for code and public links.
- Upload PNG, JPEG, or WebP images (up to 5 MiB). Files are validated, stored locally, and accessible to readers only once referenced by a published article.
- Edit on the public URL in the browser that owns the article. **Publish** updates the article without changing its link or original publication date. Other readers see only the published version.
- The editor warns about unsaved changes when the browser supports the warning. Published pages include server-rendered Open Graph metadata.

The stack is Python, FastAPI, Uvicorn, SQLAlchemy, psycopg, PostgreSQL, Alembic, Jinja2, Tailwind CSS, and vanilla JavaScript. Markdown rendering uses markdown-it-py, nh3, and Pygments; image validation uses Pillow.

## Quick start with Docker Compose

Install Docker with Compose v2 and use a browser with Web Locks support. The local stack exposes HTTPS on loopback only; publishing requires a certificate trusted by your browser, not a bypass of a certificate warning.

1. Copy `.env.example` to `.env`. Replace both `replace_me` placeholders with the same random hex password; `openssl rand -hex 24` can generate one. Do not commit `.env`.
2. Put a trusted local certificate for `localhost` and its private key in `certs/cert.pem` and `certs/key.pem`. For example, with [mkcert](https://github.com/FiloSottile/mkcert), install its local CA on your development machine, then generate the files:

   ```sh
   mkdir -p certs
   mkcert -install
   mkcert -cert-file certs/cert.pem -key-file certs/key.pem localhost
   ```

   On native Linux with bind mounts, the key must be readable by the app's UID/GID `10001:10001`. For example, give that group read access with `sudo chgrp 10001 certs/key.pem` and `chmod 640 certs/key.pem`. Do not make the key world-readable. Never copy or publish the local CA private key.
3. Run `docker compose up --build -d --wait`. The app applies Alembic migrations before starting. Open <https://localhost:8000/>. The `/health` endpoint checks the database connection.

| Variable | Purpose |
| --- | --- |
| `MARKLETTO_POSTGRES_DB`, `MARKLETTO_POSTGRES_USER`, `MARKLETTO_POSTGRES_PASSWORD` | Initialize a **new** PostgreSQL volume. Keep the database, user, and password in the app DSN in sync. Changing these variables does not change credentials on an existing volume. |
| `MARKLETTO_DATABASE_URL` | SQLAlchemy DSN using `postgresql+psycopg`, with `db:5432` inside Compose. URL-encode special characters in DSN credentials if using a non-hex password. |
| `MARKLETTO_POSTGRES_PORT` | Loopback database port for host-side tools; defaults to `55440`. It does not change the in-network DSN. |
| `MARKLETTO_PUBLIC_ORIGIN` | Exact public HTTPS origin, with no path. Used for browser writes, permanent links, and cards. Change it with the hostname or external port. |
| `MARKLETTO_HTTPS_PORT`, `MARKLETTO_TLS_DIR` | Loopback HTTPS port (default `8000`) and local directory containing `cert.pem` and `key.pem` (default `./certs`). |
| `MARKLETTO_MEDIA_DIR` | Local upload directory for runs outside Compose. Compose uses its `media` volume at `/data/media`. |

## Update and back up

Stop writes and back up both PostgreSQL and uploads before updating. Run this block in a POSIX shell from the project directory (for example, in WSL with Docker integration on Windows). Each attempt gets its own private directory. Only a directory with a `COMPLETE` marker contains a finished pair.

```sh
(
  set -eu
  umask 077
  mkdir -p backups
  backup_dir=$(mktemp -d backups/markletto-XXXXXXXX)
  dump_path="/tmp/${backup_dir##*/}.dump"
  docker compose stop app
  trap 'docker compose exec -T db rm -f "$dump_path" >/dev/null 2>&1 || :' 0
  docker compose exec -T db sh -ec 'umask 077; pg_dump -Fc -U "$POSTGRES_USER" -d "$POSTGRES_DB" -f "$1"' backup "$dump_path"
  docker compose cp "db:$dump_path" "$backup_dir/markletto.dump"
  docker compose cp app:/data/media "$backup_dir/"
  touch "$backup_dir/COMPLETE"
  printf 'Backup complete: %s\n' "$backup_dir"
)
```

If a command fails, keep the previous complete backup. Inspect the error and retry; the app is not started automatically. Keep the backup files private and store them together outside Docker. Keep `.env` and TLS material in a separate secure location. Verify that the dump and media can be restored using a separate instance before relying on them.

For a backup without an update, run `docker compose start app` after confirming `COMPLETE`. For an update, leave the app stopped, check out the desired source version and run `docker compose up --build -d --wait` using the **same Compose project name**. App startup applies pending migrations. Keep the existing `pgdata` and `media` volumes; do not use `docker compose down -v` to update. A PostgreSQL major-version upgrade is a separate operation.

## MVP limitations

- There are no accounts, article dashboard, deletion, unpublishing, version history, or autosave. Keep the article URL and the original browser cookie to edit. Clearing the cookie, using another browser, or cookie expiry means editing access cannot be recovered.
- Unsaved-change warnings may be suppressed by the browser. A failed network response to the first Publish does not prove that the server rolled back.
- External HTTPS images display in articles, but link cards use the first available public Markletto upload. Cards omit the image when there is no suitable upload; there is no generated cover. The loopback instance is not reachable by external social crawlers.

## Credits and license

Markletto reuses parts of the [TapNote](https://github.com/vorniches/tapnote) interface and editor by Sergei Vorniches. The original MIT terms and copyright notice are preserved in [LICENSE](LICENSE).
