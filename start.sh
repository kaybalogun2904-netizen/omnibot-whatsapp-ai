#!/usr/bin/env bash
set -euo pipefail

# OMNIBOT Resilient Launcher (Linux & Android Termux)
# Automatically restarts if the process exits with a non-zero exit code.

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$DIR"

if [ ! -d "node_modules" ]; then
  echo "[OMNIBOT] Installing dependencies..."
  npm install --omit=dev
fi

if [ ! -f ".env" ] && [ -f ".env.example" ]; then
  echo "[OMNIBOT] No .env found; copying .env.example -> .env"
  cp .env.example .env
fi

BACKOFF=3
MAX_BACKOFF=60

while true; do
  echo "[OMNIBOT] Starting bot at $(date -Iseconds)..."
  set +e
  node index.js
  EXIT_CODE=$?
  set -e

  if [ "$EXIT_CODE" -eq 0 ]; then
    echo "[OMNIBOT] Exited cleanly (code 0). Stopping launcher."
    break
  fi

  echo "[OMNIBOT] Crashed with exit code $EXIT_CODE. Restarting in ${BACKOFF}s..."
  sleep "$BACKOFF"
  BACKOFF=$(( BACKOFF * 2 ))
  if [ "$BACKOFF" -gt "$MAX_BACKOFF" ]; then
    BACKOFF="$MAX_BACKOFF"
  fi
done
