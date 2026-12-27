/** accounting_api: periods, accounts, ledger, statements (journal entries) and budgets. */
import { z } from "zod";
import { type RegisterTools, READ, WRITE, json, input, decodeFile, amount, idLike, writeNoteFor } from "./shared.js";
import {
  MAX_ROWS,
  accountCode,
  accountList,
  accountNumber,
  checkDateOrder,
  checkExactlyOne,
  checkFile,
  dimensionCode,
  dimensionFilter,
  fileArgs,
  id,
  isoDate,
  issue,
  line,
  money,
  nonNegativeMoney,
  requiredLine,
  seriesCode,
  seriesId,
} from "../validation.js";

/** get_ledger_all stops here rather than follow a page count without end (500 rows per page). */
export const MAX_LEDGER_PAGES = 400;

const monthSchema = z
  .array(
    z.strictObject({
      month: z.number().int().min(1).max(12).describe("Period month number (1 = first month of the accounting period)"),
      sum: money,
    }),
  )
  .min(1)
  .max(12);
const budgetAccounts = z
  .array(
    z.strictObject({
      code: accountCode.describe("Account code"),
      period_total_sum: money.optional().describe("Total for the period, distributed evenly across months"),
      months: monthSchema.optional(),
      dimensions: z
        .array(
          z.strictObject({
            dimension_id: id,
            period_total_sum: money.optional(),
            months: monthSchema.optional(),
          }),
        )
        .min(1)
        .max(MAX_ROWS)
        .optional(),
    }),
  )
  .min(1)
  .max(MAX_ROWS);

const ledgerFilters = {
  start_date: isoDate.describe("YYYY-MM-DD"),
  end_date: isoDate.describe("YYYY-MM-DD"),
  accounts: accountList.optional().describe("Comma-separated account codes"),
  series: seriesId
    .optional()
    .describe(
      "Journal series id, e.g. 1=GL, 2=IN (sales), 3=PU (purchases), 5=PJ (payroll). Ids can differ per company; each returned row shows its series code.",
    ),
  dimensions: dimensionFilter.optional().describe("Dimension filter, e.g. 'dim1:100' or 'dim1:100/dim2:200'"),
};
const checkLedgerRange = (v: { start_date: string; end_date: string }, ctx: z.RefinementCtx) =>
  checkDateOrder(v.start_date, v.end_date, "end_date", ctx);

// Shape of a ledger page, as far as get_ledger_all needs it.
const ledgerPage = z.looseObject({
  pagination: z.looseObject({ pagesCount: amount }).optional(),
  data: z.array(z.looseObject({ account: idLike, debit: amount, credit: amount })).default([]),
});

export const registerAccountingTools: RegisterTools = (server, client) => {
  const writeNote = writeNoteFor(client);

  server.registerTool(
    "get_periods",
    {
      description: "List all accounting periods with their ids, names and start/end dates.",
      inputSchema: input({}),
      annotations: READ,
    },
    async () => json(await client.getPeriods()),
  );

  server.registerTool(
    "get_locking_periods",
    {
      description:
        "Lock dates for accounting, sales invoices and purchase invoices. Entries on or before these dates cannot be modified.",
      inputSchema: input({}),
      annotations: READ,
    },
    async () => json(await client.getLockingPeriods()),
  );

  server.registerTool(
    "get_opening_balances",
    {
      description: "Opening balances for an accounting period, optionally filtered by account codes.",
      inputSchema: input({
        period_id: id.describe("Accounting period id (from get_periods)"),
        accounts: accountList.optional().describe("Comma-separated account codes, e.g. '1900,1910'"),
      }),
      annotations: READ,
    },
    async ({ period_id, accounts }) => json(await client.getOpeningBalances(period_id, accounts)),
  );

  server.registerTool(
    "get_accounts",
    {
      description:
        "Chart of accounts: code, names (fi/sv/en), default VAT code and active status. Omit accounts to get all (~1000 rows).",
      inputSchema: input({
        accounts: accountList.optional().describe("Comma-separated account codes to filter, e.g. '1900,1910'"),
      }),
      annotations: READ,
    },
    async ({ accounts }) => json(await client.getAccounts(accounts)),
  );

  server.registerTool(
    "get_vatcodes",
    {
      description: "All VAT codes with id, name, percent and type (sales/purchases). Use ids when creating statements.",
      inputSchema: input({}),
      annotations: READ,
    },
    async () => json(await client.getVatCodes()),
  );

  server.registerTool(
    "get_account_balance",
    {
      description:
        "Debit/credit sums and balance of one account at a date, optionally filtered by dimension. Note: sums cover the current period's postings; opening balances must be posted separately.",
      inputSchema: input({
        account: accountNumber.describe("Account number, e.g. 1910"),
        date: isoDate.describe("YYYY-MM-DD"),
        dimensions: dimensionFilter.optional().describe("Dimension filter, e.g. 'dim1:100'"),
      }),
      annotations: READ,
    },
    async ({ account, date, dimensions }) => json(await client.getAccountBalance(account, date, dimensions)),
  );

  server.registerTool(
    "get_ledger",
    {
      description:
        "Paginated ledger rows for a date range (max 500 per page), with statement id, account, debit/credit, VAT code, series, opening/closing balance and links to source invoices. Filter by accounts, series or dimension.",
      inputSchema: input({
        ...ledgerFilters,
        page: z.number().int().min(1).max(100_000).optional().default(1),
        limit: z.number().int().min(1).max(500).optional().default(100),
      }).superRefine(checkLedgerRange),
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
      inputSchema: input({
        ...ledgerFilters,
        include_rows: z
          .boolean()
          .optional()
          .default(true)
          .describe("false returns only the per-account summary (much smaller)"),
      }).superRefine(checkLedgerRange),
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
        if (pages > MAX_LEDGER_PAGES)
          throw new Error(
            `The ledger for this range has ${pages} pages of 500 rows, more than get_ledger_all fetches at once (${MAX_LEDGER_PAGES}). Narrow the date range or filter by account.`,
          );
        rows.push(...r.data);
        page++;
      } while (page <= pages);
      // A Map, not an object: the account comes from the response, and a key like "__proto__"
      // must stay a key rather than reach Object.prototype.
      const summary = new Map<string, { debit: number; credit: number; net: number; rows: number }>();
      for (const r of rows) {
        const k = String(r.account);
        const s = summary.get(k) ?? { debit: 0, credit: 0, net: 0, rows: 0 };
        s.debit += r.debit;
        s.credit += r.credit;
        s.net += r.debit - r.credit;
        s.rows++;
        summary.set(k, s);
      }
      for (const s of summary.values()) {
        s.debit = +s.debit.toFixed(2);
        s.credit = +s.credit.toFixed(2);
        s.net = +s.net.toFixed(2);
      }
      return json({
        total_rows: rows.length,
        pages_fetched: pages,
        summary_by_account: Object.fromEntries(summary),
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
      inputSchema: input({
        entry_date: isoDate.optional().describe("YYYY-MM-DD (defaults to today)"),
        series_code: seriesCode.optional().describe("Defaults to GL. PU requires purchase_invoice_id."),
        description: line().optional(),
        purchase_invoice_id: id.optional().describe("Only with series_code PU"),
        rows: z
          .array(
            z.strictObject({
              account: accountNumber,
              debit: nonNegativeMoney.optional(),
              credit: nonNegativeMoney.optional(),
              description: line().optional(),
              vatcode_id: id.optional().describe("VAT code id (from get_vatcodes)"),
              dimensions: z
                .record(z.string().regex(/^\d{1,6}$/, "must be a dimension type id"), dimensionCode)
                .optional()
                .describe('Dimension codes keyed by dimension type id, e.g. {"1": "100"}'),
              accrual_start: isoDate.optional().describe("YYYY-MM-DD"),
              accrual_count: z.number().int().min(1).max(600).optional(),
            }),
          )
          .min(2)
          .max(MAX_ROWS),
      }).superRefine((v, ctx) => {
        // Validate before touching the ledger — a clear local error beats a server-side rejection.
        const cents = (n: number | undefined) => Math.round((n ?? 0) * 100);
        let debits = 0,
          credits = 0;
        v.rows.forEach((r, i) => {
          checkExactlyOne(r, "debit", "credit", ["rows", i], ctx);
          debits += cents(r.debit);
          credits += cents(r.credit);
        });
        if (debits !== credits)
          issue(
            ctx,
            ["rows"],
            `Statement does not balance: debits ${(debits / 100).toFixed(2)} ≠ credits ${(credits / 100).toFixed(2)}`,
          );
        if ((v.series_code === "PU") !== (v.purchase_invoice_id !== undefined))
          issue(ctx, ["purchase_invoice_id"], "series_code PU and purchase_invoice_id must be given together");
      }),
      annotations: WRITE,
    },
    async ({ entry_date, series_code, description, purchase_invoice_id, rows }) =>
      json(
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
      ),
  );

  server.registerTool(
    "upload_statement_attachment",
    {
      description: "Attach a file (PDF, JPEG, PNG) to an existing accounting statement." + writeNote,
      inputSchema: input({
        statement_id: id,
        ...fileArgs(["application/pdf", "image/jpeg", "image/png"]),
      }).superRefine(checkFile),
      annotations: WRITE,
    },
    async ({ statement_id, file_base64, filename, mime_type }) =>
      json(await client.uploadStatementAttachment(statement_id, decodeFile(file_base64), filename, mime_type)),
  );

  server.registerTool(
    "get_budgets",
    {
      description: "All budgets, optionally for one accounting period, with monthly breakdowns.",
      inputSchema: input({ accounting_period_id: id.optional() }),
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
      inputSchema: input({ name: requiredLine(), accounting_period_id: id, accounts: budgetAccounts }),
      annotations: WRITE,
    },
    async ({ name, accounting_period_id, accounts }) =>
      json(await client.createBudget({ name, accountingPeriodId: accounting_period_id, accounts })),
  );

  server.registerTool(
    "update_budget",
    {
      description: "Replace a budget. Include ALL accounts and months — anything omitted is cleared." + writeNote,
      inputSchema: input({
        budget_id: id,
        name: requiredLine(),
        accounting_period_id: id,
        accounts: budgetAccounts,
      }),
      annotations: WRITE,
    },
    async ({ budget_id, name, accounting_period_id, accounts }) =>
      json(await client.updateBudget(budget_id, { name, accountingPeriodId: accounting_period_id, accounts })),
  );
};
