# syntax=docker/dockerfile:1
#
# Doppler downloader. Keep the application and its bundled gamdl read-only.
# Stage 1 — build the virtualenv
# --------------------------------------------------------------------------- #
FROM python:3.14-slim AS builder

# Optional build pin. Pip must also satisfy the supported range below.
ARG GAMDL_VERSION=""

ENV VIRTUAL_ENV=/opt/venv
RUN python -m venv "$VIRTUAL_ENV"
ENV PATH="$VIRTUAL_ENV/bin:$PATH"

RUN pip install --no-cache-dir --upgrade pip "setuptools>=84.2.1" wheel

# gamdl first, on its own layer: it is the slowest install and the one most
# likely to change, so keeping it separate keeps rebuilds of our own code fast.
RUN set -eu; \
    set -- "gamdl[widevine]>=5,<6"; \
    if [ -n "$GAMDL_VERSION" ]; then \
        case "$GAMDL_VERSION" in *[!0-9.]*|.*|*.|*..*) echo 'Expected a numeric gamdl 5.x version' >&2; exit 1;; esac; \
        set -- "$@" "gamdl==${GAMDL_VERSION}"; \
    fi; \
    pip install --no-cache-dir "$@" \
    && pip install --no-cache-dir "mutagen>=1.48.1" \
    && gamdl --version

COPY downloader/pyproject.toml /src/downloader/
COPY downloader/gamdl_sync /src/downloader/gamdl_sync
RUN pip install --no-cache-dir --no-deps /src/downloader

RUN pip check && doppler check-gamdl && python -I -B -m gamdl_sync.auth_worker --check

# Stage 2 — runtime
FROM python:3.14-slim

LABEL org.opencontainers.image.title="Doppler downloader" \
      org.opencontainers.image.description="Scheduled Apple Music playlist downloads" \
      org.opencontainers.image.source="https://github.com/thekozugroup/Doppler" \
      org.opencontainers.image.licenses="MIT"

RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates gosu tini \
    && rm -rf /var/lib/apt/lists/*

COPY --from=builder /opt/venv /opt/venv

ENV VIRTUAL_ENV=/opt/venv \
    PATH="/opt/venv/bin:$PATH" \
    PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    CONFIG_DIR=/config \
    OUTPUT_DIR=/data/music \
    TEMP_PATH=/data/temp \
    FREQUENCY=3600

WORKDIR /app
# Only the active link and staged updates need to be writable by PUID.
RUN mkdir -p /config /data/music /data/temp /opt/gamdl-updates \
    && mv /opt/venv/bin/gamdl /opt/venv/bin/gamdl-base \
    && ln -s /opt/venv/bin/gamdl-base /opt/gamdl-updates/gamdl \
    && ln -s /opt/gamdl-updates/gamdl /opt/venv/bin/gamdl \
    && doppler check-gamdl

COPY scripts/entrypoint.sh /app/entrypoint.sh
RUN chmod +x /app/entrypoint.sh

# A file the daemon refreshes as it works, so the check proves progress rather
# than merely proving a process exists.
HEALTHCHECK --interval=60s --timeout=10s --start-period=30s --retries=3 \
    CMD python -c "import json,sys,time; b=json.load(open('/config/.downloader-heartbeat')); sys.exit(0 if time.time()-b['ts'] < 900 and b.get('stalledFor', 0) < 3600 else 1)" || exit 1

# Forward shutdown signals and reap child processes.
ENTRYPOINT ["/usr/bin/tini", "--", "/app/entrypoint.sh"]
CMD ["run"]
