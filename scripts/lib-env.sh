#!/usr/bin/env bash
# Shared by backup.sh and restore.sh. Reads single settings from .env without
# sourcing it: .env is Docker-style, not shell, so values such as JSON headers
# would be mangled by a shell. Variables already in the environment win.

datum_env() {
	local key="$1" value
	if [ -n "${!key:-}" ]; then
		printf '%s' "${!key}"
		return
	fi
	[ -f ./.env ] || return 0
	value="$(sed -n "s/^${key}=//p" ./.env | tail -n 1)"
	value="${value%$'\r'}"
	value="${value%\"}"
	value="${value#\"}"
	value="${value%\'}"
	value="${value#\'}"
	value="${value//\$\{HOME\}/$HOME}"
	value="${value//\$HOME/$HOME}"
	printf '%s' "$value"
}
