# Operations and limitations

[Back to Markletto](../README.md)

## Data, backups, and media cleanup

Uploaded images are not deleted automatically. Remove old uploads not
referenced by any published article or saved draft inside the running app
container:

```sh
docker compose exec -T app python -m app.media_cleanup --dry-run
docker compose exec -T app python -m app.media_cleanup
```

For the production stack add `-f compose.prod.yaml`. `--older-than-hours N`
overrides `MEDIA_ORPHAN_MIN_AGE_HOURS`. Back up PostgreSQL and the media volume
together before cleanup. Files referenced by published articles or drafts,
recent uploads, and unknown files are preserved.

See [Backup and restore](backup.md) for the full backup/restore procedure,
[Upgrade and rollback](upgrade.md) for version updates, and
[Production deployment](production.md) for server operation.

## Known limitations

- No accounts, article dashboard, deletion, unpublishing, version history,
  collaboration, or autosave.
- Editing access depends on the owner cookie as described in
  [Article ownership](article-ownership.md); there is no recovery flow.
- Uploaded media uses local filesystem storage; S3-compatible storage, CDN, and
  image processing pipelines are not included.
- Local installation is bound to loopback and uses plain HTTP only on
  `localhost`; production must terminate HTTPS in a reverse proxy. The
  application has no built-in rate limiter; configure request limits at Nginx
  before public exposure, in addition to `MAX_JSON_BODY_BYTES` and media
  limits.
- Social crawlers cannot reach a loopback installation; on production, cards
  use the first available public Markletto upload or omit `og:image` when none
  is available.
- Real WebGPU model download/inference depends on the user's browser and GPU.
  Automated checks use mocked WebLLM events or verify the catalog/worker and
  WebGPU availability without downloading real models; they do not replace a
  real GPU inference test.
