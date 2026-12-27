#!/usr/bin/env bash
# Launcher for the Fennoa MCP server. Credentials are read from
# ~/.config/fennoa/env so they never appear in MCP config or shell history.
set -euo pipefail
ENV_FILE="${FENNOA_ENV_FILE:-$HOME/.config/fennoa/env}"

# Read FENNOA_* KEY=VALUE lines as plain text. The file is deliberately not sourced:
# an API key containing $, # or a space must arrive unchanged, and nothing in it is executed.
if [[ -f "$ENV_FILE" ]]; then
  # The file holds an API key. Say so when other users of this computer can read or change it.
  listing="$(ls -lnL "$ENV_FILE")"
  if [[ "${listing:4:6}" != "------" ]]; then
    echo "fennoa-mcp: warning: $ENV_FILE is accessible to other users (${listing:0:10}). Run: chmod 600 \"$ENV_FILE\"" >&2
  fi
  assignment='^[[:space:]]*(export[[:space:]]+)?(FENNOA_[A-Z_]+)=(.*)$'
  quoted='^"(.*)"$|^'"'"'(.*)'"'"'$'
  while IFS= read -r line || [[ -n "$line" ]]; do
    [[ "$line" =~ $assignment ]] || continue
    key="${BASH_REMATCH[2]}"
    value="${BASH_REMATCH[3]%$'\r'}"
    if [[ "$value" =~ $quoted ]]; then value="${BASH_REMATCH[1]}${BASH_REMATCH[2]}"; fi
    export "$key=$value"
  done <"$ENV_FILE"
fi

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
exec node "$DIR/dist/index.js"
