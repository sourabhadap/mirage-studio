#!/usr/bin/env bash
# One command: set up the venv, fetch sample photos, start Mirage Studio.
set -euo pipefail
cd "$(dirname "$0")"
if [ ! -x .venv/bin/python ]; then
  uv venv --python 3.12 .venv
  uv pip install --python .venv/bin/python -e ".[dev]"
fi
.venv/bin/python scripts/fetch_samples.py
export CACTUS_TELEMETRY=0
exec .venv/bin/python -m mirage_studio "$@"
