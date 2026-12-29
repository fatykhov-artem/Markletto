#!/bin/sh
set -eu

if [ "$#" -gt 0 ] && [ "$1" != "serve" ]; then
    exec "$@"
fi
if [ "$#" -gt 0 ]; then
    shift
fi

# Migrations run in a separate privileged job. The runtime role only verifies
# that the schema is at the expected revision before serving traffic.
python -m app.schema_check

listen_host="${MARKLETTO_LISTEN_HOST:-0.0.0.0}"
listen_port="${MARKLETTO_LISTEN_PORT:-8000}"
graceful_timeout="${MARKLETTO_GRACEFUL_TIMEOUT:-30}"

set -- uvicorn app.main:create_app --factory \
    --host "$listen_host" --port "$listen_port" \
    --timeout-graceful-shutdown "$graceful_timeout" \
    --no-access-log

if [ -n "${MARKLETTO_TLS_CERTFILE:-}" ] || [ -n "${MARKLETTO_TLS_KEYFILE:-}" ]; then
    if [ -z "${MARKLETTO_TLS_CERTFILE:-}" ] || [ -z "${MARKLETTO_TLS_KEYFILE:-}" ]; then
        echo "Both MARKLETTO_TLS_CERTFILE and MARKLETTO_TLS_KEYFILE must be set together" >&2
        exit 1
    fi
    set -- "$@" --ssl-certfile "$MARKLETTO_TLS_CERTFILE" \
        --ssl-keyfile "$MARKLETTO_TLS_KEYFILE" --no-proxy-headers
elif [ -n "${MARKLETTO_FORWARDED_ALLOW_IPS:-}" ]; then
    set -- "$@" --proxy-headers --forwarded-allow-ips "$MARKLETTO_FORWARDED_ALLOW_IPS"
else
    set -- "$@" --no-proxy-headers
fi

exec "$@"
