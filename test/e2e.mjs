// End-to-end check against a fake Fennoa: starts a local HTTP server that
// mimics Fennoa's responses, launches the MCP server over stdio pointed at it,
// and exercises error handling, encoding, validation and the write gate. Run: npm test
import http from "node:http";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const GOOD_KEY = "k-good";
const API_USER = "apiuser";
const received = {};

const fake = http.createServer(async (req, res) => {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const body = Buffer.concat(chunks);
  const auth = req.headers.authorization ?? "";
  const expected = "Basic " + Buffer.from(`${API_USER}:${GOOD_KEY}`).toString("base64");
  if (auth !== expected) {
    res.writeHead(401, { "Content-Type": "text/html" });
    return res.end("<html><body>Unauthorized</body></html>");
  }
  const url = req.url;
  if (url.endsWith("/accounting_api/get/periods")) {
    res.writeHead(200, { "Content-Type": "application/json" });
    return res.end(JSON.stringify([{ id: 1, start: "2026-01-01", end: "2026-12-31" }]));
  }
  if (url.includes("/accounting_api/get/accounts/")) {
    received.accountsPath = url;
    res.writeHead(200, { "Content-Type": "application/json" });
    return res.end("[]");
  }
  if (url.endsWith("/accounting_api/add")) {
    received.addForm = body.toString();
    res.writeHead(422, { "Content-Type": "application/json" });
    return res.end(JSON.stringify({ error: "Account 9999 does not exist" }));
  }
  if (url.includes("/accounting_api/do/upload_attachment/")) {
    received.uploadBytes = body.length;
    received.uploadBody = body.toString("latin1");
    res.writeHead(200, { "Content-Type": "application/json" });
    return res.end(JSON.stringify({ ok: true }));
  }
  if (url.startsWith("/api/purchases_api/get/list")) {
    res.writeHead(200, { "Content-Type": "application/json" });
    return res.end(
      JSON.stringify({
        status: "ok",
        data: [
          { PurchaseInvoice: { id: "1", created: "2026-01-01" } },
          { PurchaseInvoice: { id: "2", created: "2026-02-01" } },
          { PurchaseInvoice: { id: "3", created: "2026-03-01" } },
        ],
      }),
    );
  }
  if (/^\/api\/purchases_api\/(\d+)$/.test(url)) {
    const id = url.split("/").pop();
    const inv = {
      1: { total_due: "0.00", total_gross: "50.00", supplier_name: "Paid Oy", due_date: "2026-01-15" },
      2: { total_due: "120.50", total_gross: "120.50", supplier_name: "Open Oy", due_date: "2026-02-15" },
      3: { total_due: "9.99", total_gross: "9.99", supplier_name: "Rejected Oy", due_date: "2026-03-15" },
    }[id];
    res.writeHead(200, { "Content-Type": "application/json" });
    return res.end(
      JSON.stringify({
        status: "ok",
        data: {
          PurchaseInvoice: { id, invoice_date: "2026-01-01", ...inv },
          Attachments: [],
          ApprovalStatus: { name: id === "3" ? "Rejected" : "Approved" },
        },
      }),
    );
  }
  if (url.startsWith("/api/customer_api/")) {
    received.customerUrl = url;
    received.customerMethod = req.method;
    res.writeHead(200, { "Content-Type": "application/json" });
    return res.end(JSON.stringify({ status: "ok", data: [] }));
  }
  res.writeHead(404);
  res.end();
});
await new Promise((r) => fake.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${fake.address().port}`;

async function connect(apiKey, allowWrites = true) {
  const transport = new StdioClientTransport({
    command: "node",
    args: ["dist/index.js"],
    env: {
      ...process.env,
      FENNOA_API_KEY: apiKey,
      FENNOA_API_USER: API_USER,
      FENNOA_BASE_URL: base,
      FENNOA_ALLOW_WRITES: allowWrites ? "1" : "0",
    },
  });
  const client = new Client({ name: "e2e", version: "0" });
  await client.connect(transport);
  return client;
}

let fails = 0;
const check = (name, ok, extra = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? "  — " + extra : ""}`);
  if (!ok) fails++;
};

// 1. Bad key → clear 401 error, not a JSON parse error
{
  const c = await connect("k-bad");
  const r = await c.callTool({ name: "get_periods", arguments: {} });
  const txt = r.content[0].text;
  check("401 surfaces as a clear error", r.isError === true && /HTTP 401/.test(txt), txt.split("\n")[0]);
  await c.close();
}

const c = await connect(GOOD_KEY);

// 2. Happy path still works
{
  const r = await c.callTool({ name: "get_periods", arguments: {} });
  check("get_periods returns data", !r.isError && r.content[0].text.includes('"id": 1'));
}

// 3. Path encoding keeps commas, encodes junk
{
  await c.callTool({ name: "get_accounts", arguments: { accounts: "1900,1910 x/y" } });
  check(
    "path segment encoded, comma preserved",
    received.accountsPath === "/api/accounting_api/get/accounts/1900,1910%20x%2Fy",
    received.accountsPath,
  );
}

// 4. Unbalanced statement rejected locally, never reaches Fennoa
{
  received.addForm = undefined;
  const r = await c.callTool({
    name: "add_statement",
    arguments: {
      rows: [
        { account: 1910, credit: 100 },
        { account: 4000, debit: 99.99 },
      ],
    },
  });
  check(
    "unbalanced statement rejected locally",
    r.isError && /does not balance/.test(r.content[0].text) && received.addForm === undefined,
    r.content[0].text,
  );
}

// 5. Row with both debit and credit rejected
{
  const r = await c.callTool({
    name: "add_statement",
    arguments: {
      rows: [
        { account: 1910, credit: 100, debit: 100 },
        { account: 4000, debit: 100 },
      ],
    },
  });
  check("row with debit AND credit rejected", r.isError && /exactly one of debit or credit/.test(r.content[0].text));
}

// 6. Balanced statement reaches Fennoa; server-side 422 is reported as an error with the body
{
  const r = await c.callTool({
    name: "add_statement",
    arguments: {
      rows: [
        { account: 1910, credit: 100 },
        { account: 9999, debit: 100 },
      ],
    },
  });
  check(
    "balanced statement sent as 1-based form rows",
    received.addForm?.includes("row%5B1%5D%5Baccount%5D=1910") &&
      received.addForm?.includes("row%5B2%5D%5Baccount%5D=9999"),
    received.addForm,
  );
  check(
    "422 JSON error reported as failure",
    r.isError && /HTTP 422/.test(r.content[0].text) && /does not exist/.test(r.content[0].text),
  );
}

// 7. Small-file upload sends exactly the file bytes
{
  const file = Buffer.from("%PDF-1.4 tiny receipt");
  await c.callTool({
    name: "upload_statement_attachment",
    arguments: {
      statement_id: 1,
      file_base64: file.toString("base64"),
      filename: "r.pdf",
      mime_type: "application/pdf",
    },
  });
  const partIsFile = received.uploadBody.includes("%PDF-1.4 tiny receipt");
  check(
    "upload body contains file, not 8 KiB pool",
    partIsFile && received.uploadBytes < 1000,
    `${received.uploadBytes} bytes total multipart`,
  );
}

// 8. Open purchase invoices: sums unpaid, separates rejected, skips paid
{
  const r = await c.callTool({ name: "get_open_purchase_invoices", arguments: { scan: 10 } });
  const d = JSON.parse(r.content[0].text);
  check(
    "open purchase invoices computed",
    !r.isError && d.open_count === 1 && d.open_total === 120.5 && d.rejected_unpaid.length === 1 && d.scanned === 3,
    JSON.stringify({ open: d.open_total, rejected: d.rejected_unpaid.length }),
  );
}

// 9. Writes are disabled by default and say so clearly, without reaching Fennoa
{
  received.customerUrl = undefined;
  const ro = await connect(GOOD_KEY, false);
  const r = await ro.callTool({ name: "update_customer", arguments: { customer_no: "F0001", email: "x@example.com" } });
  check(
    "write tool refused when FENNOA_ALLOW_WRITES unset",
    r.isError && /writes are disabled/.test(r.content[0].text) && received.customerUrl === undefined,
    r.content[0].text.split("\n")[0].slice(0, 90),
  );
  await ro.close();
}

// 10. Read tools list all five modules
{
  const tools = (await c.listTools()).tools;
  const names = new Set(tools.map((t) => t.name));
  const expected = [
    "get_ledger_all",
    "get_open_purchase_invoices",
    "get_sales_invoice",
    "get_customers",
    "get_dimensions",
    "add_statement",
  ];
  const readOnly = tools.filter((t) => t.name.startsWith("get_")).every((t) => t.annotations?.readOnlyHint === true);
  check(
    `${tools.length} tools registered, all modules present, get_* annotated read-only`,
    expected.every((n) => names.has(n)) && readOnly,
    `missing: ${expected.filter((n) => !names.has(n)).join(",") || "none"}`,
  );
}

await c.close();
fake.close();
console.log(fails ? `\n${fails} FAILED` : "\nALL PASSED");
process.exit(fails ? 1 : 0);
