# fennoa-mcp-v1

[![CI](https://github.com/jonaslemberg/fennoa-mcp-v1/actions/workflows/ci.yml/badge.svg)](https://github.com/jonaslemberg/fennoa-mcp-v1/actions/workflows/ci.yml)

A [Model Context Protocol](https://modelcontextprotocol.io) server for the
[Fennoa](https://fennoa.com) accounting API v1. It gives Claude Code, Claude Desktop and other MCP
clients 51 tools covering all five API modules: accounting, purchase invoices, sales invoices,
customers and dimensions.

It is meant as an assistant inside ordinary financial-administration work: handling and prebooking
purchase invoices, month-end checks, reconciling the ledger, following up sales payments. It runs on
your own machine and talks only to Fennoa, with your own API credentials.

Built by [Riverhill Ltd](https://riverhill.ltd).

## What you can ask

Once the server is connected, requests like these work without further setup:

- "Which purchase invoices are unpaid, and which of them are overdue?"
- "Summarise October's ledger by account and point out anything unusual."
- "Which sales invoices from last month have not been paid yet?"
- "Show the prebooking of purchase invoice 412 and suggest an account and VAT code."
- "Draft a sales invoice for customer F0001: 10 hours of consulting at 120 €." (needs writes enabled)

## What it covers

- **The whole v1 API.** Accounting, purchase invoices, sales invoices, customers and dimensions,
  with every documented parameter as an explicit schema field.
- **Errors are never passed on as results.** HTTP errors, error bodies, timeouts and redirects to
  the login page all fail loudly, so the model cannot mistake a failure for data.
- **Works where you work.** A launcher for Claude Code, a one-click extension for Claude Desktop,
  and plain stdio for any other MCP client.
- **Tested end to end.** The test suite drives the server over MCP against a mock Fennoa API, and
  runs in CI on Node 22, 24 and 26.

## Safety model

- **Read-only by default.** Every tool that changes data in Fennoa is refused unless
  `FENNOA_ALLOW_WRITES=1` is set. The refusal happens in the client, before any request is sent.
- **Fennoa's own permissions still apply.** An API user with the read-only _Tilintarkastaja_
  (auditor) role cannot write even when the flag is set.
- **Tools are annotated.** All `get_*` tools carry `readOnlyHint: true` and all write tools
  `destructiveHint: true`, so MCP clients can ask for confirmation before a write.
- **Every input is validated before anything is sent.** Each tool has a closed schema: unknown
  arguments are refused, dates must be real calendar dates, amounts are limited to two decimals,
  IBANs must pass their check digits, country and currency codes must be on the ISO lists, text
  has length limits and may not carry control characters. See [Input validation](#input-validation).
- **Credentials go to Fennoa only.** The server refuses to start if `FENNOA_BASE_URL` is anything
  but `https` on `fennoa.com` or one of its subdomains (a loopback address is allowed for the
  tests). Redirects are never followed.
- **Returned data is treated as untrusted.** Supplier names, invoice texts and comments are written
  by outside parties and can contain text aimed at the assistant. The server tells the client so
  in its instructions, but the real controls are the write switch and your own review: keep
  writes off unless you need them, and read what a write tool is about to send.
- **Every write is logged.** Before a write is sent, and again when Fennoa has answered, a line is
  added to a private log on your computer: time, API user, endpoint, the fields sent and the
  outcome. A write that cannot be logged is not sent. See [Audit log](#audit-log).
- **Credentials stay out of client config.** The launcher reads them from a private file, so no
  secret lands in `~/.claude.json` or shell history.

## Setup

Requires Node.js 22 or newer. The launcher script needs bash (macOS, Linux, WSL).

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
# FENNOA_BASE_URL=https://app.fennoa.com   # only https on fennoa.com is accepted
```

Values are read literally, so the key needs no quoting. The file is parsed, never executed. The
launcher warns if the file can be read by other users of the computer.

### Audit log

Writes are recorded in `~/.config/fennoa/audit.jsonl`, one JSON object per line, in a file only
you can read. Each write produces a `request` line before it is sent and a `result` line with the
outcome, linked by `id`. Reads are not logged. Text longer than 300 characters and uploaded files
are recorded as their size and SHA-256, not their content. The API key is never written.

Set `FENNOA_AUDIT_LOG` to another absolute path to move the log, or to `off` to switch it off.
The log holds the accounting data you sent, including any personal data in it; it is yours to
keep, rotate or delete.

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

## Input validation

The rules live in `src/validation.ts` and follow the
[Fennoa API v1 documentation](https://tietopankki.fennoa.com/api-v1-documentation). Where the docs
state no limit, a local cap applies.

| Kind of value | Rule |
|---|---|
| Unknown arguments | refused, at every level of nesting |
| Ids | whole numbers from 1 to 2 147 483 647 |
| Dates | real calendar dates `YYYY-MM-DD`; date-times `YYYY-MM-DD HH:MM:SS` (or with `T`); ranges must not end before they start |
| Money | at most 2 decimals, at most ±999 999 999.99; statement rows may not be negative |
| Percentages | 0 to 100 |
| Account codes and id lists | digits only, comma-separated, at most 200 entries |
| Dimension filters | `dim1:100`, several joined with `/` |
| Text | single-line fields max 255 characters, multi-line max 1000, unless Fennoa documents another limit (approval comment 200, `notes_before` 500, `notes_fixed_width` 8000, payment description 1000); no control characters, no leading or trailing whitespace |
| Country, currency | ISO 3166-1 alpha-2 and ISO 4217, in capitals |
| IBAN, BIC | IBAN without spaces with valid check digits; BIC of 8 or 11 characters |
| Enumerations | series codes, delivery methods, locales, tax classes, invoice types: only the documented values |
| Uploads | PDF everywhere, also JPEG and PNG on statements; max 10 MB; the extension and the first bytes must match the declared type; filename without path separators |
| Finvoice XML | max 5 MB, must be a Finvoice document, no entity declarations, no document type other than `Finvoice.dtd` |

Cross-field rules are checked too: a statement must balance and each row has exactly one of debit
or credit; `PU` series and `purchase_invoice_id` go together; a purchase invoice needs a bank
reference or a message; delivery by email needs an email address; `send_sales_invoice` refuses
address overrides that Fennoa would silently ignore.

The HTTP client repeats the checks that decide where a request goes (ids, dates, lists and free
text in URL paths, field names in bodies), so code that calls the client directly cannot build a
request the tools would have refused.

If Fennoa accepts a value that a rule here refuses, the rule is wrong: please open an issue.

## Project layout

```
src/index.ts           entry point: reads config and serves over stdio
src/server.ts          builds the MCP server from the tool modules
src/fennoa-client.ts   HTTP client: auth, URL building, error handling, the write gate
src/validation.ts      input validation rules shared by every tool
src/tools/*.ts         one file per Fennoa module, each registering its tools
bin/fennoa-mcp.sh      launcher that loads credentials from a private env file
mcpb/manifest.json     Claude Desktop extension manifest
scripts/build-mcpb.sh  assembles and packs the extension
tools/mcpb-packer/     the packing tool, pinned by its own lockfile
test/*.test.mjs        unit and end-to-end tests against a fake Fennoa server
```

## Development

```bash
npm test          # builds, runs every test, fails below 100 % coverage
npm run test:quick  # the same tests without the coverage report
npm run format    # prettier
npm run dev       # run from source with tsx
npm run bundle    # build the Claude Desktop extension
```

The tests start a local HTTP server that mimics Fennoa's responses, so they need no Fennoa account
and never touch real data. For each of the 51 tools they check the exact request a valid call
sends and a list of inputs that must be refused with nothing sent; they also cover the client's
error handling, the write gate, the launcher script, and the built server as a real process over
stdio. `npm test` and CI fail unless line, branch, function and statement coverage of `src/` are
all 100 %. All read tools have additionally been run against a live Fennoa account.

## Fennoa API notes

Verified against a live Fennoa account in autumn 2026:

- Base URL `https://app.fennoa.com/api/<module>/…`; auth is HTTP Basic with the API user as
  username and the API key as password. Wrong user or key → 401; wrong path → 404.
- Responses are wrapped as `{ "status": "ok", "data": … }`. The purchase list wraps each row as
  `{ "PurchaseInvoice": {…} }`.
- Form-encoded endpoints take 1-based arrays: `row[1][account]=1910`.
- Document endpoints (PDF, Finvoice XML, attachments) send an unreliable `Content-Type`, and
  sometimes a JSON wrapper around base64 content. The client decides from the body.
- The purchase list and unbooked filters want date-times in full (`YYYY-MM-DD HH:MM:SS`) and
  answer 400 to a bare date; the client fills in the time.
- The account filter of `opening_balances` is written `accounts:1900,1910`; without the prefix
  Fennoa ignores it and returns every account.
- `account_balance` sums cover the open period's postings only; opening balances are separate.
- The deprecated `set_tags` endpoint is not exposed; use `create_purchase_tags`.
- Docs: https://tietopankki.fennoa.com/api-v1-documentation

## License and disclaimer

MIT, see [LICENSE](LICENSE).

This is an independent, unofficial project. It is not affiliated with or endorsed by Fennoa Oy.
See [PRIVACY.md](PRIVACY.md) for how data flows.
