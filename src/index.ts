#!/usr/bin/env node
/**
 * Fennoa API v1 — MCP Server
 *
 * Exposes every Fennoa v1 endpoint (accounting, purchases, sales, customers, dimensions)
 * as Model Context Protocol tools for Claude Code, Claude Desktop and other MCP clients.
 *
 * Config via environment variables:
 *   FENNOA_API_USER       – required (Fennoa "API-käyttäjä"; FENNOA_COMPANY_CODE accepted as alias)
 *   FENNOA_API_KEY        – required (Fennoa "API-avain")
 *   FENNOA_BASE_URL       – optional, default https://app.fennoa.com
 *   FENNOA_ALLOW_WRITES   – optional, "1" enables the write tools (default: reads only)
 *   FENNOA_AUTH_SCHEME    – optional, "basic" (default) or "token"
 */

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { clientFromEnv } from "./fennoa-client.js";

const server = new McpServer({ name: "fennoa", version: "2.0.0" });
const client = clientFromEnv();

const READ = { readOnlyHint: true, destructiveHint: false, openWorldHint: true };
const WRITE = { readOnlyHint: false, destructiveHint: true, openWorldHint: true };
const json = (data: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }] });
const writeNote = client.allowWrites ? "" : " (writes are currently DISABLED: set FENNOA_ALLOW_WRITES=1 to enable)";

const fileArgs = {
  file_base64: z.string().describe("File content encoded as base64"),
  filename: z.string().describe("Original filename including extension, e.g. 'receipt.pdf'"),
  mime_type: z.string().describe("MIME type, e.g. 'application/pdf', 'image/jpeg', 'image/png'"),
};
const decodeFile = (b64: string) => {
  const buf = Buffer.from(b64, "base64");
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
};
const monthSchema = z.array(
  z.object({
    month: z.number().int().min(1).max(12).describe("Period month number (1 = first month of the accounting period)"),
    sum: z.number(),
  }),
);
const budgetAccounts = z.array(
  z.object({
    code: z.string().describe("Account code"),
    period_total_sum: z.number().optional().describe("Total for the period, distributed evenly across months"),
    months: monthSchema.optional(),
    dimensions: z
      .array(
        z.object({
          dimension_id: z.number().int(),
          period_total_sum: z.number().optional(),
          months: monthSchema.optional(),
        }),
      )
      .optional(),
  }),
);

// Shapes of the Fennoa responses that the aggregate tools compute on. Only the fields
// those tools read are declared; everything else passes through untouched.
const amount = z.coerce.number();
const idLike = z.union([z.string(), z.number()]);
/** Most endpoints wrap their payload as { status, data }; a few return it bare. */
const unwrap = (r: unknown) => (typeof r === "object" && r !== null && "data" in r ? r.data : r);

const ledgerPage = z.looseObject({
  pagination: z.looseObject({ pagesCount: z.number() }).optional(),
  data: z.array(z.looseObject({ account: idLike, debit: amount, credit: amount })).default([]),
});
const purchaseListItem = z.looseObject({ id: idLike });
const purchaseList = z.array(
  z.union([z.looseObject({ PurchaseInvoice: purchaseListItem }).transform((r) => r.PurchaseInvoice), purchaseListItem]),
);
const purchaseInvoiceDetail = z.looseObject({
  PurchaseInvoice: z.looseObject({
    id: idLike,
    total_due: amount,
    total_gross: amount,
    supplier_name: z.string().nullish(),
    invoice_number: idLike.nullish(),
    invoice_date: z.string().nullish(),
    due_date: z.string().nullish(),
  }),
  ApprovalStatus: z.looseObject({ name: z.string().nullish(), status: z.string().nullish() }).nullish(),
});

// ═══════════════════════ Accounting ═══════════════════════

server.registerTool(
  "get_periods",
  {
    description: "List all accounting periods with their ids, names and start/end dates.",
    inputSchema: {},
    annotations: READ,
  },
  async () => json(await client.getPeriods()),
);

server.registerTool(
  "get_locking_periods",
  {
    description:
      "Lock dates for accounting, sales invoices and purchase invoices. Entries on or before these dates cannot be modified.",
    inputSchema: {},
    annotations: READ,
  },
  async () => json(await client.getLockingPeriods()),
);

server.registerTool(
  "get_opening_balances",
  {
    description: "Opening balances for an accounting period, optionally filtered by account codes.",
    inputSchema: {
      period_id: z.number().int().positive().describe("Accounting period id (from get_periods)"),
      accounts: z.string().optional().describe("Comma-separated account codes, e.g. '1900,1910'"),
    },
    annotations: READ,
  },
  async ({ period_id, accounts }) => json(await client.getOpeningBalances(period_id, accounts)),
);

server.registerTool(
  "get_accounts",
  {
    description:
      "Chart of accounts: code, names (fi/sv/en), default VAT code and active status. Omit accounts to get all (~1000 rows).",
    inputSchema: {
      accounts: z.string().optional().describe("Comma-separated account codes to filter, e.g. '1900,1910'"),
    },
    annotations: READ,
  },
  async ({ accounts }) => json(await client.getAccounts(accounts)),
);

server.registerTool(
  "get_vatcodes",
  {
    description: "All VAT codes with id, name, percent and type (sales/purchases). Use ids when creating statements.",
    inputSchema: {},
    annotations: READ,
  },
  async () => json(await client.getVatCodes()),
);

server.registerTool(
  "get_account_balance",
  {
    description:
      "Debit/credit sums and balance of one account at a date, optionally filtered by dimension. Note: sums cover the current period's postings; opening balances must be posted separately.",
    inputSchema: {
      account: z.number().int().positive().describe("Account number, e.g. 1910"),
      date: z.string().describe("YYYY-MM-DD"),
      dimensions: z.string().optional().describe("Dimension filter, e.g. 'dim1:100'"),
    },
    annotations: READ,
  },
  async ({ account, date, dimensions }) => json(await client.getAccountBalance(account, date, dimensions)),
);

server.registerTool(
  "get_ledger",
  {
    description:
      "Paginated ledger rows for a date range (max 500 per page), with statement id, account, debit/credit, VAT code, series, opening/closing balance and links to source invoices. Filter by accounts, series or dimension.",
    inputSchema: {
      start_date: z.string().describe("YYYY-MM-DD"),
      end_date: z.string().describe("YYYY-MM-DD"),
      accounts: z.string().optional().describe("Comma-separated account codes"),
      series: z
        .string()
        .optional()
        .describe(
          "Journal series id, e.g. 1=GL, 2=IN (sales), 3=PU (purchases), 5=PJ (payroll). Ids can differ per company; each returned row shows its series code.",
        ),
      dimensions: z.string().optional().describe("Dimension filter, e.g. 'dim1:100'"),
      page: z.number().int().positive().optional().default(1),
      limit: z.number().int().min(1).max(500).optional().default(100),
    },
    annotations: READ,
  },
  async ({ start_date, end_date, accounts, series, dimensions, page, limit }) =>
    json(
      await client.getLedger({ startDate: start_date, endDate: end_date, accounts, series, dimensions, page, limit }),
    ),
);

server.registerTool(
  "get_ledger_all",
  {
    description:
      "Fetch ALL ledger rows for a date range by paging through every page (500 per page). Returns rows plus a per-account summary (debit, credit, net, row count). Prefer this over get_ledger for whole-period analysis.",
    inputSchema: {
      start_date: z.string().describe("YYYY-MM-DD"),
      end_date: z.string().describe("YYYY-MM-DD"),
      accounts: z.string().optional().describe("Comma-separated account codes"),
      series: z.string().optional().describe("Journal series id filter"),
      dimensions: z.string().optional(),
      include_rows: z
        .boolean()
        .optional()
        .default(true)
        .describe("false returns only the per-account summary (much smaller)"),
    },
    annotations: READ,
  },
  async ({ start_date, end_date, accounts, series, dimensions, include_rows }) => {
    const rows: z.infer<typeof ledgerPage>["data"] = [];
    let page = 1,
      pages = 1;
    do {
      const r = ledgerPage.parse(
        await client.getLedger({
          startDate: start_date,
          endDate: end_date,
          accounts,
          series,
          dimensions,
          page,
          limit: 500,
        }),
      );
      pages = r.pagination?.pagesCount ?? 1;
      rows.push(...r.data);
      page++;
    } while (page <= pages);
    const summary: Record<string, { debit: number; credit: number; net: number; rows: number }> = {};
    for (const r of rows) {
      const k = String(r.account);
      summary[k] ??= { debit: 0, credit: 0, net: 0, rows: 0 };
      summary[k].debit += r.debit;
      summary[k].credit += r.credit;
      summary[k].net += r.debit - r.credit;
      summary[k].rows++;
    }
    for (const s of Object.values(summary)) {
      s.debit = +s.debit.toFixed(2);
      s.credit = +s.credit.toFixed(2);
      s.net = +s.net.toFixed(2);
    }
    return json({
      total_rows: rows.length,
      pages_fetched: pages,
      summary_by_account: summary,
      rows: include_rows ? rows : undefined,
    });
  },
);

server.registerTool(
  "add_statement",
  {
    description:
      "Create an accounting statement (journal entry). Debits must equal credits; each row has either debit or credit. Returns the new statement id and number." +
      writeNote,
    inputSchema: {
      entry_date: z.string().optional().describe("YYYY-MM-DD (defaults to today)"),
      series_code: z
        .string()
        .optional()
        .describe("CA, GL, GL2–GL6, PU. Defaults to GL. PU requires purchase_invoice_id."),
      description: z.string().optional(),
      purchase_invoice_id: z.number().int().optional(),
      rows: z
        .array(
          z.object({
            account: z.number().int(),
            debit: z.number().optional(),
            credit: z.number().optional(),
            description: z.string().optional(),
            vatcode_id: z.number().int().optional().describe("VAT code id (from get_vatcodes)"),
            dimensions: z
              .record(z.string(), z.string())
              .optional()
              .describe('Dimension codes keyed by dimension type id, e.g. {"1": "100"}'),
            accrual_start: z.string().optional(),
            accrual_count: z.number().int().optional(),
          }),
        )
        .min(2),
    },
    annotations: WRITE,
  },
  async ({ entry_date, series_code, description, purchase_invoice_id, rows }) => {
    // Validate before touching the ledger — a clear local error beats a server-side rejection.
    const cents = (n: number | undefined) => Math.round((n ?? 0) * 100);
    let debits = 0,
      credits = 0;
    rows.forEach((r, i) => {
      if ((r.debit === undefined) === (r.credit === undefined))
        throw new Error(`Row ${i + 1}: provide exactly one of debit or credit`);
      debits += cents(r.debit);
      credits += cents(r.credit);
    });
    if (debits !== credits)
      throw new Error(
        `Statement does not balance: debits ${(debits / 100).toFixed(2)} ≠ credits ${(credits / 100).toFixed(2)}`,
      );
    if (series_code === "PU" && purchase_invoice_id === undefined)
      throw new Error("purchase_invoice_id is required when series_code is PU");
    return json(
      await client.addStatement({
        entryDate: entry_date,
        seriesCode: series_code,
        description,
        purchaseInvoiceId: purchase_invoice_id,
        rows: rows.map((r) => ({
          account: r.account,
          debit: r.debit,
          credit: r.credit,
          description: r.description,
          vatcodeId: r.vatcode_id,
          dimensions: r.dimensions,
          accrualStart: r.accrual_start,
          accrualCount: r.accrual_count,
        })),
      }),
    );
  },
);

server.registerTool(
  "upload_statement_attachment",
  {
    description: "Attach a file (PDF, JPEG, PNG) to an existing accounting statement." + writeNote,
    inputSchema: { statement_id: z.number().int().positive(), ...fileArgs },
    annotations: WRITE,
  },
  async ({ statement_id, file_base64, filename, mime_type }) =>
    json(await client.uploadStatementAttachment(statement_id, decodeFile(file_base64), filename, mime_type)),
);

server.registerTool(
  "get_budgets",
  {
    description: "All budgets, optionally for one accounting period, with monthly breakdowns.",
    inputSchema: { accounting_period_id: z.number().int().positive().optional() },
    annotations: READ,
  },
  async ({ accounting_period_id }) => json(await client.getBudgets(accounting_period_id)),
);

server.registerTool(
  "create_budget",
  {
    description:
      "Create a budget for an accounting period (period_total_sum or per-month values, optional dimension breakdowns)." +
      writeNote,
    inputSchema: { name: z.string(), accounting_period_id: z.number().int().positive(), accounts: budgetAccounts },
    annotations: WRITE,
  },
  async ({ name, accounting_period_id, accounts }) =>
    json(await client.createBudget({ name, accountingPeriodId: accounting_period_id, accounts })),
);

server.registerTool(
  "update_budget",
  {
    description: "Replace a budget. Include ALL accounts and months — anything omitted is cleared." + writeNote,
    inputSchema: {
      budget_id: z.number().int().positive(),
      name: z.string(),
      accounting_period_id: z.number().int().positive(),
      accounts: budgetAccounts,
    },
    annotations: WRITE,
  },
  async ({ budget_id, name, accounting_period_id, accounts }) =>
    json(await client.updateBudget(budget_id, { name, accountingPeriodId: accounting_period_id, accounts })),
);

// ═══════════════════════ Purchases ═══════════════════════

server.registerTool(
  "get_purchase_invoices",
  {
    description:
      "List purchase invoices (ostolaskut) as a thin list {id, is_receipt, created, finvoice_available}. Newest have the highest ids. Use get_purchase_invoice for details.",
    inputSchema: {
      newest: z.number().int().min(1).max(500).optional().describe("Return only the N newest (by id)"),
      is_approved: z.number().int().min(0).max(1).optional(),
      include_receipts: z.number().int().min(0).max(1).optional(),
      exclude_invoices: z.number().int().min(0).max(1).optional(),
      exclude_ids: z.string().optional().describe("Comma-separated ids to exclude"),
      created_after: z.string().optional().describe("YYYY-MM-DD"),
      created_before: z.string().optional().describe("YYYY-MM-DD"),
    },
    annotations: READ,
  },
  async ({ newest, is_approved, include_receipts, exclude_invoices, exclude_ids, created_after, created_before }) => {
    const res = await client.getPurchaseInvoiceList({
      isApproved: is_approved,
      includeReceipts: include_receipts,
      excludeInvoices: exclude_invoices,
      excludeIds: exclude_ids,
      createdAfter: created_after,
      createdBefore: created_before,
    });
    let list = purchaseList.parse(unwrap(res)).sort((a, b) => Number(b.id) - Number(a.id));
    if (newest) list = list.slice(0, newest);
    return json({ count: list.length, invoices: list });
  },
);

server.registerTool(
  "get_purchase_invoice",
  {
    description:
      "One purchase invoice in full: supplier, dates, total_gross, total_due (unpaid), rows, attachments, approval status.",
    inputSchema: { id: z.number().int().positive() },
    annotations: READ,
  },
  async ({ id }) => json(await client.getPurchaseInvoice(id)),
);

server.registerTool(
  "get_open_purchase_invoices",
  {
    description:
      "Purchase invoices not fully paid (total_due > 0): supplier, due date, amount, approval status, plus open and overdue totals. Inspects the N newest invoices; rejected ones are listed separately.",
    inputSchema: {
      scan: z
        .number()
        .int()
        .min(1)
        .max(300)
        .optional()
        .default(40)
        .describe("How many of the newest invoices to inspect"),
    },
    annotations: READ,
  },
  async ({ scan }) => {
    const ids = purchaseList
      .parse(unwrap(await client.getPurchaseInvoiceList()))
      .map((r) => Number(r.id))
      .sort((a, b) => b - a)
      .slice(0, scan);
    type OpenInvoice = {
      id: string | number;
      supplier?: string | null;
      invoice_number?: string | number | null;
      invoice_date?: string | null;
      due_date?: string | null;
      total_gross: number;
      total_due: number;
      approval: string;
    };
    const open: OpenInvoice[] = [];
    const rejected: OpenInvoice[] = [];
    for (const id of ids) {
      const { PurchaseInvoice: inv, ApprovalStatus: st } = purchaseInvoiceDetail.parse(
        unwrap(await client.getPurchaseInvoice(id)),
      );
      const due = inv.total_due;
      if (due <= 0) continue;
      const status = st?.name ?? st?.status ?? "";
      (/reject|hyl/i.test(status) ? rejected : open).push({
        id: inv.id,
        supplier: inv.supplier_name,
        invoice_number: inv.invoice_number,
        invoice_date: inv.invoice_date,
        due_date: inv.due_date,
        total_gross: inv.total_gross,
        total_due: due,
        approval: status,
      });
    }
    const sum = (a: OpenInvoice[]) => +a.reduce((s, r) => s + r.total_due, 0).toFixed(2);
    const today = new Date().toISOString().slice(0, 10);
    return json({
      scanned: ids.length,
      open_count: open.length,
      open_total: sum(open),
      overdue_total: sum(open.filter((r) => r.due_date != null && r.due_date < today)),
      open,
      rejected_unpaid: rejected,
    });
  },
);

server.registerTool(
  "get_purchase_approval_queue",
  {
    description: "Purchase invoices waiting for the API user's approval (20 per page).",
    inputSchema: {
      page: z.number().int().positive().optional(),
      modified_after: z.string().optional().describe("YYYY-MM-DD"),
    },
    annotations: READ,
  },
  async ({ page, modified_after }) =>
    json(await client.getPurchaseApprovalQueue({ page, modifiedAfter: modified_after })),
);

server.registerTool(
  "get_unbooked_purchase_invoices",
  {
    description: "Purchase invoices not yet booked (or prebooked) in accounting, with filters.",
    inputSchema: {
      show_prebooked: z.number().int().min(0).max(1).optional(),
      is_approved: z.number().int().min(0).max(1).optional(),
      modified_after: z.string().optional().describe("YYYY-MM-DD HH:MM:SS"),
      modified_before: z.string().optional(),
    },
    annotations: READ,
  },
  async ({ show_prebooked, is_approved, modified_after, modified_before }) =>
    json(
      await client.getUnbookedPurchaseInvoices({
        showPreBooked: show_prebooked,
        isApproved: is_approved,
        modifiedAfter: modified_after,
        modifiedBefore: modified_before,
      }),
    ),
);

server.registerTool(
  "get_purchase_tags",
  {
    description: "Accounting tags (prebooking: account, VAT code, dimensions) assigned to a purchase invoice.",
    inputSchema: { id: z.number().int().positive() },
    annotations: READ,
  },
  async ({ id }) => json(await client.getPurchaseTags(id)),
);

server.registerTool(
  "get_suppliers",
  {
    description: "Suppliers, paginated, with optional created/modified date filters.",
    inputSchema: {
      page: z.number().int().positive().optional(),
      created_after: z.string().optional(),
      created_before: z.string().optional(),
      modified_after: z.string().optional(),
      modified_before: z.string().optional(),
    },
    annotations: READ,
  },
  async ({ page, created_after, created_before, modified_after, modified_before }) =>
    json(
      await client.getSuppliers({
        page,
        createdAfter: created_after,
        createdBefore: created_before,
        modifiedAfter: modified_after,
        modifiedBefore: modified_before,
      }),
    ),
);

server.registerTool(
  "get_purchase_finvoice",
  {
    description:
      "Original Finvoice XML of a purchase invoice (available 12 months from receipt), returned as base64 with content type.",
    inputSchema: { id: z.number().int().positive() },
    annotations: READ,
  },
  async ({ id }) => json(await client.getPurchaseFinvoice(id)),
);

server.registerTool(
  "get_purchase_attachment",
  {
    description:
      "Download a purchase invoice attachment (base64 + content type + filename). Attachment ids come from get_purchase_invoice → Attachments.",
    inputSchema: { invoice_id: z.number().int().positive(), attachment_id: z.number().int().positive() },
    annotations: READ,
  },
  async ({ invoice_id, attachment_id }) => json(await client.getPurchaseAttachment(invoice_id, attachment_id)),
);

server.registerTool(
  "approve_purchase_invoice",
  {
    description: "Approve a purchase invoice in the approval queue, with optional comment." + writeNote,
    inputSchema: {
      approval_id: z
        .number()
        .int()
        .positive()
        .describe("Approval id from the approval queue (PurchaseInvoiceApproval.id)"),
      comment: z.string().max(200).optional().describe("Max 200 characters"),
    },
    annotations: WRITE,
  },
  async ({ approval_id, comment }) => json(await client.approvePurchaseInvoice(approval_id, comment)),
);

server.registerTool(
  "reject_purchase_invoice",
  {
    description: "Reject a purchase invoice in the approval queue. A reason is mandatory." + writeNote,
    inputSchema: {
      approval_id: z.number().int().positive(),
      comment: z.string().min(1).describe("Reason for rejection"),
    },
    annotations: WRITE,
  },
  async ({ approval_id, comment }) => json(await client.rejectPurchaseInvoice(approval_id, comment)),
);

server.registerTool(
  "create_purchase_tags",
  {
    description:
      "Set accounting tags (prebooking) on a purchase invoice: delivery date and tag rows with percent or sum, account_code, vatcode_id, description, dimensions." +
      writeNote,
    inputSchema: {
      id: z.number().int().positive(),
      tags_delivery_date: z.string().describe("YYYY-MM-DD"),
      tags: z
        .array(
          z.object({
            percent: z
              .number()
              .optional()
              .describe("Percentage of the gross sum being tagged (either percent or sum, not both)"),
            sum: z.number().optional().describe("Sum being tagged (either percent or sum, not both)"),
            account_code: z.string().optional(),
            vatcode_id: z.number().int().optional().describe("Purchase-type VAT code id from get_vatcodes"),
            description: z.string().optional(),
            dimensions: z
              .array(z.object({ dimension_type_id: z.number().int(), dimension_id: z.number().int() }))
              .optional(),
          }),
        )
        .min(1),
    },
    annotations: WRITE,
  },
  async ({ id, tags_delivery_date, tags }) => {
    tags.forEach((t, i) => {
      if ((t.percent === undefined) === (t.sum === undefined))
        throw new Error(`Tag ${i + 1}: give exactly one of percent or sum`);
    });
    return json(await client.createPurchaseTags(id, { tags_delivery_date, tags }));
  },
);

server.registerTool(
  "add_purchase_invoice",
  {
    description:
      "Create a purchase invoice (POST /purchases_api/add, form data). Remember to upload the PDF image with upload_purchase_attachment. Either bank_reference or bank_message is required." +
      writeNote,
    inputSchema: {
      purchase_invoice_type_id: z.number().int().describe("1 = invoice, 2 = credit invoice"),
      purchase_supplier_id: z
        .string()
        .optional()
        .describe("Supplier id; if empty a new supplier is created (non-EU suppliers must exist beforehand)"),
      supplier_name: z.string(),
      supplier_vat_number: z.string().optional(),
      supplier_business_id: z.string().optional().describe("Y-tunnus"),
      supplier_country: z.string().optional().describe("ISO 3166 alpha-2, default FI"),
      invoice_number: z.string().optional(),
      credited_invoice_no: z.string().optional().describe("Credited invoice number, if credit invoice"),
      invoice_date: z.string().describe("YYYY-MM-DD"),
      due_date: z.string().describe("YYYY-MM-DD"),
      discount_date1: z.string().optional().describe("YYYY-MM-DD"),
      discount_percent1: z.number().optional(),
      discount_sum1: z.number().optional(),
      entry_date: z.string().optional().describe("YYYY-MM-DD"),
      bank_account: z.string().describe("IBAN"),
      bank_bic: z.string().describe("BIC/SWIFT"),
      bank_reference: z.string().optional(),
      bank_message: z.string().optional(),
      total_net: z.number().optional().describe("Max 2 decimals"),
      total_gross: z.number().describe("Max 2 decimals"),
      currency: z.string().optional().describe("ISO 4217, default EUR"),
      order_number: z.string().optional(),
      your_reference: z.string().optional(),
      our_reference: z.string().optional(),
      terms_of_payment: z.string().optional(),
      payable_account_code: z.number().optional().describe("e.g. 2780"),
    },
    annotations: WRITE,
  },
  async (fields) => {
    if (!fields.bank_reference && !fields.bank_message)
      throw new Error("Either bank_reference or bank_message is required");
    return json(await client.addPurchaseInvoice(fields));
  },
);

server.registerTool(
  "upload_purchase_attachment",
  {
    description: "Attach a PDF to a purchase invoice." + writeNote,
    inputSchema: { id: z.number().int().positive(), ...fileArgs },
    annotations: WRITE,
  },
  async ({ id, file_base64, filename, mime_type }) =>
    json(await client.uploadPurchaseAttachment(id, decodeFile(file_base64), filename, mime_type)),
);

server.registerTool(
  "add_purchase_payment",
  {
    description:
      "Record a manual payment on a purchase invoice (requires accounting rights). account_code defaults to 199999 (clearing)." +
      writeNote,
    inputSchema: {
      purchase_invoice_id: z.number().int().positive(),
      sum: z.number(),
      payment_date: z.string().describe("YYYY-MM-DD"),
      description: z.string().optional(),
      account_code: z.string().optional(),
    },
    annotations: WRITE,
  },
  async (args) => json(await client.addPurchasePayment(args)),
);

// ═══════════════════════ Sales invoices ═══════════════════════

server.registerTool(
  "get_sales_invoices",
  {
    description: "Paginated list of sales invoices (myyntilaskut).",
    inputSchema: { page: z.number().int().positive().optional().default(1) },
    annotations: READ,
  },
  async ({ page }) => json(await client.getSalesInvoiceList(page)),
);

server.registerTool(
  "get_sales_invoice",
  {
    description:
      "One sales invoice in full: customer, totals (net/VAT/gross), total_paid/total_due, rows with VAT percent, deliveries, payments. Ledger rows link here via links[].id.",
    inputSchema: { id: z.number().int().positive() },
    annotations: READ,
  },
  async ({ id }) => json(await client.getSalesInvoice(id)),
);

server.registerTool(
  "get_sales_invoice_by_number",
  {
    description: "Sales invoice by its invoice number (the number the customer sees, e.g. 1001).",
    inputSchema: { invoice_no: z.union([z.number().int(), z.string()]) },
    annotations: READ,
  },
  async ({ invoice_no }) => json(await client.getSalesInvoiceByNumber(invoice_no)),
);

server.registerTool(
  "get_sales_delivery_errors",
  {
    description: "Sales invoices whose delivery (e-invoice, email, print) failed, with the error message.",
    inputSchema: {},
    annotations: READ,
  },
  async () => json(await client.getSalesDeliveryErrors()),
);

server.registerTool(
  "get_sales_payments",
  {
    description: "Payments received on sales invoices within a date range, each linked to its invoice.",
    inputSchema: {
      from_date: z.string().describe("YYYY-MM-DD"),
      to_date: z.string().describe("YYYY-MM-DD"),
      created_after: z.string().optional().describe("Only payments recorded after this date, YYYY-MM-DD"),
    },
    annotations: READ,
  },
  async ({ from_date, to_date, created_after }) =>
    json(await client.getSalesPayments(from_date, to_date, created_after)),
);

server.registerTool(
  "get_sales_invoice_pdf",
  {
    description: "Sales invoice as PDF (base64 + filename).",
    inputSchema: { id: z.number().int().positive() },
    annotations: READ,
  },
  async ({ id }) => json(await client.getSalesInvoicePdf(id)),
);

server.registerTool(
  "add_sales_invoice",
  {
    description:
      "Create a sales invoice as a draft (POST /sales_api/add, form data). Fennoa calculates all sums: row net = price × quantity × (1 − discount/100). Credit invoices use negative quantities. Approve with approve_sales_invoice, then send_sales_invoice." +
      writeNote,
    inputSchema: {
      customer_no: z.string().optional(),
      account_type_id: z.number().int().optional().describe("1 = company (default), 2 = consumer"),
      name: z.string(),
      name2: z.string().optional(),
      address: z.string(),
      postalcode: z.string(),
      city: z.string(),
      country: z.string().describe("Country code, e.g. FI"),
      phone: z.string().optional(),
      email: z.string().optional(),
      sales_invoice_taxclass_id: z
        .number()
        .int()
        .optional()
        .describe(
          "1 domestic (default), 2 EU services, 3 EU goods, 4 construction, 5 scrap metal, 6 outside EU, 7 domestic VAT-free, 8 triangulation, 9 domestic VAT-free no liability",
        ),
      invoice_type_id: z.number().int().optional().describe("1 debit (default), 2 credit, 3 cash"),
      vat_number: z.string().optional(),
      currency: z.string().optional().describe("ISO 4217"),
      invoice_date: z.string().describe("YYYY-MM-DD"),
      due_date: z.string().describe("YYYY-MM-DD"),
      shipping_date: z.string().optional(),
      cash_discount_date: z.string().optional(),
      cash_discount_percent: z.number().optional(),
      banking_reference: z.string().optional().describe("If omitted Fennoa calculates it"),
      locale: z.string().optional().describe("fi, sv, en"),
      our_reference: z.string().optional(),
      your_reference: z.string().optional(),
      contact_person: z.string().optional(),
      penal_interest: z.number().optional(),
      notes_before: z.string().max(500).optional(),
      delivery_method: z
        .string()
        .optional()
        .describe(
          "postal (default), manual, email, finvoice, consumerfinvoice, consumerdirect; email/finvoice need einvoice_address",
        ),
      einvoice_address: z.string().optional(),
      einvoice_operator: z
        .string()
        .optional()
        .describe("Operator id; 'Peppol' for the Peppol network; empty for email"),
      shipping_name: z.string().optional(),
      shipping_name2: z.string().optional(),
      shipping_address: z.string().optional(),
      shipping_postalcode: z.string().optional(),
      shipping_city: z.string().optional(),
      shipping_country: z.string().optional(),
      delivery_period_start: z.string().optional(),
      delivery_period_end: z.string().optional(),
      credited_invoice_no: z.number().int().optional(),
      proposed_invoice_number: z.number().int().min(100).optional(),
      notes_internal: z.string().optional(),
      sales_factoring_partner_id: z.number().int().optional(),
      order_identifier: z.string().optional(),
      agreement_identifier: z.string().optional(),
      waybill_identifier: z.string().optional(),
      delivery_note_identifier: z.string().optional(),
      delivery_terms: z.string().optional(),
      delivery_method_text: z.string().optional(),
      notes_fixed_width: z
        .union([z.string(), z.array(z.string())])
        .optional()
        .describe("Specification details, max 8000 characters"),
      include_vat: z.number().int().min(0).max(1).optional().describe("1 = prices given incl. VAT"),
      sales_invoice_series_id: z.number().int().optional(),
      auxiliary_name_id: z.number().int().optional(),
      sales_pricelist_id: z.number().int().optional(),
      row: z
        .array(
          z.object({
            product_no: z.string().optional(),
            name: z.string().optional(),
            description: z.string().optional().describe("For a text-only row send description alone"),
            price: z.number().optional(),
            quantity: z.number().optional(),
            unit: z.string().optional(),
            vatpercent: z.number().optional().describe("0, 10, 13.5, 14, 24, 25.5"),
            account_code: z.string().optional().describe("Works only with product_no"),
            discount_percent: z.number().optional(),
            dim: z
              .record(z.string(), z.string())
              .optional()
              .describe('Dimensions keyed by type, e.g. {"dim1": "1000"}'),
          }),
        )
        .min(1)
        .describe("Invoice rows; sent as row[1][...], row[2][...]"),
    },
    annotations: WRITE,
  },
  async (fields) => json(await client.addSalesInvoice(fields)),
);

server.registerTool(
  "add_sales_invoice_finvoice",
  {
    description: "Create a sales invoice from Finvoice XML (invoice number must be numeric and > 100)." + writeNote,
    inputSchema: { finvoice_xml: z.string() },
    annotations: WRITE,
  },
  async ({ finvoice_xml }) => json(await client.addSalesInvoiceFromFinvoice(finvoice_xml)),
);

server.registerTool(
  "add_sales_payment",
  {
    description: "Record a payment against a sales invoice." + writeNote,
    inputSchema: {
      invoice_no: z.union([z.number().int(), z.string()]),
      payment_date: z.string().describe("YYYY-MM-DD"),
      sum: z.number(),
      payment_type: z.union([z.string(), z.number()]).describe("Fennoa payment type"),
      is_factoring: z.number().int().min(0).max(1).default(0),
      description: z.string().optional(),
    },
    annotations: WRITE,
  },
  async (args) => json(await client.addSalesPayment(args)),
);

server.registerTool(
  "approve_sales_invoice",
  {
    description:
      "Approve a draft sales invoice: reserves the invoice number and creates the accounting statement." + writeNote,
    inputSchema: { id: z.number().int().positive() },
    annotations: WRITE,
  },
  async ({ id }) => json(await client.approveSalesInvoice(id)),
);

server.registerTool(
  "send_sales_invoice",
  {
    description:
      "Send an approved sales invoice to the customer; optionally override delivery method and address." + writeNote,
    inputSchema: {
      id: z.number().int().positive(),
      delivery_method: z
        .string()
        .optional()
        .describe(
          "finvoice, email, postal, consumerfinvoice, consumerdirect, manual. If omitted, the invoice's own delivery data is used and nothing else below is applied.",
        ),
      address: z.string().optional().describe("Postal method only"),
      postalcode: z.string().optional().describe("Postal method only"),
      city: z.string().optional().describe("Postal method only"),
      country: z.string().optional().describe("Postal method only"),
      einvoice_address: z.string().optional().describe("Email address for 'email', e-invoice address for 'finvoice'"),
      einvoice_operator_address: z
        .string()
        .optional()
        .describe("Operator, finvoice/consumerfinvoice only, e.g. OKOYFIHH"),
    },
    annotations: WRITE,
  },
  async ({ id, ...delivery }) => json(await client.sendSalesInvoice(id, delivery)),
);

server.registerTool(
  "update_sales_invoice_due_date",
  {
    description: "Change the due date of a sent, unpaid sales invoice (resets reminder count)." + writeNote,
    inputSchema: { id: z.number().int().positive(), due_date: z.string().describe("YYYY-MM-DD") },
    annotations: WRITE,
  },
  async ({ id, due_date }) => json(await client.updateSalesInvoiceDueDate(id, due_date)),
);

server.registerTool(
  "upload_sales_attachment",
  {
    description: "Attach a PDF to a sales invoice." + writeNote,
    inputSchema: { id: z.number().int().positive(), ...fileArgs },
    annotations: WRITE,
  },
  async ({ id, file_base64, filename, mime_type }) =>
    json(await client.uploadSalesAttachment(id, decodeFile(file_base64), filename, mime_type)),
);

// ═══════════════════════ Customers ═══════════════════════

server.registerTool(
  "get_customers",
  {
    description:
      "All customers (optionally only those modified after a date): customer_no, name, address, business id, VAT number, delivery method, e-invoice address.",
    inputSchema: { modified_after: z.string().optional().describe("YYYY-MM-DD") },
    annotations: READ,
  },
  async ({ modified_after }) => json(await client.getCustomers(modified_after)),
);

server.registerTool(
  "get_customer",
  { description: "One customer by internal id.", inputSchema: { id: z.number().int().positive() }, annotations: READ },
  async ({ id }) => json(await client.getCustomer(id)),
);

server.registerTool(
  "get_customer_by_number",
  {
    description: "One customer by customer number (e.g. 'F0001').",
    inputSchema: { customer_no: z.string() },
    annotations: READ,
  },
  async ({ customer_no }) => json(await client.getCustomerByNumber(customer_no)),
);

const customerCommon = {
  name2: z.string().optional(),
  description: z.string().optional(),
  email: z.string().optional(),
  phone: z.string().optional(),
  fax: z.string().optional(),
  website: z.string().optional(),
  business_id: z.string().optional().describe("Y-tunnus, e.g. 1234567-8"),
  vat_number: z.string().optional().describe("e.g. FI12345678"),
  sales_invoice_delivery_method: z
    .string()
    .optional()
    .describe("email, finvoice, postal, consumerfinvoice, consumerdirect, manual"),
  einvoice_address: z.string().optional().describe("E-invoice address, or email address when delivery method is email"),
  einvoice_operator_id: z.string().optional().describe("Operator id, e.g. OKOYFIHH"),
  customer_group_ids: z.array(z.number().int()).optional(),
  locale_id: z.number().int().optional().describe("1 FI, 2 EN, 4 SV (dominates over locale_code)"),
  locale_code: z.string().optional().describe("FI, EN, SV"),
};

server.registerTool(
  "add_customer",
  {
    description:
      "Create a customer (POST /customer_api/add, form data). customer_no is generated if omitted." + writeNote,
    inputSchema: {
      customer_no: z.string().optional(),
      name: z.string(),
      address: z.string(),
      postalcode: z.string(),
      city: z.string(),
      country_id: z.string().describe("ISO 3166-1 alpha-2, e.g. FI"),
      identity_number: z.string().optional().describe("Consumer customer's personal id"),
      account_type_id: z.number().int().optional().describe("1 company, 2 consumer"),
      contact_person: z.string().optional(),
      account_code: z.string().optional().describe("Receivables account, e.g. 1703"),
      ...customerCommon,
    },
    annotations: WRITE,
  },
  async (fields) => json(await client.addCustomer(fields)),
);

server.registerTool(
  "update_customer",
  {
    description:
      "Update a customer by customer number (PUT /customer_api/<customer_no>, JSON). Send only the fields to change." +
      writeNote,
    inputSchema: {
      customer_no: z.string(),
      name: z.string().optional(),
      address: z.string().optional(),
      postalcode: z.string().optional(),
      city: z.string().optional(),
      country_id: z.string().optional().describe("ISO 3166-1 alpha-2"),
      ...customerCommon,
    },
    annotations: WRITE,
  },
  async ({ customer_no, ...fields }) => json(await client.updateCustomer(customer_no, fields)),
);

// ═══════════════════════ Dimensions ═══════════════════════

server.registerTool(
  "get_dimensions",
  {
    description: "All dimensions (laskentakohteet), optionally filtered by code, dimension type and/or active status.",
    inputSchema: {
      code: z.string().optional(),
      dimension_type_id: z.number().int().optional(),
      is_active: z.number().int().min(0).max(1).optional(),
    },
    annotations: READ,
  },
  async ({ code, dimension_type_id, is_active }) =>
    json(await client.getDimensions({ code, dimension_type_id, is_active })),
);

server.registerTool(
  "get_dimension",
  { description: "One dimension by id.", inputSchema: { id: z.number().int().positive() }, annotations: READ },
  async ({ id }) => json(await client.getDimension(id)),
);

server.registerTool(
  "get_dimension_types",
  {
    description: "All dimension types (e.g. cost centre, project), optionally one by id.",
    inputSchema: { dimension_type_id: z.number().int().optional() },
    annotations: READ,
  },
  async ({ dimension_type_id }) => json(await client.getDimensionTypes(dimension_type_id)),
);

server.registerTool(
  "add_dimension",
  {
    description:
      "Create or update a dimension (pass id to update). Required: dimension_type_id, code, name_fi." + writeNote,
    inputSchema: {
      dimension_type_id: z.number().int(),
      code: z.string(),
      name_fi: z.string(),
      name_en: z.string().optional(),
      name_sv: z.string().optional(),
      description: z.string().optional(),
      is_active: z.number().int().min(0).max(1).optional(),
      active_after: z.string().optional(),
      id: z.number().int().optional().describe("Existing dimension id to update"),
    },
    annotations: WRITE,
  },
  async (fields) => json(await client.addDimension(fields)),
);

server.registerTool(
  "add_dimension_type",
  {
    description: "Create a dimension type. Required: name_fi." + writeNote,
    inputSchema: {
      name_fi: z.string(),
      name_en: z.string().optional(),
      name_sv: z.string().optional(),
      description: z.string().optional(),
    },
    annotations: WRITE,
  },
  async (fields) => json(await client.addDimensionType(fields)),
);

// ═══════════════════════ Start ═══════════════════════

const transport = new StdioServerTransport();
await server.connect(transport);
