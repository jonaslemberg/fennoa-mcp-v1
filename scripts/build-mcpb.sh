#!/usr/bin/env bash
# Build the Claude Desktop extension (fennoa-mcp-v1.mcpb).
# Stages the compiled server with production dependencies only, then packs it.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
STAGE="$ROOT/build/mcpb"

cd "$ROOT"
npm run build
rm -rf "$STAGE"
mkdir -p "$STAGE/server"
cp -R dist/. "$STAGE/server/"
cp LICENSE package.json package-lock.json "$STAGE/"

# The manifest takes its version from package.json so the two cannot drift.
node -e '
  const fs = require("fs");
  const manifest = JSON.parse(fs.readFileSync("mcpb/manifest.json", "utf8"));
  manifest.version = JSON.parse(fs.readFileSync("package.json", "utf8")).version;
  fs.writeFileSync(process.argv[1] + "/manifest.json", JSON.stringify(manifest, null, 2) + "\n");
' "$STAGE"

(cd "$STAGE" && npm ci --omit=dev --ignore-scripts --no-audit --no-fund)
npx --yes @anthropic-ai/mcpb@2.1.2 pack "$STAGE" "$ROOT/fennoa-mcp-v1.mcpb"
