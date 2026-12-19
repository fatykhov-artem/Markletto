# syntax=docker/dockerfile:1.7

FROM --platform=$BUILDPLATFORM node:22.12.0-bookworm-slim AS frontend
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY scripts/build-editor.mjs ./scripts/build-editor.mjs
COPY app/editor ./app/editor
COPY app/styles ./app/styles
COPY app/templates ./app/templates
RUN mkdir -p app/static/css \
    && npm run build:editor \
    && npm run build:css

FROM python:3.12.16-slim-bookworm AS dependencies
COPY --from=ghcr.io/astral-sh/uv:0.13.13 /uv /bin/uv
WORKDIR /app
COPY pyproject.toml uv.lock ./
RUN uv sync --locked --no-dev --no-install-project --no-cache --no-managed-python

FROM python:3.12.16-slim-bookworm AS runtime
ARG APP_VERSION=dev
ARG VCS_REF=unknown
LABEL org.opencontainers.image.title="Markletto" \
      org.opencontainers.image.description="Registration-free Markdown publishing" \
      org.opencontainers.image.version="$APP_VERSION" \
      org.opencontainers.image.revision="$VCS_REF" \
      org.opencontainers.image.licenses="MIT" \
      org.opencontainers.image.source="https://github.com/fatykhov-artem/Markletto"
ENV PATH="/app/.venv/bin:$PATH" \
    PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    MARKLETTO_LISTEN_PORT=8000 \
    MARKLETTO_MEDIA_DIR=/data/media
WORKDIR /app
RUN groupadd --gid 10001 markletto \
    && useradd --uid 10001 --gid 10001 --no-create-home --shell /usr/sbin/nologin markletto \
    && install -d -o 10001 -g 10001 -m 0750 /data/media /config
COPY --from=dependencies /app/.venv .venv
COPY LICENSE VERSION alembic.ini ./
COPY docker/entrypoint.sh /usr/local/bin/markletto-entrypoint
COPY app app
COPY migrations migrations
COPY --from=frontend /app/app/static/editor ./app/static/editor
COPY --from=frontend /app/app/editor_runtime ./app/editor_runtime
COPY --from=frontend /app/app/static/css/tailwind.css ./app/static/css/tailwind.css
RUN chmod 0755 /usr/local/bin/markletto-entrypoint
USER 10001:10001
EXPOSE 8000
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD ["python", "-m", "app.healthcheck"]
ENTRYPOINT ["/usr/local/bin/markletto-entrypoint"]
CMD ["serve"]
