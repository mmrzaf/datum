#!/usr/bin/env bash
# Build a source-only archive. Personal configuration, databases, uploaded
# artifacts, backups, test output and build products are never included.
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
stamp="$(date -u +%Y%m%dT%H%M%SZ)"
output="${1:-$(dirname "$root")/datum-source-$stamp.tar.gz}"

cd "$root"
files=(
	README.md CONTRIBUTING.md SECURITY.md package.json pnpm-lock.yaml pnpm-workspace.yaml
	tsconfig.base.json tsconfig.json biome.json vitest.config.ts playwright.config.ts
	Dockerfile compose.yaml compose.dev.yaml compose.build.yaml .editorconfig .gitattributes .gitignore
	.dockerignore .npmrc .githooks .github apps packages scripts tests docs
)
for path in "${files[@]}"; do
	if [[ ! -e "$path" ]]; then
		echo "Missing required path: $path" >&2
		exit 1
	fi
done

tmp="$(mktemp "${TMPDIR:-/tmp}/datum-source.XXXXXX.tar")"
trap 'rm -f "$tmp"' EXIT
tar \
	--exclude='node_modules' \
	--exclude='dist' \
	--exclude='coverage' \
	--exclude='data' \
	--exclude='backups' \
	--exclude='tmp' \
	--exclude='test-results' \
	--exclude='playwright-report' \
	--exclude='.env' \
	--exclude='.env.*' \
	--exclude='*.log' \
	--exclude='*.dump' \
	--exclude='*.tar.gz' \
	--exclude='.DS_Store' \
	-cf "$tmp" "${files[@]}"
# .env.example is the one environment file that belongs in a source release.
tar -rf "$tmp" .env.example
gzip -c "$tmp" >"$output"

entries="$(tar -tzf "$output")"
private_env="$(printf '%s\n' "$entries" | grep -E '(^|/)\.env' | grep -v '^\.env\.example$' || true)"
if [ -n "$private_env" ] ||
	printf '%s\n' "$entries" | grep -Eq '(^|/)backups/|(^|/)data/'; then
	echo "Refusing archive: private configuration or local data was included" >&2
	rm -f "$output"
	exit 1
fi
if ! printf '%s\n' "$entries" | grep -qx '\.env\.example'; then
	echo "Refusing archive: .env.example is missing" >&2
	rm -f "$output"
	exit 1
fi

chmod 600 "$output"
echo "$output"
