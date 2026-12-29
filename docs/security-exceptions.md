# Security gate exceptions

[Back to Markletto](../README.md)

The CI and Release workflows block on dependency advisories, secrets and
image CRITICAL/HIGH findings. Exceptions are explicit, time-limited and owned;
no scanner is disabled and no failed mandatory check is treated as success.

## Policy

- **Python dependencies (`uv audit --frozen`, linux amd64/arm64):** any
  advisory fails the job. A vulnerability without a fixed release may be
  excluded only with `--ignore-until-fixed <ID>` (it stops applying as soon as
  a fixed version exists), a written justification below, owner and review-by
  date.
- **Node dependencies (`npm audit --include=dev --audit-level=high`):** build
  and browser bundle packages are included; no exceptions are currently
  approved.
- **Secrets (Gitleaks with `.gitleaks.toml`):** default rules stay enabled. The
  only allowlist entries are the publicly pinned SHA-256 model/tokenizer
  integrity digests embedded in `app/editor/ai/catalog.mjs` and
  `model-artifacts.mjs`; they are public integrity metadata, not credentials.
- **Container images (Trivy, `.trivy.yaml` + `.trivyignore.yaml`):**
  fixable CRITICAL/HIGH findings always fail. Unfixed findings must be listed
  individually in `.trivyignore.yaml` with a statement and `expired_at`;
  Trivy treats an expired entry as a failure again. New unfixed CVEs fail
  until reviewed and either resolved by a base image update or recorded with
  owner, rationale and expiry.

## Current exceptions (reviewed 2026-12-29)

| Component / gate | Exception | Justification | Owner | Review by |
| --- | --- | --- | --- | --- |
| Pillow 13.0.0 / `uv audit` | `CVE-2026-137940` (`--ignore-until-fixed`) | No fixed release is available in the advisory at review time. The vulnerable `ImageMath` interface is not called; TIFF/other formats are not accepted; the decoder runs in an isolated resource-limited child process using `Image.open/verify/load`, orientation, pixel conversion and PNG re-encode only. Applicability to the HTTP path is not established. | Repository maintainer | 2027-03-31 |
| `python:3.12.16-slim-bookworm` OS packages / Trivy | 33 unfixed CRITICAL/HIGH CVE IDs listed individually in `.trivyignore.yaml` | Debian bookworm packages in the base image have no fixed version at scan time (krb5/gssapi, sqlite3, ncurses, systemd/udev, dpkg, perl-base, gzip, libacl, zlib, glibc). The app does not expose these OS services/parsers directly, and the image contains no build toolchain. Rebuild/patch base image when Debian publishes fixes. | Repository maintainer | 2027-01-31 |

The base image digests are pinned in `Dockerfile`/Compose and should be
refreshed with security releases (PostgreSQL 17.12+, Node 22.24.0+, current
Python 3.12 slim). Do not extend an `expired_at` date without re-running the
scan and recording a new review; do not add a new CVE without a reviewed
justification.
