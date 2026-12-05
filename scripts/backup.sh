#!/usr/bin/env bash
# Create a consistent PostgreSQL + artifact backup for a host-run deployment.
# A backup that has never been restored is unproven; run scripts/restore.sh
# against an isolated instance regularly.
set -euo pipefail

cd "$(dirname "$0")/.."
set -a
# shellcheck disable=SC1091
. ./.env
set +a

: "${DATABASE_URL:?DATABASE_URL must be set in .env}"
ARTIFACT_ROOT="${ARTIFACT_ROOT:-./data/artifacts}"
BACKUP_ROOT="${BACKUP_ROOT:-${HOME}/backups/datum}"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
DIR="${BACKUP_ROOT}/datum-${STAMP}"

mkdir -p "$DIR"
chmod 700 "$BACKUP_ROOT" "$DIR" 2>/dev/null || true

echo "Backing up PostgreSQL…"
pg_dump --format=custom --no-owner --no-privileges --file="$DIR/datum.dump" "$DATABASE_URL"

echo "Backing up artifacts…"
if [ -d "$ARTIFACT_ROOT" ]; then
	tar -C "$(dirname "$ARTIFACT_ROOT")" -czf "$DIR/artifacts.tar.gz" "$(basename "$ARTIFACT_ROOT")"
else
	mkdir -p "$DIR/empty-artifacts"
	tar -C "$DIR/empty-artifacts" -czf "$DIR/artifacts.tar.gz" .
	rmdir "$DIR/empty-artifacts"
fi

cat >"$DIR/manifest.txt" <<EOF
Datum backup
created_at=$STAMP
database_url_recorded=no
last_changeset_seq=$(psql "$DATABASE_URL" -tAc "SELECT COALESCE(max(committed_seq),0) FROM changesets" 2>/dev/null || echo unknown)
app_version=${APP_VERSION:-unknown}
artifact_root=$(basename "$ARTIFACT_ROOT")
EOF

chmod 600 "$DIR/datum.dump" "$DIR/artifacts.tar.gz" "$DIR/manifest.txt"

(
	cd "$DIR"
	sha256sum datum.dump artifacts.tar.gz manifest.txt >SHA256SUMS
	chmod 600 SHA256SUMS
)

echo "Backup written to $DIR"
echo "Verify with: (cd $DIR && sha256sum -c SHA256SUMS)"
echo "Restore with: scripts/restore.sh $DIR"
