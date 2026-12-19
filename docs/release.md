# Release process

[Back to Markletto](../README.md)

## Versioning

- `VERSION` at the repository root is the single source of truth.
- Versions follow Semantic Versioning (`MAJOR.MINOR.PATCH`, optionally a
  pre-release suffix such as `0.1.0-rc.1`).
- `python scripts/check_version.py` validates that `VERSION`, `pyproject.toml`,
  `package.json`, `package-lock.json`, `uv.lock`, and the matching
  `CHANGELOG.md` section agree. CI and the release workflow run it.
- The application reads `VERSION` at runtime; FastAPI metadata and
  `GET /version` expose the same version.
- Do not bump `VERSION` or create a release without an explicit release
  decision. Do not overwrite or re-push an already published version tag or
  versioned image with different content.

## Artifacts

For a version `X.Y.Z`, a release produces:

- Git tag `vX.Y.Z` and a GitHub Release.
- Versioned image `ghcr.io/<owner>/markletto:X.Y.Z`, built for
  `linux/amd64` and `linux/arm64`.
- `ghcr.io/<owner>/markletto:latest` only for a stable release (never for a
  pre-release).
- Docker Compose OCI artifact
  `ghcr.io/<owner>/markletto-compose:X.Y.Z` (and `:latest` for stable
  releases), with image tags resolved to digests by
  `docker compose publish --resolve-image-digests`.

The initial workflows target the repository owner (`fatykhov-artem`). Fork
owners get their own lowercase GitHub owner automatically in the workflows.
Publish the GHCR packages as public in GitHub package settings if anonymous
users should pull images without logging in.

`edge` is reserved for experimental builds and is not published by the release
workflow. A later edge workflow can publish `:edge` without moving `latest`.

## Release workflow

`.github/workflows/release.yml` runs on a pushed tag matching `v*`, or manually
via `workflow_dispatch` with an existing tag. It uses minimal job permissions
(`contents`, `packages`, and no repository secrets beyond the automatic
`GITHUB_TOKEN`).

1. **Verify:** validate the tag equals `VERSION` and the changelog section
   exists; run backend tests with a PostgreSQL service, frontend tests/build,
   and Compose configuration validation.
2. **Build and check:** build the image, start the local Compose stack from
   that image, wait for `/health`, and run `scripts/smoke_local.sh` over
   `http://localhost` (author cookie, image upload, publish, edit, metadata).
3. **Publish image:** build and push `linux/amd64,linux/arm64` with BuildKit
   SBOM (`sbom: true`) and provenance (`provenance: mode=max`) attestations,
   OCI labels, and exact version tag (plus `latest` only for stable versions).
4. **Publish Compose artifact:** normalize `compose.yaml` with `docker compose config`
   (so release variables and short port syntax are resolved), then run
   `docker compose publish --resolve-image-digests` on that file. The workflow
   publishes the version tag and, only for stable versions, `latest`.
   `docker compose publish` decodes the file without interpolating variables in
   typed fields such as ports and resource limits, so publishing the raw
   `compose.yaml` fails; the repository's own `compose.yaml` still works normally
   for `docker compose up`.
5. **GitHub Release:** generate notes from `CHANGELOG.md` with
   `scripts/release_notes.py`, include the image digest, and create the
   release (`--prerelease` for versions containing `-`).

A normal branch push runs `.github/workflows/ci.yml` only: version check,
backend/PostgreSQL tests, frontend tests/build, Compose validation, Docker
image build, local smoke test, stop/start persistence check, and cleanup. CI
never publishes an image or release.

## Publishing a release (requires explicit approval)

After the release decision and local checks, the person allowed to publish
runs (not executed by the development task):

```sh
git tag -a vX.Y.Z -m "Markletto vX.Y.Z"
git push origin vX.Y.Z
```

Then monitor the **Release** workflow in GitHub Actions. Before tagging, run
locally:

```sh
python scripts/check_version.py --tag vX.Y.Z
python scripts/release_notes.py X.Y.Z --output release-notes.md
```

The release workflow must not be triggered automatically by production
servers, and production deployments require a separate manual update (see
[Upgrade and rollback](upgrade.md)).

## User commands after publication

Local installation with OCI Compose artifact:

```sh
docker compose -f oci://ghcr.io/<owner>/markletto-compose:X.Y.Z up -d
```

Production pins the exact image in `.env`:

```sh
MARKLETTO_IMAGE=ghcr.io/<owner>/markletto:X.Y.Z
```

or uses the digest from the release notes for immutable deployments.
