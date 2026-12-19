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
 *   FENNOA_BASE_URL       – optional, default https://app.fennoa.com
 *   FENNOA_ALLOW_WRITES   – optional, "1" or "true" enables the write tools (default: reads only)
 */

import { createRequire } from "node:module";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { clientFromEnv, type FennoaClient } from "./fennoa-client.js";
import { registerAccountingTools } from "./tools/accounting.js";
import { registerPurchasesTools } from "./tools/purchases.js";
import { registerSalesTools } from "./tools/sales.js";
import { registerCustomersTools } from "./tools/customers.js";
import { registerDimensionsTools } from "./tools/dimensions.js";

const { version } = createRequire(import.meta.url)("../package.json") as { version: string };

let client: FennoaClient;
try {
  client = clientFromEnv();
} catch (err) {
  // Missing credentials are a setup problem, not a crash: say what to fix and exit.
  console.error(`fennoa-mcp: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
}

const server = new McpServer({ name: "fennoa", version });
for (const register of [
  registerAccountingTools,
  registerPurchasesTools,
  registerSalesTools,
  registerCustomersTools,
  registerDimensionsTools,
]) {
  register(server, client);
}

await server.connect(new StdioServerTransport());
