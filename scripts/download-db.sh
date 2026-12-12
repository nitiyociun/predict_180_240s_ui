#!/usr/bin/env bash
# Dump the remote PostgreSQL database to a local SQL file.
# Usage:
#   ./scripts/download-db.sh [output_file]
# Example:
#   ./scripts/download-db.sh backup-20250101.sql
#
# Reads DATABASE_URL from .env (or the environment).

set -euo pipefail

OUT="${1:-backup-$(date +%Y%m%d-%H%M%S).sql}"
ENV_FILE="${ENV_FILE:-.env}"

if [ -f "$ENV_FILE" ]; then
  DATABASE_URL="$(grep -E '^[[:space:]]*DATABASE_URL=' "$ENV_FILE" |
    tail -n1 | cut -d= -f2- | tr -d '\r' |
    sed -E "s/^[[:space:]]*['\"]?//; s/['\"]?[[:space:]]*$//")"
  export DATABASE_URL
fi

[ -n "${DATABASE_URL:-}" ] || { echo "ERROR: DATABASE_URL not set" >&2; exit 1; }

echo "Dumping database to $OUT ..."
pg_dump "$DATABASE_URL" > "$OUT"
echo "Done. File: $OUT  ($(du -h "$OUT" | cut -f1))"
