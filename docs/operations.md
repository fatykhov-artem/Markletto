# Operations and limitations

[Back to Markletto](../README.md)

## Media lifecycle and automatic cleanup

Uploaded images are stored as re-encoded PNG files on the `media` volume and
recorded in `media_images`; active references are tracked in `article_images`
for every saved/published article. The decoder runs in a short-lived separate
process with a minimal environment, temporary working directory, resource
limits (512 MiB address space/8 s CPU/24 MiB output on POSIX) and a timeout;
concurrency is limited to 2 active decodes with a bounded queue of 4.

The application runs an automatic cleanup pass every hour
(`MEDIA_CLEANUP_INTERVAL_SECONDS = 3600` in `app/media_cleanup.py`). The
default unused threshold is **5 hours** (`MARKLETTO_MEDIA_ORPHAN_MIN_AGE_HOURS`,
1–720 hours):

- a file never attached to an article becomes eligible 5 hours after upload
  completion;
- a previously attached file becomes eligible 5 hours after the committed
  removal of its last active link (published articles and saved drafts both
  protect it; editing linked text does not restart the timer);
- reattaching a file resets the timer; removing it again starts a new window;
- legacy files without a trustworthy detach timestamp get a fresh protective
  window on the first cleanup pass that confirms they are unused.

Cleanup is coordinated with publication by a PostgreSQL advisory transaction
lock. Candidates are rechecked under the lock, marked with
`delete_requested_at` (which forbids new attachments and immediately hides the
file), then bytes are removed and finally the row is deleted. A filesystem or
database failure leaves a safely retryable marked row for the next pass.
Public access to a file always requires a published article link; after the
last public link is removed the file is no longer served to others,
independently of physical deletion. Bytes already downloaded by third parties
cannot be recalled.

For inspection, the one-shot CLI remains available inside the app/relevant
runtime container (use the runtime DSN, no migration privileges):

```sh
docker compose exec -T app python -m app.media_cleanup --dry-run
docker compose exec -T app python -m app.media_cleanup
```

For the production stack add `-f compose.prod.yaml` and use the running `app`
container. `--older-than-hours N` overrides the configured threshold for that
manual invocation only. Cleanup never deletes articles or drafts.

## Handling an abuse complaint (manual procedure)

There is no admin UI, public delete method or automated moderation. The
operator handles a complaint on the local/server copy with these steps:

1. Verify the reported public identifier (UUID or the full public URL path).
   Avoid copying private text, cookies or keys into tickets/logs.
2. Take a backup if evidence may be needed (see [Backup and restore](backup.md)).
3. Dry-run the operator command inside the running app container with the
   runtime DSN (no web endpoint exists):

   ```sh
   docker compose -f compose.prod.yaml exec -T app \
     python -m app.operator takedown <public-uuid> --dry-run
   ```

   It reports the article lookup result, linked media IDs and how many other
   articles share each media item without modifying data.
4. Execute the takedown (deletes only that published article row in a
   transaction):

   ```sh
   docker compose -f compose.prod.yaml exec -T app \
     python -m app.operator takedown <public-uuid>
   ```

   Shared media stays linked to other published articles and remains public;
   media used only by the removed article immediately becomes private/404 for
   readers and follows the normal 5-hour unused threshold. Article/draft rows
   of other articles are untouched. The command logs a structured
   `operator.takedown` event without content or secrets.
5. Reset the in-process public representation cache: restart the app service
   (`docker compose -f compose.prod.yaml restart app`). The public route
   already checks the database before using a cached entry, so the removed
   public ID immediately returns `404`; restart drops cached HTML from memory
   as well.
6. Verify: the public URL returns `404` for an anonymous reader, the removed
   article's unshared media returns `404`, another article sharing media still
   renders normally, and `/health` is ok. Record the action in the operational
   log without article content.

## Logging and retention

Application security events are structured JSON lines on logger
`markletto.security` (container stdout), for example:

```json
{"time":"2026-12-29T00:00:00+00:00","type":"access.denied","route":"/articles/{public_id}","request_id":"...","status":404,"reason":"no_article_permission"}
```

Events include access denials (403/404), session issuance, permission
grant/refresh (and revocations made through the application permission
helper), rate-limit rejections, media rejections and cleanup summaries,
request-body limit rejections, operator takedowns and unhandled request errors. They
contain timestamp, type, numeric status/code, request ID, route template and a
short reason code only. Cookies, publish keys, database DSNs, authorization
headers, article content, AI data, file paths, request bodies and full URLs
with query strings are excluded. Identical events are suppressed after 40 in
a 10-second window per event/route/status triple. Uvicorn access logging is
disabled in the container entrypoint; use the access logs of your reverse
proxy with a format that logs the path without query arguments (see
[Production deployment](production.md)).

Docker `json-file` logging is configured with `max-size: 10m` and
`max-file: 3` for app/db/one-shot jobs; retain copies according to your
organisation's incident-response policy (suggested minimum 14 days for a
public deployment) and restrict access to them. Rotation bounds disk use;
configure a remote/central log destination if longer retention is required.

## Known limitations

- No accounts, article dashboard, user-facing deletion/unpublishing, version
  history, collaboration or autosave. Operator takedown is a local CLI
  procedure, not a web feature.
- Editing access is per browser session/article permission as described in
  [Article ownership](article-ownership.md); there is no logout or recovery.
  The application has no MFA; a copied active session cookie opens its active
  permissions.
- Uploaded media uses local filesystem storage; S3-compatible storage, CDN,
  antivirus scanning and a distributed image pipeline are not included.
- Local installation is bound to loopback and uses plain HTTP only on
  `localhost`; production must terminate HTTPS in a reverse proxy. Built-in
  shared rate limits and bounded public HTML caching are not complete DDoS
  protection: configure connection/request limits at the proxy too. The
  default external-image mode lets readers' browsers contact external HTTPS
  image hosts; set `MARKLETTO_ALLOW_EXTERNAL_IMAGES=false` for a strict local
  image policy.
- The runtime PostgreSQL connection inside Compose uses the isolated internal
  container network without TLS (isolation, not encryption); external
  databases require `sslmode=verify-full` with a trusted CA. See
  [Production deployment](production.md).
- Social crawlers cannot reach a loopback installation; on production, cards
  use the first available public Markletto upload or omit `og:image` when none
  is available. External image hosts are never proxied/downloaded by the
  server.
- Real WebGPU model download/inference depends on the user's browser and GPU.
  AI conversation history is tab-local (`sessionStorage` keyed by a per-tab
  token); closing the tab clears it, browser tab restore may preserve it, and
  a tab opened through `window.opener` does not inherit the conversation.
  Legacy `localStorage` history keys are removed once without touching model
  cache, drafts or other browser data.
- Automated checks use mocked WebLLM events or verify the catalog/worker and
  WebGPU availability without downloading real models; they do not replace a
  real GPU inference test.
