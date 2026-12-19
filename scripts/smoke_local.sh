#!/usr/bin/env bash
# Smoke test a running local Markletto instance (HTTP on localhost by default).
# Requires only curl and the standard coreutils/base64 utilities.
set -euo pipefail

BASE_URL="${1:-http://localhost:8000}"
ORIGIN="${BASE_URL%/}"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

fail() {
    echo "smoke test failed: $*" >&2
    exit 1
}

status="$(curl -fsS "$ORIGIN/health" | tr -d '[:space:]')"
[[ "$status" == *'"status":"ok"'* ]] || fail "health endpoint did not report ok"

code="$(curl -sS -o /dev/null -D "$TMP/author.headers" -w '%{http_code}' \
    -X POST -H "Origin: $ORIGIN" -H "X-Markletto-Intent: author-write" "$ORIGIN/author")"
[[ "$code" == "204" ]] || fail "author creation returned $code"
tr -d '\r' < "$TMP/author.headers" > "$TMP/author.headers.lf"
grep -qi '^set-cookie: __Host-markletto-author=' "$TMP/author.headers.lf" || fail "missing author cookie"
grep -qi '^set-cookie: .*secure' "$TMP/author.headers.lf" || fail "author cookie is not Secure"
grep -qi '^set-cookie: .*httponly' "$TMP/author.headers.lf" || fail "author cookie is not HttpOnly"
token="$(sed -n 's/^[Ss]et-[Cc]ookie: __Host-markletto-author=\([A-Za-z0-9_-]*\).*/\1/p' "$TMP/author.headers.lf" | head -n 1)"
[[ -n "$token" ]] || fail "could not read author cookie"
COOKIE="Cookie: __Host-markletto-author=$token"

printf '%s' 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC' | base64 -d > "$TMP/pixel.png"
code="$(curl -sS -o /dev/null -D "$TMP/upload.headers" -w '%{http_code}' \
    -X POST -H "Origin: $ORIGIN" -H "X-Markletto-Intent: author-write" \
    -H "$COOKIE" -H "Content-Type: image/png" --data-binary @"$TMP/pixel.png" "$ORIGIN/media/images")"
[[ "$code" == "201" ]] || fail "image upload returned $code"
tr -d '\r' < "$TMP/upload.headers" > "$TMP/upload.headers.lf"
image_path="$(sed -n 's/^[Ll]ocation: \(.*\)$/\1/p' "$TMP/upload.headers.lf" | head -n 1)"
[[ -n "$image_path" ]] || fail "upload did not return Location"
code="$(curl -sS -o /dev/null -w '%{http_code}' -H "$COOKIE" "$ORIGIN$image_path")"
[[ "$code" == "200" ]] || fail "owner image read returned $code"
code="$(curl -sS -o /dev/null -w '%{http_code}' "$ORIGIN$image_path")"
[[ "$code" == "404" ]] || fail "private image was readable without publication ($code)"

key="$(head -c 48 /dev/urandom | base64 | tr -d '=\n' | tr '+/' '-_')"
printf '{"title":"Quick Start smoke","author_name":"Smoke Author","markdown":"# Quick Start\\n\\n![Pixel](%s)"}' "$image_path" > "$TMP/article.json"
code="$(curl -sS -o /dev/null -D "$TMP/publish.headers" -w '%{http_code}' \
    -X POST -H "Origin: $ORIGIN" -H "X-Markletto-Intent: author-write" -H "$COOKIE" \
    -H "Content-Type: application/json" -H "X-Markletto-Publish-Key: $key" \
    --data-binary @"$TMP/article.json" "$ORIGIN/articles")"
[[ "$code" == "201" ]] || fail "article publication returned $code"
tr -d '\r' < "$TMP/publish.headers" > "$TMP/publish.headers.lf"
public_path="$(sed -n 's/^[Ll]ocation: \(.*\)$/\1/p' "$TMP/publish.headers.lf" | head -n 1)"
etag="$(sed -n 's/^[Ee][Tt]ag: \(.*\)$/\1/p' "$TMP/publish.headers.lf" | head -n 1)"
[[ -n "$public_path" && -n "$etag" ]] || fail "publication response missing Location or ETag"

curl -fsS "$ORIGIN$public_path" > "$TMP/public.html"
grep -q 'Quick Start smoke' "$TMP/public.html" || fail "public article is missing its title"
grep -q "rel=\"canonical\" href=\"$ORIGIN$public_path\"" "$TMP/public.html" || fail "canonical URL is wrong"
grep -q "property=\"og:url\" content=\"$ORIGIN$public_path\"" "$TMP/public.html" || fail "og:url is wrong"
code="$(curl -sS -o /dev/null -w '%{http_code}' "$ORIGIN$image_path")"
[[ "$code" == "200" ]] || fail "published image returned $code"

printf '{"title":"Edited over local HTTP"}' > "$TMP/update.json"
code="$(curl -sS -o /dev/null -w '%{http_code}' \
    -X PUT -H "Origin: $ORIGIN" -H "X-Markletto-Intent: author-write" -H "$COOKIE" \
    -H "Content-Type: application/json" -H "If-Match: $etag" \
    --data-binary @"$TMP/update.json" "$ORIGIN/articles$public_path")"
[[ "$code" == "204" ]] || fail "article edit returned $code"
curl -fsS "$ORIGIN$public_path" | grep -q 'Edited over local HTTP' || fail "edited title is not public"

code="$(curl -sS -o /dev/null -w '%{http_code}' \
    -X POST -H "Host: evil.example" -H "Origin: $ORIGIN" -H "X-Markletto-Intent: author-write" \
    "$ORIGIN/author")"
[[ "$code" == "403" ]] || fail "untrusted Host was accepted ($code)"

if [[ -n "${SMOKE_STATE_FILE:-}" ]]; then
    printf 'PUBLIC_PATH=%s\n' "$public_path" > "$SMOKE_STATE_FILE"
fi

echo "Smoke test passed for $ORIGIN"
