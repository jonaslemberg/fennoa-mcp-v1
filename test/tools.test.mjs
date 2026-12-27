// Every tool, one by one: what a valid call sends to Fennoa, and which inputs are refused
// before anything is sent. The table is checked for completeness against the tool list.
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { startFake, connect, b64, form, jsonBody, AUTH, PDF, JPEG, PNG, FINVOICE } from "./helpers.mjs";

let fake, c;
before(async () => {
  fake = await startFake();
  c = await connect(fake);
});
after(async () => {
  await c.close();
  await fake.close();
});
beforeEach(() => fake.reset());

const pdfFile = { file_base64: b64(PDF), filename: "receipt.pdf", mime_type: "application/pdf" };
const badFiles = (base) => [
  { ...base, ...pdfFile, file_base64: "/tmp/receipt.pdf" },
  { ...base, ...pdfFile, file_base64: "" },
  { ...base, ...pdfFile, file_base64: b64("just some text, not a pdf") },
  { ...base, ...pdfFile, filename: "../../etc/passwd.pdf" },
  { ...base, ...pdfFile, filename: "receipt" },
  { ...base, ...pdfFile, filename: ".pdf" },
  { ...base, ...pdfFile, filename: "a\r\nContent-Type: text/html.pdf" },
  { ...base, ...pdfFile, filename: "receipt.png" },
  { ...base, ...pdfFile, mime_type: "text/html" },
  { ...base, ...pdfFile, file_base64: b64(Buffer.concat([PDF, Buffer.alloc(10 * 1024 * 1024)])) },
];
const multipart = (content) => (req) => {
  assert.match(req.headers["content-type"], /^multipart\/form-data; boundary=/);
  const body = req.body.toString("latin1");
  assert.match(body, /name="file"; filename="[^"\r\n]+"/);
  assert.ok(body.includes(Buffer.from(content).toString("latin1")), "file bytes present");
  assert.ok(req.body.length < content.length + 600, "nothing but the file is uploaded");
};

const statement = {
  entry_date: "2026-03-01",
  series_code: "GL",
  description: "Lainan lyhennys",
  rows: [
    { account: 1910, credit: 100.5, description: "Pankki", vatcode_id: 58, dimensions: { 1: "100" } },
    { account: 2941, debit: 100.5, accrual_start: "2026-03-01", accrual_count: 12 },
  ],
};
const budget = {
  name: "Budjetti 2027",
  accounting_period_id: 6,
  accounts: [
    { code: "3000", period_total_sum: 120000 },
    {
      code: "4000",
      months: [{ month: 1, sum: -500.25 }],
      dimensions: [{ dimension_id: 7, period_total_sum: 10, months: [{ month: 2, sum: 5 }] }],
    },
  ],
};
const purchaseInvoice = {
  purchase_invoice_type_id: 1,
  supplier_name: "Toimittaja Oy",
  invoice_date: "2026-11-01",
  due_date: "2026-11-15",
  bank_account: "FI2112345600000785",
  bank_bic: "NDEAFIHH",
  bank_reference: "RF18539007547034",
  total_gross: 124,
};
const salesInvoice = {
  name: "Asiakas Oy",
  address: "Katu 1",
  postalcode: "00170",
  city: "Helsinki",
  country: "FI",
  invoice_date: "2026-12-01",
  due_date: "2026-12-15",
  row: [{ name: "Konsultointi", price: 140, quantity: 6.5, unit: "h", vatpercent: 25.5 }],
};
const customer = { name: "Asiakas Oy", address: "Katu 1", postalcode: "00170", city: "Helsinki", country_id: "FI" };

/**
 * name → { ok: [[args, method, url, bodyCheck?], …], bad: [args, …] }
 * `url` is the exact request target Fennoa receives.
 */
const TOOLS = {
  // ─────────────── accounting ───────────────
  get_periods: { ok: [[{}, "GET", "/api/accounting_api/get/periods"]], bad: [] },
  get_locking_periods: { ok: [[{}, "GET", "/api/accounting_api/get/locking_periods"]], bad: [] },
  get_vatcodes: { ok: [[{}, "GET", "/api/accounting_api/get/vatcodes"]], bad: [] },
  get_opening_balances: {
    ok: [
      [{ period_id: 5 }, "GET", "/api/accounting_api/get/opening_balances/5"],
      [{ period_id: 5, accounts: "1900,1910" }, "GET", "/api/accounting_api/get/opening_balances/5/accounts:1900,1910"],
    ],
    bad: [
      {},
      { period_id: 0 },
      { period_id: 1.5 },
      { period_id: "5" },
      { period_id: 2 ** 31 },
      { period_id: 5, accounts: "1900, 1910" },
      { period_id: 5, accounts: "1900,../../sales_api" },
      { period_id: 5, accounts: "" },
      { period_id: 5, accounts: Array(201).fill("1").join(",") },
    ],
  },
  get_accounts: {
    ok: [
      [{}, "GET", "/api/accounting_api/get/accounts"],
      [{ accounts: "1900,1910" }, "GET", "/api/accounting_api/get/accounts/1900,1910"],
    ],
    bad: [{ accounts: "1900,1910 x/y" }, { accounts: ".." }, { accounts: "1900;1910" }, { accounts: 1900 }],
  },
  get_account_balance: {
    ok: [
      [{ account: 1910, date: "2026-12-31" }, "GET", "/api/accounting_api/get/account_balance/1910/2026-12-31"],
      [
        { account: 1910, date: "2024-02-29", dimensions: "dim1:100" },
        "GET",
        "/api/accounting_api/get/account_balance/1910/2024-02-29/dim1:100",
      ],
    ],
    bad: [
      { account: 1910 },
      { account: -1, date: "2026-12-31" },
      { account: 1910, date: "31.12.2026" },
      { account: 1910, date: "2026-02-30" },
      { account: 1910, date: "2026-12-31/../../x" },
      { account: 1910, date: "2026-12-31", dimensions: "100" },
      { account: 1910, date: "2026-12-31", dimensions: "dim1:100?x=1" },
    ],
  },
  get_ledger: {
    ok: [
      [
        { start_date: "2026-01-01", end_date: "2026-01-31" },
        "GET",
        "/api/accounting_api/get/ledger/2026-01-01/2026-01-31?page=1&limit=100",
      ],
      [
        {
          start_date: "2026-01-01",
          end_date: "2026-01-31",
          accounts: "1900,1910",
          series: "1",
          dimensions: "dim1:100/dim2:Projekti A",
          page: 2,
          limit: 500,
        },
        "GET",
        "/api/accounting_api/get/ledger/2026-01-01/2026-01-31/accounts:1900,1910/series:1/dim1:100/dim2:Projekti%20A?page=2&limit=500",
      ],
    ],
    bad: [
      { start_date: "2026-01-01" },
      { start_date: "2026-02-01", end_date: "2026-01-31" },
      { start_date: "2026-01-01", end_date: "2026-01-31", limit: 501 },
      { start_date: "2026-01-01", end_date: "2026-01-31", limit: 0 },
      { start_date: "2026-01-01", end_date: "2026-01-31", page: 0 },
      { start_date: "2026-01-01", end_date: "2026-01-31", series: "GL" },
      { start_date: "2026-01-01", end_date: "2026-01-31", accounts: "accounts:1900" },
      { start_date: "2026-01-01", end_date: "2026-01-31", dimensions: "dim1:100/../x" },
      { start_date: "1899-12-31", end_date: "2026-01-31" },
      { start_date: "2026-01-01T00:00:00", end_date: "2026-01-31" },
    ],
  },
  get_ledger_all: {
    ok: [
      [
        { start_date: "2026-01-01", end_date: "2026-01-31", accounts: "1910" },
        "GET",
        "/api/accounting_api/get/ledger/2026-01-01/2026-01-31/accounts:1910?page=1&limit=500",
      ],
    ],
    bad: [
      { start_date: "2026-02-01", end_date: "2026-01-31" },
      { start_date: "2026-01-01", end_date: "2026-01-31", include_rows: "no" },
      { start_date: "2026-01-01", end_date: "2026-01-31", page: 2 },
    ],
  },
  add_statement: {
    ok: [
      [
        statement,
        "POST",
        "/api/accounting_api/add",
        (req) => {
          assert.equal(req.headers["content-type"], "application/x-www-form-urlencoded");
          assert.deepEqual(form(req), {
            entry_date: "2026-03-01",
            statement_series_code: "GL",
            description: "Lainan lyhennys",
            "row[1][account]": "1910",
            "row[1][credit]": "100.5",
            "row[1][description]": "Pankki",
            "row[1][vatcode]": "58",
            "row[1][dim_1]": "100",
            "row[2][account]": "2941",
            "row[2][debit]": "100.5",
            "row[2][accrual_start]": "2026-03-01",
            "row[2][accrual_count]": "12",
          });
        },
      ],
      [
        { series_code: "PU", purchase_invoice_id: 9, rows: statement.rows.map(({ dimensions, ...r }) => r) },
        "POST",
        "/api/accounting_api/add",
        (req) => assert.equal(form(req).purchase_invoice_id, "9"),
      ],
    ],
    bad: [
      {},
      { rows: [] },
      { rows: [{ account: 1910, credit: 100 }] },
      {
        rows: [
          { account: 1910, credit: 100 },
          { account: 4000, debit: 99.99 },
        ],
      },
      {
        rows: [
          { account: 1910, credit: 100, debit: 100 },
          { account: 4000, debit: 100 },
        ],
      },
      { rows: [{ account: 1910 }, { account: 4000 }] },
      {
        rows: [
          { account: 1910, credit: 100 },
          { account: 4000, debit: 100.004 },
        ],
      },
      {
        rows: [
          { account: 1910, credit: -100 },
          { account: 4000, debit: -100 },
        ],
      },
      {
        rows: [
          { account: 1910, credit: 1e12 },
          { account: 4000, debit: 1e12 },
        ],
      },
      { ...statement, entry_date: "1.3.2026" },
      { ...statement, series_code: "IN" },
      { ...statement, series_code: "PU" },
      { ...statement, purchase_invoice_id: 9 },
      { ...statement, description: "line one\nline two" },
      { ...statement, description: "x".repeat(256) },
      { ...statement, description: "nul\u0000byte" },
      { ...statement, description: " padded " },
      { ...statement, description: "lone surrogate \ud800" },
      { ...statement, rows: [{ ...statement.rows[0], dimensions: { "1][account": "100" } }, statement.rows[1]] },
      { ...statement, rows: [{ ...statement.rows[0], dimensions: { 1: "a&b=c" } }, statement.rows[1]] },
      { ...statement, rows: [{ ...statement.rows[0], extra: 1 }, statement.rows[1]] },
      { ...statement, rows: [{ ...statement.rows[0], accrual_count: 0 }, statement.rows[1]] },
      { ...statement, rows: [{ ...statement.rows[0], account: "1910" }, statement.rows[1]] },
      { rows: Array.from({ length: 501 }, (_, i) => ({ account: 1910, [i % 2 ? "debit" : "credit"]: 1 })) },
    ],
  },
  upload_statement_attachment: {
    ok: [
      [{ statement_id: 12, ...pdfFile }, "POST", "/api/accounting_api/do/upload_attachment/12", multipart(PDF)],
      [
        { statement_id: 12, file_base64: b64(JPEG), filename: "kuitti.JPG", mime_type: "image/jpeg" },
        "POST",
        "/api/accounting_api/do/upload_attachment/12",
        multipart(JPEG),
      ],
      [
        { statement_id: 12, file_base64: b64(PNG), filename: "kuva ä.png", mime_type: "image/png" },
        "POST",
        "/api/accounting_api/do/upload_attachment/12",
        multipart(PNG),
      ],
    ],
    bad: [{ ...pdfFile }, ...badFiles({ statement_id: 12 })],
  },
  get_budgets: {
    ok: [
      [{}, "GET", "/api/accounting_api/get/budgets"],
      [{ accounting_period_id: 5 }, "GET", "/api/accounting_api/get/budgets?accountingPeriodId=5"],
    ],
    bad: [{ accounting_period_id: "5" }, { accounting_period_id: 0 }],
  },
  create_budget: {
    ok: [
      [
        budget,
        "POST",
        "/api/accounting_api/add/budgets",
        (req) => {
          assert.equal(req.headers["content-type"], "application/json");
          assert.deepEqual(jsonBody(req), {
            name: budget.name,
            accounting_period_id: 6,
            accounts: budget.accounts,
          });
        },
      ],
    ],
    bad: [
      { ...budget, name: "" },
      { ...budget, accounts: [] },
      { ...budget, accounts: [{ code: "30 00" }] },
      { ...budget, accounts: [{ code: "3000", months: [{ month: 13, sum: 1 }] }] },
      { ...budget, accounts: [{ code: "3000", months: [{ month: 1, sum: 1.001 }] }] },
      { ...budget, accounts: [{ code: "3000", months: [] }] },
      { ...budget, accounts: [{ code: "3000", dimensions: [{ dimension_id: 0 }] }] },
      { ...budget, accounts: [{ code: "3000", surprise: true }] },
      { ...budget, accounting_period_id: undefined },
    ],
  },
  update_budget: {
    ok: [
      [
        { budget_id: 3, ...budget },
        "PATCH",
        "/api/accounting_api/budgets/3",
        (req) => assert.equal(jsonBody(req).accounting_period_id, 6),
      ],
    ],
    bad: [{ ...budget }, { budget_id: -3, ...budget }, { budget_id: 3, ...budget, accounts: "all" }],
  },

  // ─────────────── purchases ───────────────
  get_purchase_invoices: {
    ok: [
      [{}, "GET", "/api/purchases_api/get/list"],
      [
        {
          newest: 2,
          is_approved: 1,
          include_receipts: 1,
          exclude_invoices: 0,
          exclude_ids: "20,21",
          created_after: "2026-01-01",
          created_before: "2026-05-01",
        },
        "GET",
        "/api/purchases_api/get/list?isApproved=1&includeReceipts=1&excludeInvoices=0&excludeIds=20%2C21&createdAfter=2026-01-01+00%3A00%3A00&createdBefore=2026-05-01+00%3A00%3A00",
      ],
    ],
    bad: [
      { newest: 0 },
      { newest: 501 },
      { is_approved: 2 },
      { include_receipts: true },
      { exclude_ids: "20,21&isApproved=0" },
      { created_after: "2026-05-01", created_before: "2026-01-01" },
      { created_after: "yesterday" },
    ],
  },
  get_purchase_invoice: {
    ok: [[{ id: 100 }, "GET", "/api/purchases_api/100"]],
    bad: [{}, { id: 0 }, { id: "100" }, { id: 1e10 }, { id: 100.5 }],
  },
  get_open_purchase_invoices: {
    ok: [[{ scan: 1 }, "GET", "/api/purchases_api/get/list"]],
    bad: [{ scan: 0 }, { scan: 301 }, { scan: "all" }],
  },
  get_purchase_approval_queue: {
    ok: [
      [{}, "GET", "/api/purchases_api/get/approval_queue"],
      [
        { page: 2, modified_after: "2026-10-01T14:21:22" },
        "GET",
        "/api/purchases_api/get/approval_queue/2?modifiedAfter=2026-10-01T14%3A21%3A22",
      ],
    ],
    bad: [{ page: 0 }, { modified_after: "2026-10-01T25:00:00" }, { modified_after: "2026-10-01T14:21:22Z" }],
  },
  get_unbooked_purchase_invoices: {
    ok: [
      [{}, "GET", "/api/purchases_api/get/unbooked"],
      [
        {
          show_prebooked: 1,
          is_approved: 0,
          modified_after: "2026-04-25 12:48:00",
          modified_before: "2026-04-26",
        },
        "GET",
        "/api/purchases_api/get/unbooked?showPreBooked=1&isApproved=0&modifiedAfter=2026-04-25+12%3A48%3A00&modifiedBefore=2026-04-26+00%3A00%3A00",
      ],
    ],
    bad: [
      { show_prebooked: 2 },
      { modified_after: "2026-04-25 12:60:00" },
      { modified_after: "2026-04-25 12:48:61" },
      { modified_after: "2026-04-26", modified_before: "2026-04-25 23:59" },
    ],
  },
  get_purchase_tags: { ok: [[{ id: 1000 }, "GET", "/api/purchases_api/get/tags/1000"]], bad: [{}, { id: -1 }] },
  get_suppliers: {
    ok: [
      [{}, "GET", "/api/purchases_api/get/suppliers"],
      [
        {
          page: 2,
          created_after: "2026-01-01",
          created_before: "2026-06-30",
          modified_after: "2026-02-01",
          modified_before: "2026-02-28",
        },
        "GET",
        "/api/purchases_api/get/suppliers?page=2&createdAfter=2026-01-01&createdBefore=2026-06-30&modifiedAfter=2026-02-01&modifiedBefore=2026-02-28",
      ],
    ],
    bad: [
      { created_after: "2019-06-31" },
      { created_after: "2026-06-30", created_before: "2026-01-01" },
      { modified_after: "2026-06-30", modified_before: "2026-01-01" },
      { page: 1.5 },
    ],
  },
  get_purchase_finvoice: {
    ok: [[{ id: 1000 }, "GET", "/api/purchases_api/get/finvoice/1000", null, { body: FINVOICE }]],
    bad: [{}, { id: "1000" }],
  },
  get_purchase_attachment: {
    ok: [[{ invoice_id: 10, attachment_id: 3 }, "GET", "/api/purchases_api/get/attachment/10/3", null, { body: PDF }]],
    bad: [{ invoice_id: 10 }, { invoice_id: 10, attachment_id: 0 }, { invoice_id: "10", attachment_id: 3 }],
  },
  approve_purchase_invoice: {
    ok: [
      [{ approval_id: 7 }, "POST", "/api/purchases_api/do/approve/7", (req) => assert.equal(req.body.length, 0)],
      [
        { approval_id: 7, comment: "OK, tarkastettu: 1,5 h" },
        "POST",
        "/api/purchases_api/do/approve/7/OK,%20tarkastettu:%201,5%20h",
      ],
    ],
    bad: [
      {},
      { approval_id: 0 },
      { approval_id: 7, comment: "" },
      { approval_id: 7, comment: "x".repeat(201) },
      { approval_id: 7, comment: "a/b" },
      { approval_id: 7, comment: "../../reject/8/x" },
      { approval_id: 7, comment: "50%" },
      { approval_id: 7, comment: "why?" },
      { approval_id: 7, comment: "a#b" },
      { approval_id: 7, comment: "a\\b" },
      { approval_id: 7, comment: "two\nlines" },
    ],
  },
  reject_purchase_invoice: {
    ok: [
      [
        { approval_id: 7, comment: "Väärä summa" },
        "POST",
        "/api/purchases_api/do/reject/7/V%C3%A4%C3%A4r%C3%A4%20summa",
      ],
    ],
    bad: [
      { approval_id: 7 },
      { approval_id: 7, comment: "" },
      { approval_id: 7, comment: ".." },
      { approval_id: 7, comment: "a/b" },
    ],
  },
  create_purchase_tags: {
    ok: [
      [
        {
          id: 302,
          tags_delivery_date: "2026-10-14",
          tags: [
            { percent: 60, account_code: "7530", vatcode_id: 15, description: "Polttoaine" },
            { percent: 40, account_code: "7570", dimensions: [{ dimension_type_id: 1, dimension_id: 4 }] },
          ],
        },
        "POST",
        "/api/purchases_api/do/create_tags/302",
        (req) => {
          const body = jsonBody(req);
          assert.equal(body.tags_delivery_date, "2026-10-14");
          assert.equal(body.tags.length, 2);
          assert.deepEqual(body.tags[1].dimensions, [{ dimension_type_id: 1, dimension_id: 4 }]);
        },
      ],
      [
        { id: 302, tags_delivery_date: "2026-10-14", tags: [{ sum: 11.07, account_code: "7530" }] },
        "POST",
        "/api/purchases_api/do/create_tags/302",
      ],
    ],
    bad: [
      { id: 302, tags_delivery_date: "2026-10-14" },
      { id: 302, tags_delivery_date: "2026-10-14", tags: [] },
      { id: 302, tags_delivery_date: "2026-10-14", tags: [{ account_code: "7530" }] },
      { id: 302, tags_delivery_date: "2026-10-14", tags: [{ percent: 50, sum: 5, account_code: "7530" }] },
      { id: 302, tags_delivery_date: "2026-10-14", tags: [{ percent: 60 }, { percent: 60 }] },
      { id: 302, tags_delivery_date: "2026-10-14", tags: [{ percent: 0 }] },
      { id: 302, tags_delivery_date: "2026-10-14", tags: [{ percent: 101 }] },
      { id: 302, tags_delivery_date: "2026-10-14", tags: [{ sum: 1.999 }] },
      { id: 302, tags_delivery_date: "2026-10-14", tags: [{ sum: 1, account_code: "75 30" }] },
      { id: 302, tags_delivery_date: "2026-10-14", tags: [{ sum: 1, dimensions: [] }] },
      { id: 302, tags_delivery_date: "2026-10-14", tags: [{ sum: 1, dimensions: [{ dimension_type_id: 1 }] }] },
      { id: 302, tags_delivery_date: "2026-10-14", tags: [{ sum: 1, dim_1: 100 }] },
      { id: 302, tags_delivery_date: "14.10.2026", tags: [{ sum: 1 }] },
    ],
  },
  add_purchase_invoice: {
    ok: [
      [
        purchaseInvoice,
        "POST",
        "/api/purchases_api/add",
        (req) =>
          assert.deepEqual(form(req), {
            purchase_invoice_type_id: "1",
            supplier_name: "Toimittaja Oy",
            invoice_date: "2026-11-01",
            due_date: "2026-11-15",
            bank_account: "FI2112345600000785",
            bank_bic: "NDEAFIHH",
            bank_reference: "RF18539007547034",
            total_gross: "124",
          }),
      ],
      [
        {
          ...purchaseInvoice,
          purchase_invoice_type_id: 2,
          bank_reference: undefined,
          bank_message: "Hyvityslasku 55",
          credited_invoice_no: "55",
          purchase_supplier_id: "17",
          supplier_vat_number: "FI25939313",
          supplier_business_id: "2593931-3",
          supplier_country: "SE",
          invoice_number: "INV-2026/11",
          discount_date1: "2026-11-08",
          discount_percent1: 2,
          discount_sum1: 2.48,
          entry_date: "2026-11-01",
          bank_bic: "NDEAFIHHXXX",
          total_net: -100,
          total_gross: -124,
          currency: "SEK",
          order_number: "PO 12",
          your_reference: "Jonas",
          our_reference: "Myyjä",
          terms_of_payment: "14 pv netto",
          payable_account_code: 2780,
        },
        "POST",
        "/api/purchases_api/add",
        (req) => {
          const f = form(req);
          assert.equal(f.bank_message, "Hyvityslasku 55");
          assert.equal(f.total_gross, "-124");
          assert.equal("bank_reference" in f, false);
        },
      ],
    ],
    bad: [
      { ...purchaseInvoice, bank_reference: undefined },
      { ...purchaseInvoice, purchase_invoice_type_id: 3 },
      { ...purchaseInvoice, supplier_name: "" },
      { ...purchaseInvoice, bank_account: "FI2112345600000786" },
      { ...purchaseInvoice, bank_account: "FI21 1234 5600 0007 85" },
      { ...purchaseInvoice, bank_account: "not an iban" },
      { ...purchaseInvoice, bank_bic: "NDEAFI" },
      { ...purchaseInvoice, bank_bic: "ndeafihh" },
      { ...purchaseInvoice, bank_reference: "RF18 5390 0754 7034" },
      { ...purchaseInvoice, bank_message: "" },
      { ...purchaseInvoice, total_gross: 124.001 },
      { ...purchaseInvoice, total_gross: "124" },
      { ...purchaseInvoice, currency: "EURO" },
      { ...purchaseInvoice, currency: "eur" },
      { ...purchaseInvoice, supplier_country: "Finland" },
      { ...purchaseInvoice, supplier_country: "XX" },
      { ...purchaseInvoice, due_date: "2026-11-31" },
      { ...purchaseInvoice, discount_percent1: 101 },
      { ...purchaseInvoice, discount_sum1: 0 },
      { ...purchaseInvoice, purchase_supplier_id: "17 OR 1=1" },
      { ...purchaseInvoice, credited_invoice_no: "55" },
      { ...purchaseInvoice, invoice_number: "x".repeat(41) },
      { ...purchaseInvoice, payable_account_code: "2780" },
      { ...purchaseInvoice, "row[1][account]": "1910" },
    ],
  },
  upload_purchase_attachment: {
    ok: [[{ id: 302, ...pdfFile }, "POST", "/api/purchases_api/do/upload_attachment/302", multipart(PDF)]],
    bad: [...badFiles({ id: 302 }), { id: 302, file_base64: b64(PNG), filename: "kuva.png", mime_type: "image/png" }],
  },
  add_purchase_payment: {
    ok: [
      [
        { purchase_invoice_id: 123, sum: 100, payment_date: "2026-12-01" },
        "POST",
        "/api/purchases_api/do/add_payment",
        (req) => assert.deepEqual(jsonBody(req), { purchase_invoice_id: 123, sum: 100, payment_date: "2026-12-01" }),
      ],
      [
        {
          purchase_invoice_id: 123,
          sum: -5.5,
          payment_date: "2026-12-01",
          description: "Korjaus",
          account_code: "1910",
        },
        "POST",
        "/api/purchases_api/do/add_payment",
        (req) => assert.equal(jsonBody(req).account_code, "1910"),
      ],
    ],
    bad: [
      { purchase_invoice_id: 123, sum: 100 },
      { purchase_invoice_id: 123, sum: 100.123, payment_date: "2026-12-01" },
      { purchase_invoice_id: 123, sum: Number.MAX_VALUE, payment_date: "2026-12-01" },
      { purchase_invoice_id: 123, sum: 100, payment_date: "2026-12-01", account_code: 1910 },
      { purchase_invoice_id: 123, sum: 100, payment_date: "2026-12-01", description: "a\tb" },
    ],
  },

  // ─────────────── sales ───────────────
  get_sales_invoices: {
    ok: [
      [{}, "GET", "/api/sales_api?page=1"],
      [{ page: 3 }, "GET", "/api/sales_api?page=3"],
    ],
    bad: [{ page: 0 }, { page: "2" }],
  },
  get_sales_invoice: { ok: [[{ id: 100 }, "GET", "/api/sales_api/100"]], bad: [{}, { id: 0 }] },
  get_sales_invoice_by_number: {
    ok: [
      [{ invoice_no: 1071 }, "GET", "/api/sales_api/get/invoice_no/1071"],
      [{ invoice_no: "00123" }, "GET", "/api/sales_api/get/invoice_no/00123"],
    ],
    bad: [
      {},
      { invoice_no: "" },
      { invoice_no: "10/71" },
      { invoice_no: "abc" },
      { invoice_no: 0 },
      { invoice_no: ".." },
    ],
  },
  get_sales_delivery_errors: { ok: [[{}, "GET", "/api/sales_api/get/delivery_errors"]], bad: [] },
  get_sales_payments: {
    ok: [
      [{ from_date: "2026-12-01", to_date: "2026-12-31" }, "GET", "/api/sales_api/get/payments/2026-12-01/2026-12-31"],
      [
        { from_date: "2026-12-01", to_date: "2026-12-31", created_after: "2026-12-10" },
        "GET",
        "/api/sales_api/get/payments/2026-12-01/2026-12-31/created_after:2026-12-10",
      ],
    ],
    bad: [
      { from_date: "2026-12-01" },
      { from_date: "2026-12-31", to_date: "2026-12-01" },
      { from_date: "2026-12-01", to_date: "2026-12-31", created_after: "2026-12-10 10:00" },
    ],
  },
  get_sales_invoice_pdf: {
    ok: [[{ id: 1 }, "GET", "/api/sales_api/get/pdf/1", null, { body: PDF }]],
    bad: [{}, { id: "1" }],
  },
  add_sales_invoice: {
    ok: [
      [
        salesInvoice,
        "POST",
        "/api/sales_api/add",
        (req) =>
          assert.deepEqual(form(req), {
            name: "Asiakas Oy",
            address: "Katu 1",
            postalcode: "00170",
            city: "Helsinki",
            country: "FI",
            invoice_date: "2026-12-01",
            due_date: "2026-12-15",
            "row[1][name]": "Konsultointi",
            "row[1][price]": "140",
            "row[1][quantity]": "6.5",
            "row[1][unit]": "h",
            "row[1][vatpercent]": "25.5",
          }),
      ],
      [
        {
          ...salesInvoice,
          customer_no: "F0022",
          account_type_id: 1,
          name2: "Talous",
          phone: "+358 40 123 4567",
          email: "laskut@example.com",
          sales_invoice_taxclass_id: 2,
          invoice_type_id: 2,
          vat_number: "2593931-3",
          currency: "EUR",
          shipping_date: "2026-12-02",
          cash_discount_date: "2026-12-08",
          cash_discount_percent: 2,
          banking_reference: "13",
          locale: "en",
          our_reference: "Jonas",
          your_reference: "PO-7",
          contact_person: "Maija Meikäläinen",
          penal_interest: 7,
          notes_before: "Kiitos tilauksesta.\nLisätiedot alla.",
          delivery_method: "email",
          einvoice_address: "laskut@example.com",
          shipping_name: "Varasto",
          shipping_name2: "Portti 2",
          shipping_address: "Varastokatu 2",
          shipping_postalcode: "00180",
          shipping_city: "Helsinki",
          shipping_country: "FI",
          delivery_period_start: "2026-11-01",
          delivery_period_end: "2026-11-30",
          credited_invoice_no: 1071,
          proposed_invoice_number: 1080,
          notes_internal: "sisäinen",
          sales_factoring_partner_id: 0,
          order_identifier: "O-1",
          agreement_identifier: "A-1",
          waybill_identifier: "W-1",
          delivery_note_identifier: "D-1",
          delivery_terms: "EXW",
          delivery_method_text: "Nouto",
          notes_fixed_width: ["rivi 1", "rivi 2"],
          include_vat: 0,
          sales_invoice_series_id: 1,
          auxiliary_name_id: 1,
          sales_pricelist_id: 1,
          row: [
            {
              product_no: "P-1",
              account_code: "3001",
              price: 10,
              quantity: -2,
              discount_percent: 10,
              dim: { dim1: "1000" },
            },
            { description: "Vain tekstiä" },
          ],
        },
        "POST",
        "/api/sales_api/add",
        (req) => {
          const f = form(req);
          assert.equal(f["notes_fixed_width[1]"], "rivi 1");
          assert.equal(f["row[1][dim][dim1]"], "1000");
          assert.equal(f["row[2][description]"], "Vain tekstiä");
          assert.equal(f.einvoice_address, "laskut@example.com");
        },
      ],
      [
        {
          ...salesInvoice,
          delivery_method: "finvoice",
          einvoice_address: "003725939313",
          einvoice_operator: "Peppol",
          notes_fixed_width: "yksi kenttä",
        },
        "POST",
        "/api/sales_api/add",
        (req) => assert.equal(form(req).einvoice_operator, "Peppol"),
      ],
    ],
    bad: [
      { ...salesInvoice, name: undefined },
      { ...salesInvoice, row: [] },
      { ...salesInvoice, row: [{}] },
      { ...salesInvoice, row: [{ name: "x", account_code: "3001" }] },
      { ...salesInvoice, row: [{ name: "x", vatpercent: 255 }] },
      { ...salesInvoice, row: [{ name: "x", price: 1.1234567 }] },
      { ...salesInvoice, row: [{ name: "x", dim: { "dim1][x": "1" } }] },
      { ...salesInvoice, row: [{ name: "x", unknown: 1 }] },
      { ...salesInvoice, country: "fi" },
      { ...salesInvoice, country: "FIN" },
      { ...salesInvoice, postalcode: "00170\n" },
      { ...salesInvoice, invoice_date: "2026-13-01" },
      { ...salesInvoice, email: "not-an-email" },
      { ...salesInvoice, phone: "call me" },
      { ...salesInvoice, locale: "de" },
      { ...salesInvoice, delivery_method: "fax" },
      { ...salesInvoice, delivery_method: "email" },
      { ...salesInvoice, delivery_method: "email", einvoice_address: "003725939313" },
      { ...salesInvoice, delivery_method: "finvoice" },
      { ...salesInvoice, einvoice_address: "a b" },
      { ...salesInvoice, einvoice_operator: "OKOY FIHH" },
      { ...salesInvoice, sales_invoice_taxclass_id: 10 },
      { ...salesInvoice, invoice_type_id: 0 },
      { ...salesInvoice, account_type_id: 3 },
      { ...salesInvoice, notes_before: "x".repeat(501) },
      { ...salesInvoice, notes_fixed_width: "x".repeat(8001) },
      { ...salesInvoice, notes_fixed_width: ["x".repeat(5000), "y".repeat(5000)] },
      { ...salesInvoice, proposed_invoice_number: 99 },
      { ...salesInvoice, shipping_city: "Turku" },
      { ...salesInvoice, delivery_period_start: "2026-12-01", delivery_period_end: "2026-11-01" },
      { ...salesInvoice, credited_invoice_no: 1071 },
      { ...salesInvoice, include_vat: 2 },
      { ...salesInvoice, penal_interest: -1 },
      { ...salesInvoice, customer_no: "F0022/../1" },
      { ...salesInvoice, sales_factoring_partner_id: -1 },
      { ...salesInvoice, total_gross: 100 },
    ],
  },
  add_sales_invoice_finvoice: {
    ok: [
      [
        { finvoice_xml: FINVOICE },
        "POST",
        "/api/sales_api/add/finvoice",
        (req) => assert.deepEqual(form(req), { finvoice: FINVOICE }),
      ],
      [
        { finvoice_xml: '<?xml version="1.0"?>\n<!DOCTYPE Finvoice SYSTEM "Finvoice.dtd">\n<Finvoice Version="1.3"/>' },
        "POST",
        "/api/sales_api/add/finvoice",
      ],
      [{ finvoice_xml: "<Finvoice></Finvoice>" }, "POST", "/api/sales_api/add/finvoice"],
    ],
    bad: [
      {},
      { finvoice_xml: "" },
      { finvoice_xml: "not xml" },
      { finvoice_xml: '<?xml version="1.0"?><Invoice/>' },
      {
        finvoice_xml:
          '<?xml version="1.0"?><!DOCTYPE Finvoice [<!ENTITY x SYSTEM "file:///etc/passwd">]><Finvoice>&x;</Finvoice>',
      },
      { finvoice_xml: '<?xml version="1.0"?><!DOCTYPE Finvoice SYSTEM "http://evil.example/x.dtd"><Finvoice/>' },
      { finvoice_xml: '<?xml version="1.0"?><Finvoice>\u0000</Finvoice>' },
      { finvoice_xml: '<?xml version="1.0"?><Finvoice>\ud800</Finvoice>' },
      { finvoice_xml: `<Finvoice>${"x".repeat(5 * 1024 * 1024)}</Finvoice>` },
    ],
  },
  add_sales_payment: {
    ok: [
      [
        { invoice_no: "00123", payment_date: "2026-06-06", sum: 12.5, payment_type: 3 },
        "POST",
        "/api/sales_api/add/payment",
        (req) =>
          assert.deepEqual(form(req), {
            invoice_no: "00123",
            payment_date: "2026-06-06",
            sum: "12.5",
            payment_type: "3",
            is_factoring: "0",
          }),
      ],
      [
        {
          invoice_no: 1071,
          payment_date: "2026-06-06",
          sum: 12.5,
          payment_type: 2,
          is_factoring: 1,
          description: "Käteinen",
        },
        "POST",
        "/api/sales_api/add/payment",
        (req) => assert.equal(form(req).is_factoring, "1"),
      ],
    ],
    bad: [
      { invoice_no: 1071, payment_date: "2026-06-06", sum: 12.5 },
      { invoice_no: 1071, payment_date: "2026-06-06", sum: 12.555, payment_type: 3 },
      { invoice_no: "1071&sum=1", payment_date: "2026-06-06", sum: 12.5, payment_type: 3 },
      { invoice_no: 1071, payment_date: "2026-06-06", sum: 12.5, payment_type: "cash" },
      { invoice_no: 1071, payment_date: "2026-06-06", sum: 12.5, payment_type: 3, is_factoring: 2 },
      { invoice_no: 1071, payment_date: "2026-06-06", sum: 12.5, payment_type: 3, description: "x".repeat(1001) },
    ],
  },
  approve_sales_invoice: {
    ok: [
      [{ id: 1 }, "POST", "/api/sales_api/do/approve/1", (req) => assert.equal(req.body.length, 0), { status: 204 }],
    ],
    bad: [{}, { id: -1 }, { id: 1, force: true }],
  },
  send_sales_invoice: {
    ok: [
      [{ id: 1 }, "POST", "/api/sales_api/do/send/1", (req) => assert.equal(req.body.length, 0)],
      [
        { id: 1, delivery_method: "postal", address: "Katu 1", postalcode: "00170", city: "Helsinki", country: "FI" },
        "POST",
        "/api/sales_api/do/send/1",
        (req) =>
          assert.deepEqual(form(req), {
            delivery_method: "postal",
            address: "Katu 1",
            postalcode: "00170",
            city: "Helsinki",
            country: "FI",
          }),
      ],
      [
        { id: 1, delivery_method: "email", einvoice_address: "laskut@example.com" },
        "POST",
        "/api/sales_api/do/send/1",
        (req) => assert.equal(form(req).einvoice_address, "laskut@example.com"),
      ],
      [
        { id: 1, delivery_method: "finvoice", einvoice_address: "003725939313", einvoice_operator_address: "OKOYFIHH" },
        "POST",
        "/api/sales_api/do/send/1",
      ],
      [{ id: 1, delivery_method: "finvoice" }, "POST", "/api/sales_api/do/send/1"],
      [{ id: 1, delivery_method: "manual" }, "POST", "/api/sales_api/do/send/1"],
    ],
    bad: [
      {},
      { id: 1, einvoice_address: "laskut@example.com" },
      { id: 1, delivery_method: "carrier pigeon" },
      { id: 1, delivery_method: "postal", einvoice_address: "laskut@example.com" },
      { id: 1, delivery_method: "email", einvoice_address: "003725939313" },
      { id: 1, delivery_method: "email", einvoice_address: "a@example.com", einvoice_operator_address: "OKOYFIHH" },
      { id: 1, delivery_method: "email", city: "Helsinki" },
      { id: 1, delivery_method: "finvoice", city: "Helsinki" },
      { id: 1, delivery_method: "manual", einvoice_address: "003725939313" },
      { id: 1, delivery_method: "postal", country: "Suomi" },
      { id: 1, delivery_method: "postal", postalcode: "" },
    ],
  },
  update_sales_invoice_due_date: {
    ok: [
      [
        { id: 77, due_date: "2027-01-15" },
        "PATCH",
        "/api/sales_api/sales_invoice/77",
        (req) => assert.deepEqual(jsonBody(req), { due_date: "2027-01-15" }),
      ],
    ],
    bad: [{ id: 77 }, { id: 77, due_date: "15.1.2027" }, { id: 77, due_date: "2027-01-15", status: "paid" }],
  },
  upload_sales_attachment: {
    ok: [[{ id: 77, ...pdfFile }, "POST", "/api/sales_api/do/upload_attachment/77", multipart(PDF)]],
    bad: badFiles({ id: 77 }),
  },

  // ─────────────── customers ───────────────
  get_customers: {
    ok: [
      [{}, "GET", "/api/customer_api/"],
      [{ modified_after: "2026-01-01" }, "GET", "/api/customer_api/?modifiedAfter=2026-01-01"],
    ],
    bad: [{ modified_after: "2026" }, { modified_after: "2026-01-01&x=1" }],
  },
  get_customer: { ok: [[{ id: 2 }, "GET", "/api/customer_api/2"]], bad: [{}, { id: "get" }] },
  get_customer_by_number: {
    ok: [[{ customer_no: "F0001" }, "GET", "/api/customer_api/get/customer_no/F0001"]],
    bad: [
      {},
      { customer_no: "" },
      { customer_no: ".." },
      { customer_no: "F0001/../../2" },
      { customer_no: "F 1" },
      { customer_no: "x".repeat(33) },
    ],
  },
  add_customer: {
    ok: [
      [customer, "POST", "/api/customer_api/add", (req) => assert.deepEqual(form(req), customer)],
      [
        {
          ...customer,
          customer_no: "F0030",
          name2: "Talous",
          description: "Uusi asiakas\nkaksi riviä",
          email: "info@example.com",
          phone: "040 1234567",
          fax: "09 123456",
          website: "https://example.com",
          business_id: "2593931-3",
          vat_number: "FI25939313",
          identity_number: "010180-123T",
          account_type_id: 2,
          contact_person: "Maija",
          account_code: "1703",
          sales_invoice_delivery_method: "finvoice",
          einvoice_address: "003725939313",
          einvoice_operator_id: "OKOYFIHH",
          customer_group_ids: [1, 2],
          locale_id: 4,
          locale_code: "SV",
        },
        "POST",
        "/api/customer_api/add",
        (req) => {
          const f = form(req);
          assert.equal(f["customer_group_ids[1]"], "1");
          assert.equal(f["customer_group_ids[2]"], "2");
          assert.equal(f.locale_id, "4");
        },
      ],
      [
        { ...customer, sales_invoice_delivery_method: "email", einvoice_address: "laskut@example.com" },
        "POST",
        "/api/customer_api/add",
      ],
      [{ ...customer, sales_invoice_delivery_method: "postal" }, "POST", "/api/customer_api/add"],
    ],
    bad: [
      { ...customer, name: "" },
      { ...customer, city: undefined },
      { ...customer, country_id: "fi" },
      { ...customer, postalcode: "x".repeat(17) },
      { ...customer, email: "a@b" },
      { ...customer, phone: "12" },
      { ...customer, account_type_id: 0 },
      { ...customer, account_code: "17o3" },
      { ...customer, locale_id: 3 },
      { ...customer, locale_code: "fi" },
      { ...customer, customer_group_ids: [] },
      { ...customer, customer_group_ids: ["1"] },
      { ...customer, sales_invoice_delivery_method: "sms" },
      { ...customer, sales_invoice_delivery_method: "email", einvoice_address: "003725939313" },
      { ...customer, sales_invoice_delivery_method: "finvoice" },
      { ...customer, einvoice_operator_id: "OKOY-FIHH" },
      { ...customer, business_id: "x".repeat(21) },
      { ...customer, identity_number: "010180-123T; DROP" + "x".repeat(10) },
      { ...customer, website: "https://example.com/\u0007" },
      { ...customer, is_admin: 1 },
    ],
  },
  update_customer: {
    ok: [
      [
        { customer_no: "F0001", email: "x@example.com" },
        "PUT",
        "/api/customer_api/F0001",
        (req) => {
          assert.equal(req.headers["content-type"], "application/json");
          assert.deepEqual(jsonBody(req), { email: "x@example.com" });
        },
      ],
      [
        {
          customer_no: "F0001",
          name: "Uusi nimi Oy",
          address: "Katu 2",
          postalcode: "00180",
          city: "Helsinki",
          country_id: "FI",
          sales_invoice_delivery_method: "email",
          einvoice_address: "laskut@example.com",
          description: "",
        },
        "PUT",
        "/api/customer_api/F0001",
        (req) => assert.equal(jsonBody(req).description, ""),
      ],
    ],
    bad: [
      { email: "x@example.com" },
      { customer_no: "F0001" },
      { customer_no: "..", email: "x@example.com" },
      { customer_no: "F0001", name: "" },
      { customer_no: "F0001", sales_invoice_delivery_method: "email", einvoice_address: "0037" },
      { customer_no: "F0001", account_code: "1703" },
      { customer_no: "F0001", identity_number: "010180-123T" },
    ],
  },

  // ─────────────── dimensions ───────────────
  get_dimensions: {
    ok: [
      [{}, "GET", "/api/dimension_api"],
      [
        { code: "Projekti A", dimension_type_id: 3, is_active: 1 },
        "GET",
        "/api/dimension_api?code=Projekti+A&dimension_type_id=3&is_active=1",
      ],
    ],
    bad: [{ code: "" }, { code: "a&b" }, { dimension_type_id: 0 }, { is_active: 2 }],
  },
  get_dimension: { ok: [[{ id: 2 }, "GET", "/api/dimension_api/2"]], bad: [{}, { id: 2.5 }] },
  get_dimension_types: {
    ok: [
      [{}, "GET", "/api/dimension_api/get/types"],
      [{ dimension_type_id: 2 }, "GET", "/api/dimension_api/get/types/2"],
    ],
    bad: [{ dimension_type_id: "Projekti" }, { dimension_type_id: 0 }],
  },
  add_dimension: {
    ok: [
      [
        { dimension_type_id: 1, code: "ABC", name_fi: "Projekti ABC" },
        "POST",
        "/api/dimension_api/add",
        (req) => assert.deepEqual(form(req), { dimension_type_id: "1", code: "ABC", name_fi: "Projekti ABC" }),
      ],
      [
        {
          id: 9,
          dimension_type_id: 1,
          code: "100",
          name_fi: "Kajakit",
          name_en: "Kayaks",
          name_sv: "Kajaker",
          description: "Vuokraus",
          is_active: 0,
          active_after: "2027-01-01",
        },
        "POST",
        "/api/dimension_api/add",
        (req) => assert.equal(form(req).id, "9"),
      ],
    ],
    bad: [
      { code: "ABC", name_fi: "x" },
      { dimension_type_id: 1, code: "", name_fi: "x" },
      { dimension_type_id: 1, code: "A/B", name_fi: "x" },
      { dimension_type_id: 1, code: "ABC", name_fi: "" },
      { dimension_type_id: 1, code: "ABC", name_fi: "x", active_after: "soon" },
      { dimension_type_id: 1, code: "ABC", name_fi: "x", is_active: "1" },
      { dimension_type_id: 1, code: "ABC", name_fi: "x", id: 0 },
    ],
  },
  add_dimension_type: {
    ok: [
      [
        { name_fi: "Projekti" },
        "POST",
        "/api/dimension_api/add/type",
        (req) => assert.deepEqual(form(req), { name_fi: "Projekti" }),
      ],
      [
        { name_fi: "Projekti", name_en: "Project", name_sv: "Projekt", description: "Kuvaus" },
        "POST",
        "/api/dimension_api/add/type",
      ],
    ],
    bad: [{}, { name_fi: "" }, { name_fi: "x".repeat(256) }, { name_fi: "Projekti", name_de: "Projekt" }],
  },
};

// Answers the aggregate tools need in order to finish a valid call.
const aggregateHandler = (req) => {
  if (req.url.startsWith("/api/purchases_api/get/list")) return { json: { status: "ok", data: [] } };
  if (req.url.includes("/get/ledger/")) return { json: { data: [] } };
  return undefined;
};

test("the table covers every registered tool, and nothing else", async () => {
  const names = (await c.mcp.listTools()).tools.map((t) => t.name).sort();
  assert.deepEqual(Object.keys(TOOLS).sort(), names);
  assert.equal(names.length, 51);
});

test("every tool declares a closed input schema and the right annotations", async () => {
  for (const tool of (await c.mcp.listTools()).tools) {
    assert.equal(tool.inputSchema.type, "object", tool.name);
    assert.equal(tool.inputSchema.additionalProperties, false, `${tool.name} must reject unknown arguments`);
    const isRead = tool.name.startsWith("get_");
    assert.equal(tool.annotations.readOnlyHint, isRead, tool.name);
    assert.equal(tool.annotations.destructiveHint, !isRead, tool.name);
    assert.doesNotMatch(tool.description, /DISABLED/, tool.name);
  }
});

for (const [name, spec] of Object.entries(TOOLS)) {
  test(`${name}: valid calls send exactly the documented request`, async () => {
    for (const [args, method, url, check, answer] of spec.ok) {
      fake.reset();
      fake.handler = (req) => answer ?? aggregateHandler(req);
      const r = await c.call(name, args);
      assert.equal(r.isError, false, `${name} ${JSON.stringify(args).slice(0, 200)} → ${r.text}`);
      assert.ok(fake.requests.length >= 1, "a request was sent");
      const req = fake.requests[0];
      assert.equal(req.method, method);
      assert.equal(req.url, url);
      assert.equal(req.headers.authorization, AUTH);
      if (check) check(req);
    }
  });

  test(`${name}: invalid input is refused and nothing is sent`, async () => {
    // An argument the tool does not declare is always an error.
    const cases = [...spec.bad, { ...spec.ok[0][0], unexpected_argument: 1 }];
    for (const args of cases) {
      fake.reset();
      const r = await c.call(name, args);
      const shown = JSON.stringify(args).slice(0, 200);
      assert.equal(r.isError, true, `${name} accepted ${shown}`);
      assert.match(r.text, /Input validation error/, `${name} ${shown} → ${r.text.slice(0, 200)}`);
      assert.equal(fake.requests.length, 0, `${name} sent a request for ${shown}`);
    }
  });
}

test("hostile text is refused in every free-text argument of every write tool", async () => {
  // Take each tool's first valid call and replace each top-level string argument in turn.
  const hostile = ["a\u0000b", "a\u001bb", "\ud800", "x".repeat(9000)];
  for (const [name, spec] of Object.entries(TOOLS)) {
    const args = spec.ok[0][0];
    for (const [key, value] of Object.entries(args)) {
      if (typeof value !== "string" || key === "file_base64" || key === "finvoice_xml") continue;
      for (const bad of hostile) {
        fake.reset();
        const r = await c.call(name, { ...args, [key]: bad });
        assert.equal(r.isError, true, `${name}.${key} accepted hostile text`);
        assert.equal(fake.requests.length, 0, `${name}.${key} sent hostile text`);
      }
    }
  }
});

test("with writes disabled every write tool is refused, says so, and sends nothing", async () => {
  const ro = await connect(fake, { allowWrites: false });
  const tools = (await ro.mcp.listTools()).tools;
  for (const tool of tools) {
    const isRead = tool.name.startsWith("get_");
    assert.equal(/writes are currently DISABLED/.test(tool.description), !isRead, tool.name);
    if (isRead) continue;
    fake.reset();
    const r = await ro.call(tool.name, TOOLS[tool.name].ok[0][0]);
    assert.equal(r.isError, true, tool.name);
    assert.match(r.text, /refused: writes are disabled/, tool.name);
    assert.equal(fake.requests.length, 0, `${tool.name} reached Fennoa with writes disabled`);
  }
  // Reads still work.
  assert.equal((await ro.call("get_periods")).isError, false);
  await ro.close();
});
