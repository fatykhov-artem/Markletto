# Article ownership

[Back to Markletto](../README.md)

## Independent browser session and per-article permissions

There are no accounts, login screens, password recovery, logout buttons or
article management pages. Editing rights belong to one opaque browser session
cookie and are stored independently for each article on the server.

- `POST /author` establishes an anonymous browser session: an opaque
  `__Host-markletto-author` cookie (`Secure`, `HttpOnly`, `SameSite=Lax`,
  `Path=/`, valid for 365 days) and a `browser_sessions` row containing only a
  SHA-256 digest of the cookie value. The cookie is never part of URLs, JSON
  responses or logs. No cookie is issued by page reads.
- Publishing a new article requires a confirmed browser session (the editor
  confirms it with `POST /author` before the first write). The server creates a
  separate `article_permissions` row for that article and session with its own
  expiry and revocation state. One browser may hold permissions for several
  articles at the same time.
- A permission is valid for one year from the last confirmed activity on that
  specific article: successfully opening its editor after the permission check
  or successfully saving/publishing it. Public article views, background
  requests and activity on another article never extend or revive it. Expiring
  or revoking permission A does not affect permission B.
- Reading an editor, listing or modifying private drafts, editing an article,
  publishing a saved draft and private media access are authorized on the
  server against the article permission/session, not against an author ID,
  public UUID or client claim. The runtime database role has no superuser or
  schema-owner rights.
- Clearing cookies, switching browser/profile or losing the cookie makes
  editing access unrecoverable from that browser copy. Public article links
  keep working for everyone. Use a private window on shared devices.

The **boundary of isolation**: a copy of the entire active browser session
cookie opens all permissions currently held by that session (accepted product
risk; there is no per-article secret in the cookie and no server-side logout).
Article permissions are independent from each other, but they are not an
isolation boundary against theft of the whole browser session. Session and
permission credentials use cryptographically secure random tokens; there is no
`Math.random()` fallback for the publish idempotency key (publishing fails
closed if the browser cannot generate it).

## First publication idempotency (no recovery)

The browser sends a random `X-Markletto-Publish-Key` header for the first
publication so a lost response does not create duplicate articles. The server
stores only its hash and returns the existing public Location/ETag on retry:

- with the same confirmed session that holds the article permission, retrying
  the same content returns `200`; different content returns `409` and never
  overwrites the published article;
- without a valid session/permission (for example after cookies were cleared
  or from another browser), the key only returns the existing result without
  granting a cookie, permission or editing access;
- concurrent retries are serialized by the unique key constraint and return
  the same article; publishing without any confirmed session is rejected with
  `403` before creating data.

The publish key is **not** a recovery credential. There is no recovery path
through localStorage, AI history, URLs, old keys or author records.

## Upgrade from versions with a single author cookie

The security migration deliberately disables the old cookie-only author
authentication and the first-publication recovery path:

- existing public article UUIDs, URLs, content, media files, linked rows and
  draft rows are preserved;
- existing edit permissions are **not** restored (old author cookies no longer
  authenticate and old drafts remain stored but are no longer editable by
  anyone); the previous browser cannot regain editing access through recovery;
- warn users to keep a copy of their published URLs and read
  [Upgrade and rollback](upgrade.md) before migration. Restoring a pre-upgrade
  backup reinstates the old schema and its old insecure recovery behavior, so
  do not expose the old version to untrusted writers.
