#!/bin/sh
# Pass Compose commands to the separate trial stack. Ignore local .env and overrides.
set -eu
cd "$(dirname "$0")/.."
exec docker compose -p doppler-trial --env-file .env.example \
    -f compose.yaml -f docs/compose.trial.yaml "$@"
