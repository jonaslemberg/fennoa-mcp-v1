#!/usr/bin/env node
/**
 * Fennoa API v1 — MCP server
 *
 * Exposes the five Fennoa v1 modules (accounting, purchases, sales, customers, dimensions)
 * as Model Context Protocol tools for Claude Code, Claude Desktop and other MCP clients.
 *
 * Config via environment variables:
 *   FENNOA_API_USER       – required (Fennoa "API-käyttäjä")
 *   FENNOA_API_KEY        – required (Fennoa "API-avain")
 *   FENNOA_BASE_URL       – optional, default https://app.fennoa.com; must be https on fennoa.com
 *   FENNOA_AUDIT_LOG      – optional, where writes are logged; default ~/.config/fennoa/audit.jsonl, "off" disables
 *   FENNOA_ALLOW_WRITES   – optional, "1" or "true" enables the write tools (default: reads only)
 */

import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { clientFromEnv, type FennoaClient } from "./fennoa-client.js";
import { createServer } from "./server.js";

let client: FennoaClient;
try {
  client = clientFromEnv();
} catch (err) {
  // Missing or unusable configuration is a setup problem, not a crash: say what to fix and exit.
  console.error(`fennoa-mcp: ${(err as Error).message}`);
  process.exit(1);
}

await createServer(client).connect(new StdioServerTransport());
