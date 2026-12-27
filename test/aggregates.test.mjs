// Tools that combine several Fennoa requests or reshape the answer.
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { startFake, connect, PDF } from "./helpers.mjs";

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

test("get_ledger_all pages through the whole range and summarises per account", async () => {
  const pages = {
    1: [
      { account: "1910", debit: "100.10", credit: "0.00" },
      { account: 3000, debit: 0, credit: 80.05 },
    ],
    2: [{ account: "1910", debit: "0.20", credit: "20.25" }],
  };
  fake.handler = (req) => {
    const page = Number(new URL(req.url, "http://x").searchParams.get("page"));
    return { json: { pagination: { pagesCount: "2" }, data: pages[page] } };
  };
  const r = await c.call("get_ledger_all", {
    start_date: "2026-01-01",
    end_date: "2026-12-31",
    series: "1",
    dimensions: "dim1:100",
  });
  assert.equal(r.isError, false, r.text);
  assert.deepEqual(
    fake.requests.map((q) => q.url),
    [1, 2].map((p) => `/api/accounting_api/get/ledger/2026-01-01/2026-12-31/series:1/dim1:100?page=${p}&limit=500`),
  );
  assert.equal(r.data.total_rows, 3);
  assert.equal(r.data.pages_fetched, 2);
  assert.deepEqual(r.data.summary_by_account, {
    1910: { debit: 100.3, credit: 20.25, net: 80.05, rows: 2 },
    3000: { debit: 0, credit: 80.05, net: -80.05, rows: 1 },
  });
  assert.equal(r.data.rows.length, 3);

  const summaryOnly = await c.call("get_ledger_all", {
    start_date: "2026-01-01",
    end_date: "2026-12-31",
    include_rows: false,
  });
  assert.equal("rows" in summaryOnly.data, false);
});

test("get_ledger_all copes with a missing page count and missing rows", async () => {
  fake.handler = () => ({ json: {} });
  const r = await c.call("get_ledger_all", { start_date: "2026-01-01", end_date: "2026-01-31" });
  assert.deepEqual(r.data, { total_rows: 0, pages_fetched: 1, summary_by_account: {}, rows: [] });
  assert.equal(fake.requests.length, 1);
});

test("get_ledger_all refuses to follow an endless page count", async () => {
  fake.handler = () => ({ json: { pagination: { pagesCount: 1_000_000 }, data: [] } });
  const r = await c.call("get_ledger_all", { start_date: "2026-01-01", end_date: "2026-12-31" });
  assert.equal(r.isError, true);
  assert.match(r.text, /has 1000000 pages[\s\S]*Narrow the date range/);
  assert.equal(fake.requests.length, 1, "stopped after the first page");
});

test("get_ledger_all rejects a ledger page that is not shaped like one", async () => {
  fake.handler = () => ({ json: { data: [{ account: "1910", debit: "abc", credit: 0 }] } });
  const r = await c.call("get_ledger_all", { start_date: "2026-01-01", end_date: "2026-12-31" });
  assert.equal(r.isError, true);
});

test("get_purchase_invoices sorts newest first, trims, and accepts both list shapes", async () => {
  fake.handler = () => ({
    json: {
      status: "ok",
      data: [{ PurchaseInvoice: { id: "1", created: "2026-01-01" } }, { id: 3 }, { PurchaseInvoice: { id: "2" } }],
    },
  });
  const all = await c.call("get_purchase_invoices");
  assert.deepEqual(
    all.data.invoices.map((i) => Number(i.id)),
    [3, 2, 1],
  );
  assert.equal(all.data.count, 3);
  const newest = await c.call("get_purchase_invoices", { newest: 2 });
  assert.deepEqual(
    newest.data.invoices.map((i) => Number(i.id)),
    [3, 2],
  );

  // A bare array, without the { status, data } wrapper.
  fake.handler = () => ({ json: [{ id: 7 }] });
  assert.equal((await c.call("get_purchase_invoices")).data.count, 1);
  fake.handler = () => ({ json: null });
  assert.equal((await c.call("get_purchase_invoices")).isError, true);
  fake.handler = () => ({ json: "nonsense" });
  assert.equal((await c.call("get_purchase_invoices")).isError, true);
});

test("get_open_purchase_invoices sums the unpaid, separates the rejected and skips the paid", async () => {
  const invoices = {
    1: { total_due: "0.00", total_gross: "50.00", supplier_name: "Paid Oy", due_date: "2026-01-15" },
    2: {
      total_due: "120.50",
      total_gross: "120.50",
      supplier_name: "Overdue Oy",
      due_date: "2020-02-15",
      invoice_number: 77,
    },
    3: { total_due: "9.99", total_gross: "9.99", supplier_name: "Rejected Oy", due_date: "2026-03-15" },
    4: { total_due: 30, total_gross: 30, supplier_name: "Future Oy", due_date: "2099-01-01" },
    5: { total_due: 5, total_gross: 5 },
    6: { total_due: 1, total_gross: 1, due_date: null },
  };
  const status = {
    1: { name: "Approved" },
    2: { name: "Approved" },
    3: { name: "Hylätty" },
    4: { status: "waiting" },
    5: null,
    6: {},
  };
  fake.handler = (req) => {
    if (req.url === "/api/purchases_api/get/list") {
      return { json: { status: "ok", data: Object.keys(invoices).map((id) => ({ PurchaseInvoice: { id } })) } };
    }
    const id = req.url.split("/").pop();
    return {
      json: {
        status: "ok",
        data: {
          PurchaseInvoice: { id, invoice_date: "2026-01-01", ...invoices[id] },
          Attachments: [],
          ApprovalStatus: status[id],
        },
      },
    };
  };
  const r = await c.call("get_open_purchase_invoices", { scan: 10 });
  assert.equal(r.isError, false, r.text);
  assert.equal(r.data.scanned, 6);
  assert.equal(r.data.open_count, 4);
  assert.equal(r.data.open_total, 156.5);
  assert.equal(r.data.overdue_total, 120.5);
  assert.deepEqual(
    r.data.open.map((o) => [Number(o.id), o.approval]),
    [
      [6, ""],
      [5, ""],
      [4, "waiting"],
      [2, "Approved"],
    ],
  );
  assert.deepEqual(
    r.data.rejected_unpaid.map((o) => o.supplier),
    ["Rejected Oy"],
  );

  // scan limits how many of the newest are inspected; the default is 40.
  fake.requests.length = 0;
  const two = await c.call("get_open_purchase_invoices", { scan: 2 });
  assert.equal(two.data.scanned, 2);
  assert.deepEqual(
    fake.requests.map((q) => q.url),
    ["/api/purchases_api/get/list", "/api/purchases_api/6", "/api/purchases_api/5"],
  );
  assert.equal((await c.call("get_open_purchase_invoices")).data.scanned, 6);
});

test("document tools return base64 with type and filename", async () => {
  fake.handler = () => ({ body: PDF, headers: { "Content-Disposition": 'attachment; filename="invoice-1001.pdf"' } });
  const r = await c.call("get_sales_invoice_pdf", { id: 1 });
  assert.deepEqual(r.data, {
    contentType: "application/pdf",
    filename: "invoice-1001.pdf",
    bytes: PDF.length,
    base64: PDF.toString("base64"),
  });
});

test("a Fennoa error reaches the caller as a tool error, not as a result", async () => {
  fake.handler = () => ({ status: 422, json: { error: "Account 9999 does not exist" } });
  const r = await c.call("add_statement", {
    rows: [
      { account: 1910, credit: 100 },
      { account: 9999, debit: 100 },
    ],
  });
  assert.equal(r.isError, true);
  assert.match(r.text, /HTTP 422[\s\S]*does not exist/);
});

test("an account named like an object property stays a key in the summary", async () => {
  fake.handler = () => ({
    json: {
      data: [
        { account: "__proto__", debit: 5, credit: 0 },
        { account: "constructor", debit: 1, credit: 1 },
      ],
    },
  });
  const r = await c.call("get_ledger_all", { start_date: "2026-01-01", end_date: "2026-12-31", include_rows: false });
  assert.equal(r.isError, false, r.text);
  assert.equal(r.text.includes('"__proto__": {'), true);
  assert.deepEqual(r.data.summary_by_account.constructor, { debit: 1, credit: 1, net: 0, rows: 1 });
  assert.equal({}.debit, undefined, "Object.prototype is untouched");
  assert.equal({}.rows, undefined);
});
