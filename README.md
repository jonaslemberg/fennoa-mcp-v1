# fennoa-mcp-v1

MCP server exposing **every Fennoa API v1 endpoint** — accounting, purchase invoices, sales invoices,
customers and dimensions — as tools for Claude Code, Claude Desktop and other MCP clients.

Built by [Riverhill Ltd](https://riverhill.ltd) on top of [ljack/fennoa-agentic](https://github.com/ljack/fennoa-agentic) (MIT). Changes from the original:
Fennoa's real auth scheme (HTTP Basic, API user + API key) and URL layout (`/api/<module>/…`), strict
HTTP error handling, fixed attachment upload, local validation of journal entries, URL encoding,
full coverage of the purchases / sales / customer / dimension modules, aggregate helpers
(`get_ledger_all`, `get_open_purchase_invoices`), read-only annotations, writes gated behind a flag,
and an end-to-end test suite.

## Setup

```bash
npm install && npm run build
```

Create a Fennoa API user: **Fennoa → Käyttäjät → Luo uusi API-käyttäjä** (needs admin rights; the
read-only *Tilintarkastaja* role is enough for all `get_*` tools). The API user and API key are shown once.

Put the credentials in a file only you can read, e.g. `~/.config/fennoa/env`:

```
FENNOA_API_USER=<API-käyttäjä>
FENNOA_API_KEY=<API-avain>
# FENNOA_ALLOW_WRITES=1      # enable add_/approve_/send_/update_ tools (off by default)
# FENNOA_BASE_URL=https://app.fennoa.com
```

Register with Claude Code using the launcher, which sources that file so no secret lands in `~/.claude.json`:

```bash
claude mcp add --scope user fennoa -- /path/to/fennoa-mcp-v1/bin/fennoa-mcp.sh
```

Restart Claude Code after adding or rebuilding; MCP servers are loaded at session start.

## Tools

| Module | Read | Write (needs `FENNOA_ALLOW_WRITES=1`) |
|---|---|---|
| Accounting | get_periods, get_locking_periods, get_opening_balances, get_accounts, get_vatcodes, get_account_balance, get_ledger, **get_ledger_all**, get_budgets | add_statement, upload_statement_attachment, create_budget, update_budget |
| Purchases | get_purchase_invoices, get_purchase_invoice, **get_open_purchase_invoices**, get_purchase_approval_queue, get_unbooked_purchase_invoices, get_purchase_tags, get_suppliers, get_purchase_finvoice, get_purchase_attachment | approve_purchase_invoice, reject_purchase_invoice, create_purchase_tags, add_purchase_invoice, upload_purchase_attachment, add_purchase_payment |
| Sales | get_sales_invoices, get_sales_invoice, get_sales_invoice_by_number, get_sales_delivery_errors, get_sales_payments, get_sales_invoice_pdf | add_sales_invoice, add_sales_invoice_finvoice, add_sales_payment, approve_sales_invoice, send_sales_invoice, update_sales_invoice_due_date, upload_sales_attachment |
| Customers | get_customers, get_customer, get_customer_by_number | add_customer, update_customer |
| Dimensions | get_dimensions, get_dimension, get_dimension_types | add_dimension, add_dimension_type |

All `get_*` tools carry `readOnlyHint: true`; write tools carry `destructiveHint: true`.

## Test

```bash
npm test     # builds, then runs test/e2e.mjs against a fake Fennoa server
```

## Fennoa API notes (verified against a live account, Oct 2026)

- Base URL `https://app.fennoa.com/api/<module>/…`; auth `Authorization: Basic base64(API_USER:API_KEY)`.
  Wrong user or key → 401; a wrong path → 404.
- Responses are wrapped: `{ "status": "ok", "data": … }`; list endpoints for purchases wrap each row as `{ PurchaseInvoice: {…} }`.
- `account_balance` sums cover the open period's postings only; opening balances are separate.
- Docs: https://tietopankki.fennoa.com/api-v1-documentation

## License and disclaimer

MIT, see [LICENSE](LICENSE). Original work © ljack; fork changes © Riverhill Ltd.

This is an independent, unofficial project. It is not affiliated with or endorsed by Fennoa Oy.
The server runs locally and talks only to Fennoa with your own API credentials; see [PRIVACY.md](PRIVACY.md).
