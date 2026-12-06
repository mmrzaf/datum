#!/usr/bin/env bash
# Install the checked-in hooks. Safe to run outside a Git checkout (Docker
# builds and source archives), where it does nothing.
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

if ! command -v git >/dev/null 2>&1; then
  exit 0
fi
if ! git -C "$root" rev-parse --git-dir >/dev/null 2>&1; then
  exit 0
fi

git -C "$root" config core.hooksPath .githooks
chmod +x "$root/.githooks/pre-commit" "$root/.githooks/commit-msg"
