// End-to-end check against a fake Fennoa: starts a local HTTP server that
// mimics Fennoa's responses, launches the MCP server over stdio pointed at it,
// and exercises error handling, encoding, validation and the write gate. Run: npm test
import http from "node:http";
import { spawnSync } from "node:child_process";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const GOOD_KEY = "k-good";
const API_USER = "apiuser";
const received = {};
const PDF = Buffer.from("%PDF-1.4 fake invoice");
const FINVOICE = Buffer.from('<?xml version="1.0"?><Finvoice/>');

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
  if (url === "/api/sales_api/get/pdf/1") {
    // Raw file bytes with a mislabelled content type, as Fennoa sends them.
    res.writeHead(200, {
      "Content-Type": "text/html",
      "Content-Disposition": 'attachment; filename="invoice-1001.pdf"',
    });
    return res.end(PDF);
  }
  if (url === "/api/sales_api/get/pdf/2") {
    res.writeHead(200, { "Content-Type": "text/html" });
    return res.end("<!DOCTYPE html><html><head><title>Kirjaudu</title></head><body></body></html>");
  }
  if (url === "/api/purchases_api/get/finvoice/1") {
    // JSON wrapper around base64 content, also served as text/html.
    res.writeHead(200, { "Content-Type": "text/html" });
    return res.end(
      JSON.stringify({ status: "ok", data: { finvoice: FINVOICE.toString("base64"), encoding: "base64" } }),
    );
  }
  if (url === "/api/purchases_api/get/attachment/1/1") {
    res.writeHead(302, { Location: "/users/login" });
    return res.end();
  }
  if (url === "/api/sales_api/do/approve/1") {
    received.approveMethod = req.method;
    res.writeHead(204);
    return res.end();
  }
  if (url === "/api/dimension_api/add/type") {
    res.writeHead(200, { "Content-Type": "application/json" });
    return res.end(JSON.stringify({ status: "error", errors: ["name_fi already exists"] }));
  }
  res.writeHead(404);
  res.end();
});
await new Promise((r) => fake.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${fake.address().port}`;

/** allowWrites: true sets the flag, false leaves it out of the environment entirely. */
async function connect(apiKey, allowWrites = true) {
  const transport = new StdioClientTransport({
    command: "node",
    args: ["dist/index.js"],
    env: {
      PATH: process.env.PATH,
      FENNOA_API_KEY: apiKey,
      FENNOA_API_USER: API_USER,
      FENNOA_BASE_URL: base,
      ...(allowWrites ? { FENNOA_ALLOW_WRITES: "1" } : {}),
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

// 9. Document downloads: the body decides what came back, not the Content-Type header
{
  const call = async (name, args) => {
    const r = await c.callTool({ name, arguments: args });
    return { isError: r.isError === true, text: r.content[0].text };
  };
  const pdf = await call("get_sales_invoice_pdf", { id: 1 });
  const pdfDoc = pdf.isError ? {} : JSON.parse(pdf.text);
  check(
    "raw PDF returned as base64 with sniffed type and filename",
    pdfDoc.contentType === "application/pdf" &&
      pdfDoc.filename === "invoice-1001.pdf" &&
      pdfDoc.base64 === PDF.toString("base64"),
    pdf.text.slice(0, 80),
  );
  const xml = await call("get_purchase_finvoice", { id: 1 });
  const xmlDoc = xml.isError ? {} : JSON.parse(xml.text);
  check(
    "JSON-wrapped Finvoice unwrapped",
    xmlDoc.contentType === "application/xml" &&
      xmlDoc.base64 === FINVOICE.toString("base64") &&
      xmlDoc.bytes === FINVOICE.length,
    xml.text.slice(0, 80),
  );
  const html = await call("get_sales_invoice_pdf", { id: 2 });
  check(
    "HTML page instead of a file is an error",
    html.isError && /returned an HTML page \("Kirjaudu"\)/.test(html.text),
  );
  const redirect = await call("get_purchase_attachment", { invoice_id: 1, attachment_id: 1 });
  check("redirect to login is an error", redirect.isError && /redirected to \/users\/login/.test(redirect.text));
}

// 10. Bad input is rejected locally and never reaches Fennoa
{
  received.customerUrl = undefined;
  const dots = await c.callTool({ name: "update_customer", arguments: { customer_no: "..", email: "x@example.com" } });
  check(
    "'..' as an id rejected before any request",
    dots.isError === true && /cannot be used as an id/.test(dots.content[0].text) && received.customerUrl === undefined,
  );
  received.uploadBytes = undefined;
  const junk = await c.callTool({
    name: "upload_statement_attachment",
    arguments: { statement_id: 1, file_base64: "/tmp/receipt.pdf", filename: "r.pdf", mime_type: "application/pdf" },
  });
  check("non-base64 file content rejected", junk.isError === true && received.uploadBytes === undefined);
  received.addForm = undefined;
  const decimals = await c.callTool({
    name: "add_statement",
    arguments: {
      rows: [
        { account: 1910, credit: 100 },
        { account: 4000, debit: 100.004 },
      ],
    },
  });
  check(
    "amount with 3 decimals rejected",
    decimals.isError === true && /at most 2 decimals/.test(decimals.content[0].text) && received.addForm === undefined,
  );
}

// 11. Response handling on writes: an empty 2xx is a success, a 200 carrying an error status is not
{
  const empty = await c.callTool({ name: "approve_sales_invoice", arguments: { id: 1 } });
  check(
    "empty 204 on a write is a success",
    !empty.isError && received.approveMethod === "POST" && JSON.parse(empty.content[0].text).http_status === 204,
  );
  const soft = await c.callTool({ name: "add_dimension_type", arguments: { name_fi: "Projekti" } });
  check(
    "HTTP 200 with status 'error' reported as failure",
    soft.isError === true && /already exists/.test(soft.content[0].text),
  );
}

// 12. Writes are disabled by default and say so clearly, without reaching Fennoa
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

// 13. Tool list: count, modules and annotations match what the README promises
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
  const reads = tools.filter((t) => t.name.startsWith("get_"));
  const writes = tools.filter((t) => !t.name.startsWith("get_"));
  check(
    "51 tools, all modules present, get_* read-only, the rest destructive",
    tools.length === 51 &&
      expected.every((n) => names.has(n)) &&
      reads.every((t) => t.annotations?.readOnlyHint === true) &&
      writes.every((t) => t.annotations?.destructiveHint === true && t.annotations?.readOnlyHint === false),
    `${tools.length} tools (${reads.length} read, ${writes.length} write); missing: ${expected.filter((n) => !names.has(n)).join(",") || "none"}`,
  );
}

await c.close();
fake.close();

// 14. Missing credentials: one-line message and exit code 1, no stack trace
{
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (k.startsWith("FENNOA_")) delete env[k];
  const r = spawnSync("node", ["dist/index.js"], { env, encoding: "utf8" });
  check(
    "missing credentials exit cleanly",
    r.status === 1 &&
      /^fennoa-mcp: FENNOA_API_USER and FENNOA_API_KEY/.test(r.stderr) &&
      r.stderr.trim().split("\n").length === 1,
    r.stderr.trim().slice(0, 80),
  );
}

console.log(fails ? `\n${fails} FAILED` : "\nALL PASSED");
process.exit(fails ? 1 : 0);
