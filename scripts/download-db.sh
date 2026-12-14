
#!/usr/bin/env bash
#
# Dump remote PostgreSQL database using a temporary Docker container.
#
# Usage:
#   ./scripts/download-db.sh
#
# Output:
#   data/backup/<db-name>-<YYYY-MM-DD>-<unix>.dump
#
# Reads DATABASE_URL from .env (or environment).
#
# Custom URL:
#   DATABASE_URL="postgresql://user:password@host:5432/my_database?sslmode=require" \
#     ./scripts/download-db.sh

set -euo pipefail

ENV_FILE="${ENV_FILE:-.env}"
PG_IMAGE="postgres:17.12"
BACKUP_DIR="data/backup"

# Load DATABASE_URL from .env only if not already provided.
if [ -z "${DATABASE_URL:-}" ] && [ -f "$ENV_FILE" ]; then
  DATABASE_URL="$(
    grep -E '^[[:space:]]*DATABASE_URL=' "$ENV_FILE" |
      tail -n1 |
      cut -d= -f2- |
      tr -d '\r' |
      sed -E "s/^[[:space:]]*['\"]?//; s/['\"]?[[:space:]]*$//"
  )"
  export DATABASE_URL
fi

# Validate DATABASE_URL
if [ -z "${DATABASE_URL:-}" ]; then
  echo "ERROR: DATABASE_URL not set" >&2
  exit 1
fi

# Extract database name
DB_NAME="$(python3 -c '
import os
from urllib.parse import urlparse, unquote

url = urlparse(os.environ["DATABASE_URL"])
print(unquote(url.path.lstrip("/").split("?")[0]))
')"

if [ -z "$DB_NAME" ]; then
  echo "ERROR: Could not extract database name from DATABASE_URL" >&2
  exit 1
fi

# Sanitize database name for filename
DB_NAME="$(printf '%s' "$DB_NAME" | sed 's/[^a-zA-Z0-9_-]/_/g')"

# Generate backup filename
DATE="$(date +%Y-%m-%d)"
UNIX="$(date +%s)"

mkdir -p "$BACKUP_DIR"

OUT="$BACKUP_DIR/${DB_NAME}-${DATE}-${UNIX}.dump"
TMP="${OUT}.tmp"

echo "Database : $DB_NAME"
echo "Image    : $PG_IMAGE"
echo "Format   : PostgreSQL Custom"
echo "Output   : $OUT"
echo ""

# Run pg_dump inside a temporary Docker container.
if docker run --rm \
  -e DATABASE_URL="$DATABASE_URL" \
  "$PG_IMAGE" \
  pg_dump --no-password --format=custom --compress=6 "$DATABASE_URL" > "$TMP"; then

  if [ ! -s "$TMP" ]; then
    rm -f "$TMP"
    echo "ERROR: Backup file is empty!" >&2
    exit 1
  fi

  # Verify backup format before saving.
  if ! docker run --rm -i "$PG_IMAGE" \
    pg_restore --list < "$TMP" > /dev/null; then
    rm -f "$TMP"
    echo "ERROR: Invalid PostgreSQL backup!" >&2
    exit 1
  fi

  mv "$TMP" "$OUT"

  echo ""
  echo "Backup completed successfully!"
  echo "File : $OUT"
  echo "Size : $(du -h "$OUT" | cut -f1)"

else
  rm -f "$TMP"
  echo "ERROR: Database backup failed!" >&2
  exit 1
fi
