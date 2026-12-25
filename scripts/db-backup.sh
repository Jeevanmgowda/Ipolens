#!/usr/bin/env bash
# Backs up the app's schemas to a compressed dump and checks that the dump is readable.
#   DATABASE_URL=postgres://... scripts/db-backup.sh [output-directory]
# On Supabase use the session pooler (port 5432), not the transaction pooler (6543).
# The dump holds personal data: keep it encrypted and never in this public repository or its CI artifacts.
set -euo pipefail
: "${DATABASE_URL:?Set DATABASE_URL}"
umask 077
dir="${1:-backups}"
mkdir -p "$dir"
file="$dir/ipolens-$(date -u +%Y%m%dT%H%M%SZ).dump"
trap 'rm -f "$file.partial"' EXIT
pg_dump "$DATABASE_URL" --format=custom --no-owner --no-privileges --schema=public --schema=drizzle --file="$file.partial"
tables=$(pg_restore --list "$file.partial" | grep -c ' TABLE DATA ')
mv "$file.partial" "$file"
echo "$file ($(du -h "$file" | cut -f1), $tables tables)"
