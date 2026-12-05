#!/usr/bin/env bash
# Restore a host-run Datum instance from a backup directory produced by
# scripts/backup.sh. This is destructive: it replaces the target database and
# artifact tree. Test against an isolated database first.
set -euo pipefail

cd "$(dirname "$0")/.."
SOURCE="${1:?usage: scripts/restore.sh <backup-directory> [target-database-url] [target-artifact-root]}"
set -a
# shellcheck disable=SC1091
. ./.env
set +a

: "${DATABASE_URL:?DATABASE_URL must be set in .env}"
TARGET_DATABASE_URL="${2:-$DATABASE_URL}"
TARGET_ARTIFACT_ROOT="${3:-${ARTIFACT_ROOT:-./data/artifacts}}"

if [ ! -d "$SOURCE" ]; then
	echo "Backup directory not found: $SOURCE" >&2
	exit 1
fi
(cd "$SOURCE" && sha256sum -c SHA256SUMS)

printf 'This will replace %s and the artifact tree at %s.\n' "$TARGET_DATABASE_URL" "$TARGET_ARTIFACT_ROOT"
printf 'Type RESTORE to continue: '
read -r confirmation
[ "$confirmation" = "RESTORE" ] || {
	echo "Cancelled"
	exit 1
}

echo "Restoring PostgreSQL…"
pg_restore --clean --if-exists --no-owner --no-privileges --dbname="$TARGET_DATABASE_URL" "$SOURCE/datum.dump"

echo "Restoring artifacts…"
if tar -tzf "$SOURCE/artifacts.tar.gz" | grep -Eq '(^/|(^|/)\.\.(/|$))'; then
	echo "Refusing to restore an artifact archive with absolute or parent-traversal paths" >&2
	exit 1
fi
rm -rf "$TARGET_ARTIFACT_ROOT"
mkdir -p "$TARGET_ARTIFACT_ROOT"
tar --no-same-owner --no-same-permissions --strip-components=1 -C "$TARGET_ARTIFACT_ROOT" -xzf "$SOURCE/artifacts.tar.gz"

echo "Restore complete. Start Datum, run its migrations if the release requires it, and verify:"
echo "  - /healthz"
echo "  - login"
echo "  - a representative object with evidence"
echo "  - search reindex and a ledger query"
echo "Offline copies of deleted data may remain in older backups until retention retires them."
