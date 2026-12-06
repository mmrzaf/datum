#!/usr/bin/env bash
# Create a consistent PostgreSQL + artifact backup.
#
#   scripts/backup.sh             host-run Datum: reads DATABASE_URL and ARTIFACT_ROOT from .env
#   scripts/backup.sh --compose   Docker Compose Datum: dumps from the running postgres and
#                                 datum services of the compose project in this directory
#                                 (honours COMPOSE_PROJECT_NAME / COMPOSE_FILE)
#
# A backup that has never been restored is unproven; rehearse scripts/restore.sh
# against an isolated instance regularly.
set -euo pipefail

cd "$(dirname "$0")/.."
MODE=host
[ "$#" -le 1 ] || {
	echo "usage: scripts/backup.sh [--compose]" >&2
	exit 2
}
case "${1:-}" in
'') ;;
--compose) MODE=compose ;;
*)
	echo "usage: scripts/backup.sh [--compose]" >&2
	exit 2
	;;
esac

# shellcheck disable=SC1091
. ./scripts/lib-env.sh

BACKUP_ROOT="$(datum_env BACKUP_ROOT)"
BACKUP_ROOT="${BACKUP_ROOT:-${HOME}/backups/datum}"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
DIR="${BACKUP_ROOT}/datum-${STAMP}"
umask 077
mkdir -p "$DIR"
chmod 700 "$BACKUP_ROOT" "$DIR" 2>/dev/null || true

# An artifact root may live anywhere except over a system directory or one of
# its ancestors. Without this, a mistyped ARTIFACT_ROOT could archive the home
# directory or the whole source tree into a backup.
unsafe_artifact_root() {
	local candidate home root
	candidate="$(realpath -m -- "$1")"
	home="$(realpath -m -- "${HOME:-/nonexistent}")"
	root="$(pwd -P)"
	if [ "$candidate" = "/" ] || [ "$candidate" = "$home" ] || [ "$candidate" = "$root" ]; then
		return 0
	fi
	[[ "$home/" == "$candidate/"* ]] || [[ "$root/" == "$candidate/"* ]]
}

if [ "$MODE" = compose ]; then
	echo "Backing up PostgreSQL from the compose stack…"
	docker compose exec -T postgres pg_dump -U datum -d datum --format=custom --no-owner --no-privileges >"$DIR/datum.dump"
	echo "Backing up artifacts from the compose stack…"
	docker compose exec -T datum tar -C /app/data -czf - artifacts >"$DIR/artifacts.tar.gz"
	LAST_SEQ="$(docker compose exec -T postgres psql -U datum -d datum -tAc 'SELECT COALESCE(max(committed_seq),0) FROM changesets' 2>/dev/null || echo unknown)"
	ARTIFACT_NAME=artifacts
else
	DATABASE_URL="$(datum_env DATABASE_URL)"
	: "${DATABASE_URL:?DATABASE_URL must be set in .env}"
	ARTIFACT_ROOT="$(datum_env ARTIFACT_ROOT)"
	ARTIFACT_ROOT="${ARTIFACT_ROOT:-./data/artifacts}"
	# Resolve a symlink to the tree it names before archiving; otherwise tar
	# would store only the link and the restore would silently be empty.
	ARTIFACT_ROOT="$(realpath -m -- "$ARTIFACT_ROOT")"
	if unsafe_artifact_root "$ARTIFACT_ROOT"; then
		echo "Refusing to back up the unsafe artifact root $ARTIFACT_ROOT" >&2
		exit 1
	fi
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
	LAST_SEQ="$(psql "$DATABASE_URL" -tAc "SELECT COALESCE(max(committed_seq),0) FROM changesets" 2>/dev/null || echo unknown)"
	ARTIFACT_NAME="$(basename "$ARTIFACT_ROOT")"
fi

# An empty dump or archive means the source was unreachable, not that there was nothing to save.
[ -s "$DIR/datum.dump" ] || {
	echo "The database dump is empty; backup failed" >&2
	exit 1
}
tar -tzf "$DIR/artifacts.tar.gz" >/dev/null

cat >"$DIR/manifest.txt" <<MANIFEST
Datum backup
created_at=$STAMP
mode=$MODE
database_url_recorded=no
last_changeset_seq=$(printf '%s' "$LAST_SEQ" | tr -d '[:space:]')
app_version=${APP_VERSION:-unknown}
artifact_root=$ARTIFACT_NAME
MANIFEST

(
	cd "$DIR"
	sha256sum datum.dump artifacts.tar.gz manifest.txt >SHA256SUMS
)

echo "Backup written to $DIR"
echo "Verify with: (cd $DIR && sha256sum -c SHA256SUMS)"
if [ "$MODE" = compose ]; then
	echo "Restore with: scripts/restore.sh $DIR --compose"
else
	echo "Restore with: scripts/restore.sh $DIR"
fi
