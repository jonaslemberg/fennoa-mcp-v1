/** accounting_api: periods, accounts, ledger, statements (journal entries) and budgets. */
import { z } from "zod";
import { type RegisterTools, READ, WRITE, json, fileArgs, decodeFile, amount, idLike, writeNoteFor } from "./shared.js";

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
        for (const v of [r.debit, r.credit]) {
          if (v !== undefined && Math.abs(v * 100 - Math.round(v * 100)) > 1e-6)
            throw new Error(`Row ${i + 1}: amounts can have at most 2 decimals`);
        }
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
};
