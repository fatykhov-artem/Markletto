# Article ownership

[Back to Markletto](../README.md)

## Article ownership through cookie

There are no accounts or login screens. The first publish creates an author identity and sets a `__Host-markletto-author` cookie (`Secure`, `HttpOnly`, `SameSite=Lax`, `Path=/`, valid for 365 days). The same browser can edit the article at its public URL; other visitors see the published read-only page. The server validates the owner cookie, the request `Host`, the exact `Origin`, the intent header, and a secure context for mutations. `Secure` cookies with the `__Host-` prefix are accepted on `http://localhost` because browsers treat localhost as a secure context; public deployments still require HTTPS.

Clearing cookies, using another browser/device, or cookie expiry makes editing access unrecoverable; save the article URL and keep the browser profile/cookie if you need future edits. First-publication requests use a browser-generated idempotency key (`X-Markletto-Publish-Key`) so a lost response does not create a duplicate article; republishing uses `If-Match` and reports version conflicts instead of silently overwriting.
