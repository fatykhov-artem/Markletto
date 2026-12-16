# Markletto

Markletto v0.1.0 is a small, registration-free Markdown publishing app inspired by [Telegraph](https://telegra.ph/). Write an article in the visual editor and publish it at a permanent URL.

## Features

- The visual editor formats Markdown as you type or paste. Undo restores the literal text of an automatic conversion; redo reapplies it. Published pages support tables and highlighted code.
- Select text to open the formatting toolbar for bold, italic, strikethrough, links, or inline code. Use **+** beside a block to add one, or drag its handle to reorder the article. Undo and redo apply to formatting and block changes.
- Choose **Image** in the **+** menu to open the file picker. If you cancel, use **Add image** in the block to retry. Uploaded images appear at column width and are visible to readers only after publication.
- Existing uploaded PNG, JPEG, and WebP images remain available in articles. The upload API validates and stores files locally and makes them available to readers only when a published article references them.
- Edit on the public URL in the browser that owns the article. **Publish** updates the article without changing its link or original publication date. Other readers see only the published version.
- The editor warns about unsaved changes when the browser supports the warning. Published pages include server-rendered Open Graph metadata.

The stack is Python, FastAPI, Uvicorn, SQLAlchemy, psycopg, PostgreSQL, Alembic, Jinja2, Tailwind CSS, and JavaScript with ProseMirror. Markdown rendering uses markdown-it-py, nh3, and Pygments; image validation uses Pillow.

After changing `app/editor/` or its dependencies, run `npm ci` and `npm run build:editor`. This regenerates the editor assets and third-party notices in `app/static/editor/` and the local AI worker in `app/editor_runtime/`. Docker serves both without a Node.js runtime.

## Local AI models

Open **Local AI settings**, choose a model, and click **Save** to download and initialize it. The model runs in the browser with WebLLM; article content is not sent to an AI service. The initial download fetches the pinned model files from Hugging Face and GitHub. Model files are reused from the browser cache when available; opening the editor never starts a download or resumes a model.

| Model | Initial model files |
| --- | ---: |
| Qwen2.5 0.5B Instruct (`q4f32_1`) | 291 MB |
| Qwen2.5 1.5B Instruct (`q4f32_1`) | 882 MB |

These are decimal file sizes, not GPU memory requirements. Local AI requires WebGPU, a compatible GPU, available browser storage, and a secure context. Set `AI_ENABLED=false` to hide the AI controls and disable the AI worker.

When the model is ready, select text and choose **Edit with AI** in the floating toolbar. Enter an instruction and press **Enter** or **Generate**. **Shift+Enter** adds a new line in the prompt, and **Escape** closes the panel without applying a pending answer. Only the selection and instruction are sent to the local model. A successful edit can be undone or redone and becomes public only when you choose **Publish**. AI block generation is not enabled yet.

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

Markletto is released under the MIT License; see [LICENSE](LICENSE).

The interface follows the minimal editor design of [Telegraph](https://telegra.ph/) as a design reference; the Markletto implementation is independent. Bundled icons are from [Lucide](https://lucide.dev) (ISC), and the editor bundle includes its dependency notices in `app/static/editor/THIRD-PARTY.txt`.
