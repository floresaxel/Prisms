#!/usr/bin/env bash
# Prisms restore — load a pg_dump (-Fc) back into Postgres, then PowerSync
# re-replicates and clients re-sync. §5, §15.
#
#   ./scripts/restore.sh <dump-file>     # .dump, or .dump.age / .dump.gpg (backup.sh)
#
# For .age, BACKUP_AGE_IDENTITY names the key file (default ~/.config/age/keys.txt).
set -euo pipefail

DUMP="${1:?usage: restore.sh <dump-file>}"
COMPOSE="${COMPOSE:-docker compose -f docker-compose.prod.yml}"
DB_USER="${POSTGRES_USER:-prisms}"
DB_NAME="${POSTGRES_DB:-prisms}"

[ -f "$DUMP" ] || { echo "no such file: $DUMP" >&2; exit 1; }
open_dump() {
  case "$DUMP" in
    *.age) age -d -i "${BACKUP_AGE_IDENTITY:-$HOME/.config/age/keys.txt}" "$DUMP" ;;
    *.gpg) gpg --batch --decrypt "$DUMP" ;;
    *) cat "$DUMP" ;;
  esac
}
# before anything is stopped or dropped: is this a dump we can open? (Read to the end, so
# that a file cut short is found out now.)
[ "$(open_dump | { head -c 5; cat > /dev/null; })" = "PGDMP" ] || { echo "cannot read $DUMP as a pg_dump" >&2; exit 1; }

has_service() {
  $COMPOSE config --services | grep -qx "$1"
}

echo "→ stopping api so no command applies mid-restore"
$COMPOSE stop api
if has_service powersync; then
  echo "→ stopping powersync so active replication does not block restore"
  $COMPOSE stop powersync
fi

echo "→ restoring $DUMP into $DB_NAME (existing objects are dropped + recreated)"
open_dump | $COMPOSE exec -T postgres pg_restore -U "$DB_USER" -d "$DB_NAME" --clean --if-exists --no-owner --no-privileges

# Everything belongs to the superuser again now. This brings an older dump up to date and
# gives the API and the sync service back what they may use (V-22).
if has_service migrate; then
  echo "→ applying migrations and database roles"
  $COMPOSE run --rm migrate
else
  echo "→ no migrate service in this compose file; run: pnpm --filter @prisms/db db:migrate"
fi

echo "→ starting api"
$COMPOSE start api
if has_service powersync; then
  echo "→ starting powersync"
  $COMPOSE start powersync
fi
echo "✓ restore complete — PowerSync will re-replicate; restart it if needed:"
echo "  $COMPOSE restart powersync"
