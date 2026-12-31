#!/usr/bin/env bash
# Prisms backup — pg_dump the Postgres source of truth (the only durable state;
# PowerSync storage + client SQLite are derived and rebuild from it). §5, §15.
#
#   ./scripts/backup.sh [output-dir]   # default: ./backups
#
# The file holds everything: password hashes, live sessions, every private note. It is
# readable by you alone (V-22). To take it off this machine, encrypt it as it is written:
#
#   BACKUP_AGE_RECIPIENT=age1…   ./scripts/backup.sh     # https://age-encryption.org
#   BACKUP_GPG_RECIPIENT=you@…   ./scripts/backup.sh
#
# restore.sh reads either back.
set -euo pipefail
umask 077

OUT_DIR="${1:-./backups}"
COMPOSE="${COMPOSE:-docker compose -f docker-compose.prod.yml}"
DB_USER="${POSTGRES_USER:-prisms}"
DB_NAME="${POSTGRES_DB:-prisms}"
STAMP="$(date +%Y%m%d-%H%M%S)"
mkdir -p "$OUT_DIR"
OUT="$OUT_DIR/prisms-$DB_NAME-$STAMP.dump"

seal() { cat; }
if [ -n "${BACKUP_AGE_RECIPIENT:-}" ]; then
  command -v age > /dev/null || { echo "BACKUP_AGE_RECIPIENT is set, but age is not installed" >&2; exit 1; }
  OUT="$OUT.age"
  seal() { age -r "$BACKUP_AGE_RECIPIENT"; }
elif [ -n "${BACKUP_GPG_RECIPIENT:-}" ]; then
  command -v gpg > /dev/null || { echo "BACKUP_GPG_RECIPIENT is set, but gpg is not installed" >&2; exit 1; }
  OUT="$OUT.gpg"
  seal() { gpg --batch --yes --encrypt --recipient "$BACKUP_GPG_RECIPIENT"; }
fi

# Under another name until it is whole: half a dump looks like a backup until the day it is needed.
PART="$OUT.part"
trap 'rm -f "$PART"' EXIT

echo "→ dumping $DB_NAME to $OUT"
$COMPOSE exec -T postgres pg_dump -U "$DB_USER" -d "$DB_NAME" -Fc | seal > "$PART"
chmod 600 "$PART"
mv "$PART" "$OUT"
echo "✓ backup complete: $OUT ($(du -h "$OUT" | cut -f1))"
