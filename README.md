# fennoa-mcp-v1

[![CI](https://github.com/jonaslemberg/fennoa-mcp-v1/actions/workflows/ci.yml/badge.svg)](https://github.com/jonaslemberg/fennoa-mcp-v1/actions/workflows/ci.yml)

A [Model Context Protocol](https://modelcontextprotocol.io) server for the
[Fennoa](https://fennoa.com) accounting API v1. It gives Claude Code, Claude Desktop and other MCP
clients 51 tools covering all five API modules: accounting, purchase invoices, sales invoices,
customers and dimensions.

It is meant as an assistant inside ordinary financial-administration work: handling and prebooking
purchase invoices, month-end checks, reconciling the ledger, following up sales payments. It runs on
your own machine and talks only to Fennoa, with your own API credentials.

Built by [Riverhill Ltd](https://riverhill.ltd) on top of
[ljack/fennoa-agentic](https://github.com/ljack/fennoa-agentic) (MIT). See
[Changes from the original](#changes-from-the-original).

## What you can ask

Once the server is connected, requests like these work without further setup:

- "Which purchase invoices are unpaid, and which of them are overdue?"
- "Summarise October's ledger by account and point out anything unusual."
- "Which sales invoices from last month have not been paid yet?"
- "Show the prebooking of purchase invoice 412 and suggest an account and VAT code."
- "Draft a sales invoice for customer F0001: 10 hours of consulting at 120 €." (needs writes enabled)

## Safety model

- **Read-only by default.** Every tool that changes data in Fennoa is refused unless
  `FENNOA_ALLOW_WRITES=1` is set. The refusal happens in the client, before any request is sent.
- **Fennoa's own permissions still apply.** An API user with the read-only _Tilintarkastaja_
  (auditor) role cannot write even when the flag is set.
- **Tools are annotated.** All `get_*` tools carry `readOnlyHint: true` and all write tools
  `destructiveHint: true`, so MCP clients can ask for confirmation before a write.
- **Journal entries are validated locally.** `add_statement` rejects an entry whose debits and
  credits do not balance before it reaches Fennoa.
- **Credentials stay out of client config.** The launcher reads them from a private file, so no
  secret lands in `~/.claude.json` or shell history.

## Setup

Requires Node.js 20 or newer. The launcher script needs bash (macOS, Linux, WSL).

```bash
git clone https://github.com/jonaslemberg/fennoa-mcp-v1.git
cd fennoa-mcp-v1
npm install && npm run build
```

Create a Fennoa API user: **Fennoa → Käyttäjät → Luo uusi API-käyttäjä** (needs admin rights; the
read-only _Tilintarkastaja_ role is enough for all `get_*` tools). The API user and API key are
shown once.

Put the credentials in a file only you can read. The launcher looks in `~/.config/fennoa/env`:

```bash
mkdir -p ~/.config/fennoa && cp .env.example ~/.config/fennoa/env && chmod 600 ~/.config/fennoa/env
```

```
FENNOA_API_USER=your_api_user_here
FENNOA_API_KEY=your_api_key_here
# FENNOA_ALLOW_WRITES=1      # enable the write tools (off by default)
# FENNOA_BASE_URL=https://app.fennoa.com
```

Values are read literally, so the key needs no quoting. The file is parsed, never executed.

### Claude Code

```bash
claude mcp add --scope user fennoa -- /path/to/fennoa-mcp-v1/bin/fennoa-mcp.sh
```

Restart Claude Code after adding or rebuilding; MCP servers are loaded at session start.

### Claude Desktop extension

`npm run bundle` builds `fennoa-mcp-v1.mcpb`, a one-file extension for Claude Desktop. Open the file
in Claude Desktop to install it; the API user, API key and the write switch are asked for in the
extension's settings, and the key is kept in the operating system's keychain. The extension's
settings texts are in Finnish.

### Other MCP clients

Point the client at the launcher script, for example:

```json
{
  "mcpServers": {
    "fennoa": { "command": "/path/to/fennoa-mcp-v1/bin/fennoa-mcp.sh" }
  }
}
```

The launcher reads `~/.config/fennoa/env` by default; set `FENNOA_ENV_FILE` to use another file.
You can also skip the launcher and run `node dist/index.js` with the variables in the environment.

## Tools

| Module     | Read                                                                                                                                                                                                                       | Write (needs `FENNOA_ALLOW_WRITES=1`)                                                                                                                               |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Accounting | get_periods, get_locking_periods, get_opening_balances, get_accounts, get_vatcodes, get_account_balance, get_ledger, **get_ledger_all**, get_budgets                                                                       | add_statement, upload_statement_attachment, create_budget, update_budget                                                                                            |
| Purchases  | get_purchase_invoices, get_purchase_invoice, **get_open_purchase_invoices**, get_purchase_approval_queue, get_unbooked_purchase_invoices, get_purchase_tags, get_suppliers, get_purchase_finvoice, get_purchase_attachment | approve_purchase_invoice, reject_purchase_invoice, create_purchase_tags, add_purchase_invoice, upload_purchase_attachment, add_purchase_payment                     |
| Sales      | get_sales_invoices, get_sales_invoice, get_sales_invoice_by_number, get_sales_delivery_errors, get_sales_payments, get_sales_invoice_pdf                                                                                   | add_sales_invoice, add_sales_invoice_finvoice, add_sales_payment, approve_sales_invoice, send_sales_invoice, update_sales_invoice_due_date, upload_sales_attachment |
| Customers  | get_customers, get_customer, get_customer_by_number                                                                                                                                                                        | add_customer, update_customer                                                                                                                                       |
| Dimensions | get_dimensions, get_dimension, get_dimension_types                                                                                                                                                                         | add_dimension, add_dimension_type                                                                                                                                   |

Most tools map one-to-one to a Fennoa endpoint. The two in bold are aggregates built on top:
`get_ledger_all` pages through a whole date range and adds a per-account summary, and
`get_open_purchase_invoices` inspects the newest purchase invoices and totals what is unpaid and
overdue.

## Project layout

```
src/index.ts           entry point: reads config, registers the tool modules, serves over stdio
src/fennoa-client.ts   HTTP client: auth, URL building, error handling, the write gate
src/tools/*.ts         one file per Fennoa module, each registering its tools
bin/fennoa-mcp.sh      launcher that loads credentials from a private env file
mcpb/manifest.json     Claude Desktop extension manifest
scripts/build-mcpb.sh  assembles and packs the extension
test/e2e.mjs           end-to-end tests against a fake Fennoa server
```

## Development

```bash
npm test          # builds, then runs the end-to-end suite against a fake Fennoa server
npm run format    # prettier
npm run dev       # run from source with tsx
npm run bundle    # build the Claude Desktop extension
```

The tests start a local HTTP server that mimics Fennoa's responses and drive the real MCP server
over stdio, so they need no Fennoa account and never touch real data. They cover authentication
errors, URL encoding, journal-entry validation, attachment upload, document download and the write
gate; they do not exercise every one of the 51 tools. All read tools have additionally been run
against a live Fennoa account.

## Fennoa API notes

Verified against a live Fennoa account in autumn 2026:

- Base URL `https://app.fennoa.com/api/<module>/…`; auth is HTTP Basic with the API user as
  username and the API key as password. Wrong user or key → 401; wrong path → 404.
- Responses are wrapped as `{ "status": "ok", "data": … }`. The purchase list wraps each row as
  `{ "PurchaseInvoice": {…} }`.
- Form-encoded endpoints take 1-based arrays: `row[1][account]=1910`.
- Document endpoints (PDF, Finvoice XML, attachments) send an unreliable `Content-Type`, and
  sometimes a JSON wrapper around base64 content. The client decides from the body.
- `account_balance` sums cover the open period's postings only; opening balances are separate.
- The deprecated `set_tags` endpoint is not exposed; use `create_purchase_tags`.
- Docs: https://tietopankki.fennoa.com/api-v1-documentation

## Changes from the original

The original project covered the accounting module. This version:

- uses the auth scheme and URL layout that the live v1 API accepts;
- adds the purchases, sales, customer and dimension modules, with every documented parameter as an
  explicit schema field;
- fails loudly on HTTP errors, error bodies, timeouts and login-page redirects instead of passing
  them on as results;
- fixes attachment upload for small files and encodes URL path segments;
- adds the write gate, tool annotations, local validation, the two aggregate tools, the launcher,
  the Claude Desktop extension and the test suite.

## License and disclaimer

MIT, see [LICENSE](LICENSE). Original work © ljack; later changes © Riverhill Ltd.

This is an independent, unofficial project. It is not affiliated with or endorsed by Fennoa Oy.
See [PRIVACY.md](PRIVACY.md) for how data flows.
