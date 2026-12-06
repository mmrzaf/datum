#!/usr/bin/env bash
# Restore Datum from a backup directory produced by scripts/backup.sh. This is
# destructive: it replaces the target database and artifact tree. Stop the
# host-run application first and rehearse against an isolated instance.
#
#   scripts/restore.sh <backup> [target-database-url] [target-artifact-root]
#       host-run Datum (defaults come from .env)
#   scripts/restore.sh <backup> --compose
#       Docker Compose Datum: stops the app, restores into the postgres service and the
#       artifact volume, then starts the app again
set -euo pipefail

cd "$(dirname "$0")/.."

usage() {
	echo "usage: scripts/restore.sh <backup-directory> [target-database-url] [target-artifact-root]" >&2
	echo "       scripts/restore.sh <backup-directory> --compose" >&2
	exit 2
}

SOURCE="${1:-}"
[ -n "$SOURCE" ] || usage
shift

MODE=host
TARGET_DATABASE_URL=""
TARGET_ARTIFACT_ROOT=""
if [ "${1:-}" = "--compose" ]; then
	[ "$#" -eq 1 ] || usage
	MODE=compose
	shift
else
	[ "$#" -le 2 ] || usage
	TARGET_DATABASE_URL="${1:-}"
	TARGET_ARTIFACT_ROOT="${2:-}"
fi

# shellcheck disable=SC1091
. ./scripts/lib-env.sh

if [ ! -d "$SOURCE" ]; then
	echo "Backup directory not found: $SOURCE" >&2
	exit 1
fi
(cd "$SOURCE" && sha256sum -c SHA256SUMS)

# Validate the artifact archive before anything destructive happens. A
# truncated or traversing archive must not leave the database replaced and the
# artifacts missing.
LISTING="$(mktemp "${TMPDIR:-/tmp}/datum-artifacts.XXXXXX")"
trap 'rm -f "$LISTING"' EXIT
if ! tar -tzf "$SOURCE/artifacts.tar.gz" >"$LISTING"; then
	echo "The artifact archive is unreadable; restore cancelled before changing anything." >&2
	exit 1
fi
if grep -Eq '(^/|(^|/)\.\.(/|$))' "$LISTING"; then
	echo "Refusing to restore an artifact archive with absolute or parent-traversal paths" >&2
	exit 1
fi

# An artifact root may be restored anywhere, but not over a system directory or
# one of its ancestors. This is the difference between a mistyped path and an
# unrecoverable host.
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
	TARGET_DESCRIPTION="the compose stack's database and artifact volume"
else
	TARGET_DATABASE_URL="${TARGET_DATABASE_URL:-$(datum_env DATABASE_URL)}"
	: "${TARGET_DATABASE_URL:?DATABASE_URL must be set in .env, or pass a target database URL}"
	TARGET_ARTIFACT_ROOT="${TARGET_ARTIFACT_ROOT:-$(datum_env ARTIFACT_ROOT)}"
	TARGET_ARTIFACT_ROOT="${TARGET_ARTIFACT_ROOT:-./data/artifacts}"
	if unsafe_artifact_root "$TARGET_ARTIFACT_ROOT"; then
		echo "Refusing to use $TARGET_ARTIFACT_ROOT as the artifact root" >&2
		exit 1
	fi
	if command -v pgrep >/dev/null 2>&1 &&
		pgrep -f 'apps/server/(dist/server|src/main)\.(js|ts)' >/dev/null; then
		echo "Datum appears to be running. Stop it before restoring, then try again." >&2
		exit 1
	fi
	TARGET_DESCRIPTION="$TARGET_DATABASE_URL and the artifact tree at $TARGET_ARTIFACT_ROOT"
	printf 'Stop the Datum application before continuing: it must not write during the restore.\n'
fi

printf 'This will replace %s.\n' "$TARGET_DESCRIPTION"
printf 'Type RESTORE to continue: '
read -r confirmation
[ "$confirmation" = "RESTORE" ] || {
	echo "Cancelled"
	exit 1
}

if [ "$MODE" = compose ]; then
	docker compose up -d --wait postgres
	# Validate the dump inside the postgres service, before the app is stopped
	# and before pg_restore is allowed to drop anything.
	if ! docker compose exec -T postgres pg_restore --list <"$SOURCE/datum.dump" >/dev/null; then
		echo "The database dump is unreadable; restore cancelled before changing anything." >&2
		exit 1
	fi
	docker compose stop datum
	echo "Restoring PostgreSQL…"
	docker compose exec -T postgres pg_restore -U datum -d datum --clean --if-exists --no-owner --no-privileges --exit-on-error <"$SOURCE/datum.dump"
	echo "Restoring artifacts…"
	docker compose run --rm --no-deps -T --entrypoint sh datum -c \
		'rm -rf /app/data/artifacts/* /app/data/artifacts/.[!.]* 2>/dev/null; tar --no-same-owner --no-same-permissions --strip-components=1 -C /app/data/artifacts -xzf -' \
		<"$SOURCE/artifacts.tar.gz"
	docker compose up -d --wait datum
else
	if ! pg_restore --list "$SOURCE/datum.dump" >/dev/null; then
		echo "The database dump is unreadable; restore cancelled before changing anything." >&2
		exit 1
	fi
	echo "Restoring PostgreSQL…"
	pg_restore --clean --if-exists --no-owner --no-privileges --exit-on-error --dbname="$TARGET_DATABASE_URL" "$SOURCE/datum.dump"
	echo "Restoring artifacts…"
	rm -rf "$TARGET_ARTIFACT_ROOT"
	mkdir -p "$TARGET_ARTIFACT_ROOT"
	tar --no-same-owner --no-same-permissions --strip-components=1 -C "$TARGET_ARTIFACT_ROOT" -xzf "$SOURCE/artifacts.tar.gz"
fi

echo "Restore complete. Verify:"
echo "  - /healthz and login"
echo "  - a representative object with evidence"
echo "  - search reindex (Settings) and a ledger query"
echo "Offline copies of deleted data may remain in older backups until retention retires them."
