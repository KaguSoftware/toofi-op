#!/usr/bin/env bash
# restore-drill: restore one nightly backup (from .github/workflows/db-backup.yml)
# into a SPARE, EMPTY Supabase project and count what came back.
#
# A backup nobody has restored is a hope, not a backup. Do this once before
# going live and again every few months (docs/GO-LIVE.md). The same steps are
# the real restore if the live project is ever lost.
#
# Usage:
#   packages/db/scripts/restore-drill.sh BACKUP.tar.gz.age AGE_KEY_FILE TARGET_DB_URL [LIVE_DB_URL]
#
#   BACKUP.tar.gz.age  a file downloaded from the backup bucket
#   AGE_KEY_FILE       the age private key (keep it off the till PCs and out of the repo)
#   TARGET_DB_URL      connection string of a spare Supabase project with nothing in it
#   LIVE_DB_URL        optional: the live project, to show its counts beside the restored ones
#
# It refuses a target that already has the app's tables, so it can never write
# over the live database. Needs psql, tar and age.
set -euo pipefail

if [ $# -lt 3 ]; then
  sed -n '2,20p' "$0" | sed 's/^# \{0,1\}//'
  exit 2
fi
backup=$1 key=$2 target=$3 live=${4:-}

for tool in psql tar age; do
  command -v "$tool" >/dev/null || { echo "Missing: $tool"; exit 2; }
done
[ -n "$live" ] && [ "$live" = "$target" ] && { echo "The target is the live database. Refusing."; exit 1; }

if [ "$(psql "$target" -tAX -c "select to_regclass('public.venues') is not null")" = "t" ]; then
  echo "The target already has the app's tables. Use a spare, empty project. Refusing."
  exit 1
fi

umask 077
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

age -d -i "$key" "$backup" | tar -C "$work" -xzf -
for f in roles.sql schema.sql data.sql; do
  [ -s "$work/$f" ] || { echo "The backup has no $f."; exit 1; }
done

echo "Restoring into the target (one transaction: all or nothing)..."
psql "$target" --single-transaction -v ON_ERROR_STOP=1 -q \
  -f "$work/roles.sql" \
  -f "$work/schema.sql" \
  -c 'SET session_replication_role = replica' \
  -f "$work/data.sql" >/dev/null

# The nightly housekeeping job is not part of a dump (migration 0123).
psql "$target" -v ON_ERROR_STOP=1 -qtAX \
  -c "set client_min_messages to warning" \
  -c "create extension if not exists pg_cron with schema pg_catalog" \
  -c "select cron.schedule('rop-purge-housekeeping', '30 0 * * *', 'select app.purge_housekeeping()')" >/dev/null

counts="select t, n from (values
  ('venues', (select count(*) from public.venues)),
  ('staff', (select count(*) from public.staff)),
  ('logins', (select count(*) from auth.users)),
  ('menu items', (select count(*) from public.menu_items)),
  ('tabs', (select count(*) from public.tabs)),
  ('payments', (select count(*) from public.payments)),
  ('refunds', (select count(*) from public.refunds)),
  ('stock movements', (select count(*) from public.stock_movements)),
  ('audit log', (select count(*) from public.audit_log))
) as c(t, n)"

echo
echo "Restored:"
psql "$target" -X -P footer=off -c "$counts"
echo "Last payment in the backup: $(psql "$target" -tAX -c "select coalesce(max(created_at)::text, 'none') from public.payments")"
if [ -n "$live" ]; then
  echo
  echo "Live now (it has moved on since the backup, so live counts can be higher):"
  psql "$live" -X -P footer=off -c "$counts"
fi
echo
echo "Drill done. Sign in to the target with a staff login to see the data in the app,"
echo "then delete the spare project (or pause it) so it costs nothing."
