#!/usr/bin/env bash
# Launcher for the Fennoa MCP server. Credentials are read from
# ~/.config/fennoa/env so they never appear in MCP config or shell history.
set -euo pipefail
ENV_FILE="${FENNOA_ENV_FILE:-$HOME/.config/fennoa/env}"
if [[ -f "$ENV_FILE" ]]; then
  set -a; source "$ENV_FILE"; set +a
fi
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
exec node "$DIR/dist/index.js"
