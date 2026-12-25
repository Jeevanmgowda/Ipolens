#!/usr/bin/env bash
# Restores a dump into an EMPTY database and compares it with the dump. Refuses to touch one that has tables.
#   TARGET_DATABASE_URL=postgres://... scripts/db-restore.sh backups/ipolens-....dump
set -euo pipefail
: "${TARGET_DATABASE_URL:?Set TARGET_DATABASE_URL (a new, empty database)}"
file="${1:?Usage: db-restore.sh <dump>}"
query() { psql "$TARGET_DATABASE_URL" -X -At -v ON_ERROR_STOP=1 -c "$1"; }

existing=$(query "select count(*) from pg_tables where schemaname in ('public', 'drizzle')")
if [ "$existing" -ne 0 ]; then
  echo "Refusing: the target database already has $existing tables." >&2
  exit 1
fi

list=$(mktemp)
trap 'rm -f "$list"' EXIT
# The public schema is already there in a new database.
pg_restore --list "$file" | grep -vE ' (SCHEMA|COMMENT) - (SCHEMA )?public ' > "$list"
query 'create extension if not exists vector' > /dev/null
pg_restore --dbname="$TARGET_DATABASE_URL" --no-owner --no-privileges --exit-on-error --single-transaction --use-list="$list" "$file"

expected=$(grep -c ' TABLE DATA ' "$list")
restored=$(query "select count(*) from pg_tables where schemaname in ('public', 'drizzle')")
unprotected=$(query "select count(*) from pg_tables where schemaname = 'public' and not rowsecurity")
echo "Restored $restored of $expected tables. Tables without row-level security: $unprotected."
query "select 'users ' || (select count(*) from users) || ', family_pans ' || (select count(*) from family_pans) || ', ipo_applications ' || (select count(*) from ipo_applications) || ', ipos ' || (select count(*) from ipos)"
# Grants are not in the dump. On Supabase the API roles get access to new tables by default, so take it away again.
for role in anon authenticated; do
  if [ "$(query "select count(*) from pg_roles where rolname = '$role'")" = 1 ]; then
    query "revoke all on all tables in schema public from $role; revoke all on all sequences in schema public from $role" > /dev/null
  fi
done
[ "$restored" -eq "$expected" ] && [ "$unprotected" -eq 0 ]
