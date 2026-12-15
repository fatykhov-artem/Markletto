FROM python:3.12.16-slim-bookworm AS dependencies
COPY --from=ghcr.io/astral-sh/uv:0.13.13 /uv /bin/uv
WORKDIR /app
COPY pyproject.toml uv.lock ./
RUN uv sync --locked --no-dev --no-install-project --no-cache --no-managed-python

FROM python:3.12.16-slim-bookworm AS runtime
LABEL org.opencontainers.image.title="Markletto" \
      org.opencontainers.image.version="0.1.0" \
      org.opencontainers.image.licenses="MIT"
ENV PATH="/app/.venv/bin:$PATH" \
    PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1
WORKDIR /app
RUN groupadd --gid 10001 markletto \
    && useradd --uid 10001 --gid 10001 --no-create-home markletto \
    && install -d -o 10001 -g 10001 -m 0750 /data/media
COPY --from=dependencies /app/.venv .venv
COPY LICENSE alembic.ini ./
COPY app app
COPY migrations migrations
USER 10001:10001
EXPOSE 8000
CMD ["uvicorn", "app.main:create_app", "--factory", "--host", "0.0.0.0", "--port", "8000", "--no-proxy-headers", "--ssl-certfile", "/tls/cert.pem", "--ssl-keyfile", "/tls/key.pem"]
