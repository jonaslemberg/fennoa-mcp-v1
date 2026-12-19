/**
 * Fennoa API v1 HTTP client — all five modules:
 *   accounting_api, purchases_api, sales_api, customer_api, dimension_api
 * Docs: https://tietopankki.fennoa.com/api-v1-documentation
 *
 * Base URL pattern:  https://app.fennoa.com/api/<module>/...
 * Auth:              HTTP Basic — username = API user ("API-käyttäjä"), password = API key ("API-avain")
 */

export interface FennoaConfig {
  /** Fennoa "API-käyttäjä" — the API user created under Käyttäjät → Luo uusi API-käyttäjä. */
  apiUser: string;
  /** Fennoa "API-avain" — shown once when the API user is created. */
  apiKey: string;
  baseUrl?: string;
  /** Writes (POST/PUT/PATCH) are refused unless this is true. */
  allowWrites?: boolean;
}

/** Requests that take longer than this are abandoned. */
const TIMEOUT_MS = 60_000;

/** Appended to errors on write requests whose outcome is unknown, to discourage blind retries. */
const OUTCOME_UNKNOWN = " The request may still have been applied: check in Fennoa before retrying.";

/** Encode a path segment, keeping the `,` and `:` Fennoa uses as list/filter separators. */
const seg = (s: string | number) => {
  const raw = String(s);
  // URL normalisation collapses "." and "..", which would silently address a different endpoint.
  if (raw === "" || raw === "." || raw === "..") {
    throw new Error(`${JSON.stringify(raw)} cannot be used as an id or value in a Fennoa URL`);
  }
  return encodeURIComponent(raw).replace(/%2C/gi, ",").replace(/%3A/gi, ":");
};

/** Build a query string from defined params only. */
const qs = (params: Record<string, string | number | undefined>) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== "") p.append(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : "";
};

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown) => (typeof v === "string" ? v : undefined);
const decodeOrKeep = (v: string) => {
  try {
    return decodeURIComponent(v);
  } catch {
    return v;
  }
};

/** Flatten nested objects/arrays into Fennoa's bracket form fields. Arrays are 1-based as in the docs: row[1][account]=1910 */
export function toForm(obj: Record<string, unknown>): URLSearchParams {
  const form = new URLSearchParams();
  const walk = (v: unknown, key: string) => {
    if (v === undefined || v === null) return;
    if (Array.isArray(v)) v.forEach((item, i) => walk(item, `${key}[${i + 1}]`));
    else if (typeof v === "object")
      for (const [k, x] of Object.entries(v as Record<string, unknown>)) walk(x, `${key}[${k}]`);
    else form.append(key, String(v));
  };
  for (const [k, v] of Object.entries(obj)) walk(v, k);
  return form;
}

export class WritesDisabledError extends Error {
  constructor(what: string) {
    super(
      `${what} refused: writes are disabled. Set FENNOA_ALLOW_WRITES=1, or turn on the write switch in the extension settings, to enable write tools (the API user also needs write rights in Fennoa).`,
    );
  }
}

export interface BinaryResult {
  contentType: string;
  filename?: string;
  bytes: number;
  base64: string;
}

export class FennoaClient {
  private baseUrl: string;
  private authHeader: string;
  readonly allowWrites: boolean;

  constructor(config: FennoaConfig) {
    this.baseUrl = (config.baseUrl ?? "https://app.fennoa.com").replace(/\/$/, "");
    // Fennoa v1 authenticates with HTTP Basic: API user as username, API key as password.
    this.authHeader = "Basic " + Buffer.from(`${config.apiUser}:${config.apiKey}`).toString("base64");
    this.allowWrites = config.allowWrites ?? false;
  }

  /** All v1 endpoints live under /api, e.g. https://app.fennoa.com/api/accounting_api/get/periods */
  private url(path: string): string {
    return `${this.baseUrl}/api${path}`;
  }

  /** Send one request and read the whole body, turning network failures and timeouts into clear errors. */
  private async send(method: string, path: string, init: RequestInit): Promise<{ res: Response; body: Buffer }> {
    try {
      const res = await fetch(this.url(path), { ...init, method, signal: AbortSignal.timeout(TIMEOUT_MS) });
      return { res, body: Buffer.from(await res.arrayBuffer()) };
    } catch (err) {
      const why =
        err instanceof Error && err.name === "TimeoutError"
          ? `timed out after ${TIMEOUT_MS / 1000} s`
          : `could not reach Fennoa (${err instanceof Error ? err.message : String(err)})`;
      throw new Error(`Fennoa API ${method} ${path} ${why}.${method === "GET" ? "" : OUTCOME_UNKNOWN}`);
    }
  }

  /**
   * Fetch and parse JSON, failing loudly on non-2xx responses. Fennoa returns
   * HTML for auth failures and JSON error bodies for validation failures, so
   * the status code is checked before the body is parsed.
   */
  private async request(
    method: string,
    path: string,
    body?: FormData | string,
    contentType?: string,
  ): Promise<unknown> {
    const headers: Record<string, string> = { Authorization: this.authHeader, Accept: "application/json" };
    if (contentType) headers["Content-Type"] = contentType;
    const { res, body: raw } = await this.send(method, path, { headers, body });
    const text = raw.toString("utf8");
    if (!res.ok) {
      throw new Error(
        `Fennoa API ${method} ${path} failed: HTTP ${res.status} ${res.statusText}\n${text.slice(0, 500)}`,
      );
    }
    // A 2xx with no body is a success with nothing to report, not a parse failure.
    if (text.trim() === "") return { status: "ok", http_status: res.status };
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new Error(
        `Fennoa API ${method} ${path} returned non-JSON body (HTTP ${res.status}):\n${text.slice(0, 500)}${method === "GET" ? "" : OUTCOME_UNKNOWN}`,
      );
    }
    if (isRecord(parsed) && typeof parsed.status === "string" && /^(error|fail)/i.test(parsed.status)) {
      throw new Error(`Fennoa API ${method} ${path} failed: ${JSON.stringify(parsed.errors ?? parsed).slice(0, 500)}`);
    }
    return parsed;
  }

  /** Fetch a binary/text document (PDF, Finvoice XML, attachment) as base64. */
  private async requestBinary(path: string): Promise<BinaryResult> {
    // redirect: "manual" — a redirect here means Fennoa bounced us to its login page,
    // which would otherwise come back as a 200 HTML document pretending to be the file.
    const { res, body: buf } = await this.send("GET", path, {
      headers: { Authorization: this.authHeader },
      redirect: "manual",
    });
    if (res.status >= 300 && res.status < 400) {
      throw new Error(
        `Fennoa API GET ${path} redirected to ${res.headers.get("location") ?? "another page"} instead of returning the file. This endpoint is probably not available to this API user (insufficient rights) or the document does not exist.`,
      );
    }
    if (!res.ok) {
      throw new Error(
        `Fennoa API GET ${path} failed: HTTP ${res.status} ${res.statusText}\n${buf.toString("utf8", 0, 500)}`,
      );
    }
    // Fennoa's Content-Type header is unreliable on document endpoints (JSON arrives as text/html),
    // so decide from the body: JSON wrapper, HTML page, or raw file bytes.
    const head = buf.toString("utf8", 0, Math.min(buf.length, 512)).trimStart();
    if (head.startsWith("{")) {
      // Either Fennoa's JSON wrapper around base64 content, or a raw file that happens to
      // start with "{" (RTF, a JSON attachment). Only the wrapper is unwrapped.
      let parsed: unknown;
      try {
        parsed = JSON.parse(buf.toString("utf8"));
      } catch {
        parsed = undefined;
      }
      if (isRecord(parsed)) {
        const j = parsed;
        if (j.status && j.status !== "ok")
          throw new Error(`Fennoa API GET ${path} failed: ${JSON.stringify(j.errors ?? j)}`);
        const d = isRecord(j.data) ? j.data : j;
        const field = ["finvoice", "file", "content", "data"].find((k) => typeof d[k] === "string");
        const content = field ? d[field] : undefined;
        if (typeof content === "string" && (d.encoding ?? "base64") === "base64") {
          return {
            contentType: str(d.mimetype) ?? (field === "finvoice" ? "application/xml" : "application/octet-stream"),
            filename: str(d.filename) ?? str(d.file_name),
            bytes: Buffer.from(content, "base64").length,
            base64: content,
          };
        }
        if ("status" in j) {
          throw new Error(
            `Fennoa API GET ${path} returned JSON without file content: ${JSON.stringify(j).slice(0, 300)}`,
          );
        }
      }
    }
    if (/^<(!doctype|html)/i.test(head)) {
      const title = /<title>(.*?)<\/title>/is.exec(buf.toString("utf8"))?.[1]?.trim();
      throw new Error(
        `Fennoa API GET ${path} returned an HTML page${title ? ` ("${title}")` : ""} instead of a file. The document is probably unavailable or this API user lacks rights to it.`,
      );
    }
    const m = /filename(\*)?=(?:UTF-8'')?"?([^";]+)"?/i.exec(res.headers.get("content-disposition") ?? "");
    const sniffed = head.startsWith("%PDF")
      ? "application/pdf"
      : head.startsWith("<?xml")
        ? "application/xml"
        : undefined;
    return {
      contentType: sniffed ?? res.headers.get("content-type") ?? "application/octet-stream",
      // The filename* form is percent-encoded (RFC 5987).
      filename: m ? (m[1] ? decodeOrKeep(m[2]) : m[2]) : undefined,
      bytes: buf.length,
      base64: buf.toString("base64"),
    };
  }

  private get(path: string) {
    return this.request("GET", path);
  }

  private write(method: string, path: string, body?: FormData | string, contentType?: string) {
    if (!this.allowWrites) throw new WritesDisabledError(`${method} ${path}`);
    return this.request(method, path, body, contentType);
  }

  private postForm(path: string, fields: Record<string, unknown>) {
    return this.write("POST", path, toForm(fields).toString(), "application/x-www-form-urlencoded");
  }

  private postJson(path: string, body: unknown) {
    return this.write("POST", path, JSON.stringify(body), "application/json");
  }

  private postMultipart(path: string, form: FormData) {
    return this.write("POST", path, form);
  }

  private putJson(path: string, body: unknown) {
    return this.write("PUT", path, JSON.stringify(body), "application/json");
  }

  private patchJson(path: string, body: unknown) {
    return this.write("PATCH", path, JSON.stringify(body), "application/json");
  }

  private fileForm(fileContent: Uint8Array, filename: string, mimeType: string): FormData {
    const form = new FormData();
    // Pass a copy of the view, not its backing buffer: small Node Buffers share an
    // 8 KiB pool, so `.buffer` would upload the whole pool instead of the file.
    form.append("file", new Blob([new Uint8Array(fileContent)], { type: mimeType }), filename);
    return form;
  }

  // ═══════════════════════ accounting_api ═══════════════════════

  getPeriods() {
    return this.get("/accounting_api/get/periods");
  }

  getLockingPeriods() {
    return this.get("/accounting_api/get/locking_periods");
  }

  getOpeningBalances(periodId: number, accounts?: string) {
    return this.get(`/accounting_api/get/opening_balances/${seg(periodId)}${accounts ? `/${seg(accounts)}` : ""}`);
  }

  getAccounts(accounts?: string) {
    return this.get(`/accounting_api/get/accounts${accounts ? `/${seg(accounts)}` : ""}`);
  }

  getVatCodes() {
    return this.get("/accounting_api/get/vatcodes");
  }

  getAccountBalance(account: number, date: string, dimensions?: string) {
    return this.get(
      `/accounting_api/get/account_balance/${seg(account)}/${seg(date)}${dimensions ? `/${seg(dimensions)}` : ""}`,
    );
  }

  getLedger(params: {
    startDate: string;
    endDate: string;
    accounts?: string;
    series?: string;
    dimensions?: string;
    page?: number;
    limit?: number;
  }) {
    const { startDate, endDate, accounts, series, dimensions, page = 1, limit = 100 } = params;
    let filters = "";
    if (accounts) filters += `/accounts:${seg(accounts)}`;
    if (series) filters += `/series:${seg(series)}`;
    if (dimensions) filters += `/${seg(dimensions)}`;
    return this.get(
      `/accounting_api/get/ledger/${seg(startDate)}/${seg(endDate)}${filters}?page=${Number(page)}&limit=${Number(limit)}`,
    );
  }

  addStatement(params: {
    entryDate?: string;
    seriesCode?: string;
    description?: string;
    purchaseInvoiceId?: number;
    rows: Array<{
      account: number;
      debit?: number;
      credit?: number;
      description?: string;
      vatcodeId?: number;
      dimensions?: Record<string, string>;
      accrualStart?: string;
      accrualCount?: number;
    }>;
  }) {
    const fields: Record<string, unknown> = {
      entry_date: params.entryDate,
      statement_series_code: params.seriesCode,
      description: params.description,
      purchase_invoice_id: params.purchaseInvoiceId,
      row: params.rows.map((r) => {
        const row: Record<string, unknown> = {
          account: r.account,
          debit: r.debit,
          credit: r.credit,
          description: r.description,
          vatcode: r.vatcodeId,
          accrual_start: r.accrualStart,
          accrual_count: r.accrualCount,
        };
        for (const [dimId, code] of Object.entries(r.dimensions ?? {})) row[`dim_${dimId}`] = code;
        return row;
      }),
    };
    return this.postForm("/accounting_api/add", fields);
  }

  uploadStatementAttachment(statementId: number, fileContent: Uint8Array, filename: string, mimeType: string) {
    return this.postMultipart(
      `/accounting_api/do/upload_attachment/${seg(statementId)}`,
      this.fileForm(fileContent, filename, mimeType),
    );
  }

  getBudgets(accountingPeriodId?: number) {
    return this.get(`/accounting_api/get/budgets${qs({ accountingPeriodId })}`);
  }

  createBudget(budget: { name: string; accountingPeriodId: number; accounts: BudgetAccount[] }) {
    return this.postJson("/accounting_api/add/budgets", {
      name: budget.name,
      accounting_period_id: budget.accountingPeriodId,
      accounts: budget.accounts,
    });
  }

  updateBudget(budgetId: number, budget: { name: string; accountingPeriodId: number; accounts: BudgetAccount[] }) {
    return this.patchJson(`/accounting_api/budgets/${seg(budgetId)}`, {
      name: budget.name,
      accounting_period_id: budget.accountingPeriodId,
      accounts: budget.accounts,
    });
  }

  // ═══════════════════════ purchases_api ═══════════════════════

  /** Thin list of purchase invoices: {PurchaseInvoice:{id, is_receipt, created, finvoice_available}}[] */
  getPurchaseInvoiceList(
    filters: {
      isApproved?: number;
      includeReceipts?: number;
      excludeInvoices?: number;
      excludeIds?: string;
      createdAfter?: string;
      createdBefore?: string;
    } = {},
  ) {
    return this.get(`/purchases_api/get/list${qs(filters)}`);
  }

  /** Full purchase invoice: {PurchaseInvoice, Attachments, ApprovalStatus} */
  getPurchaseInvoice(id: number) {
    return this.get(`/purchases_api/${seg(id)}`);
  }

  getPurchaseApprovalQueue(params: { page?: number; modifiedAfter?: string } = {}) {
    return this.get(
      `/purchases_api/get/approval_queue${params.page ? `/${seg(params.page)}` : ""}${qs({ modifiedAfter: params.modifiedAfter })}`,
    );
  }

  getUnbookedPurchaseInvoices(
    filters: { showPreBooked?: number; isApproved?: number; modifiedAfter?: string; modifiedBefore?: string } = {},
  ) {
    return this.get(`/purchases_api/get/unbooked${qs(filters)}`);
  }

  getPurchaseTags(id: number) {
    return this.get(`/purchases_api/get/tags/${seg(id)}`);
  }

  getSuppliers(
    params: {
      page?: number;
      createdAfter?: string;
      createdBefore?: string;
      modifiedAfter?: string;
      modifiedBefore?: string;
    } = {},
  ) {
    return this.get(`/purchases_api/get/suppliers${qs(params)}`);
  }

  getPurchaseFinvoice(id: number) {
    return this.requestBinary(`/purchases_api/get/finvoice/${seg(id)}`);
  }

  getPurchaseAttachment(invoiceId: number, attachmentId: number) {
    return this.requestBinary(`/purchases_api/get/attachment/${seg(invoiceId)}/${seg(attachmentId)}`);
  }

  /** comment max 200 characters (docs). */
  approvePurchaseInvoice(approvalId: number, comment?: string) {
    return this.write("POST", `/purchases_api/do/approve/${seg(approvalId)}${comment ? `/${seg(comment)}` : ""}`);
  }

  rejectPurchaseInvoice(approvalId: number, comment: string) {
    return this.write("POST", `/purchases_api/do/reject/${seg(approvalId)}/${seg(comment)}`);
  }

  createPurchaseTags(id: number, body: { tags_delivery_date: string; tags: unknown[] }) {
    return this.postJson(`/purchases_api/do/create_tags/${seg(id)}`, body);
  }

  addPurchaseInvoice(fields: Record<string, unknown>) {
    return this.postForm("/purchases_api/add", fields);
  }

  uploadPurchaseAttachment(id: number, fileContent: Uint8Array, filename: string, mimeType: string) {
    return this.postMultipart(
      `/purchases_api/do/upload_attachment/${seg(id)}`,
      this.fileForm(fileContent, filename, mimeType),
    );
  }

  addPurchasePayment(body: {
    purchase_invoice_id: number;
    sum: number;
    payment_date: string;
    description?: string;
    account_code?: string;
  }) {
    return this.postJson("/purchases_api/do/add_payment", body);
  }

  // ═══════════════════════ sales_api ═══════════════════════

  /** Paginated list of sales invoices. */
  getSalesInvoiceList(page = 1) {
    return this.get(`/sales_api?page=${Number(page)}`);
  }

  /** Full sales invoice: {SalesInvoice, SalesInvoiceRow[], SalesInvoiceDelivery[], SalesInvoicePayment[], ...} */
  getSalesInvoice(id: number) {
    return this.get(`/sales_api/${seg(id)}`);
  }

  getSalesInvoiceByNumber(invoiceNo: number | string) {
    return this.get(`/sales_api/get/invoice_no/${seg(invoiceNo)}`);
  }

  getSalesDeliveryErrors() {
    return this.get("/sales_api/get/delivery_errors");
  }

  getSalesPayments(fromDate: string, toDate: string, createdAfter?: string) {
    return this.get(
      `/sales_api/get/payments/${seg(fromDate)}/${seg(toDate)}${createdAfter ? `/created_after:${seg(createdAfter)}` : ""}`,
    );
  }

  getSalesInvoicePdf(id: number) {
    return this.requestBinary(`/sales_api/get/pdf/${seg(id)}`);
  }

  addSalesInvoice(fields: Record<string, unknown>) {
    return this.postForm("/sales_api/add", fields);
  }

  addSalesInvoiceFromFinvoice(finvoiceXml: string) {
    return this.postForm("/sales_api/add/finvoice", { finvoice: finvoiceXml });
  }

  addSalesPayment(fields: {
    invoice_no: number | string;
    payment_date: string;
    sum: number;
    payment_type: string | number;
    is_factoring: number;
    description?: string;
  }) {
    return this.postForm("/sales_api/add/payment", fields);
  }

  approveSalesInvoice(id: number) {
    return this.write("POST", `/sales_api/do/approve/${seg(id)}`);
  }

  sendSalesInvoice(id: number, delivery: Record<string, unknown> = {}) {
    return this.postForm(`/sales_api/do/send/${seg(id)}`, delivery);
  }

  updateSalesInvoiceDueDate(id: number, dueDate: string) {
    return this.patchJson(`/sales_api/sales_invoice/${seg(id)}`, { due_date: dueDate });
  }

  uploadSalesAttachment(id: number, fileContent: Uint8Array, filename: string, mimeType: string) {
    return this.postMultipart(
      `/sales_api/do/upload_attachment/${seg(id)}`,
      this.fileForm(fileContent, filename, mimeType),
    );
  }

  // ═══════════════════════ customer_api ═══════════════════════

  getCustomers(modifiedAfter?: string) {
    return this.get(`/customer_api/${qs({ modifiedAfter })}`);
  }

  getCustomer(id: number) {
    return this.get(`/customer_api/${seg(id)}`);
  }

  getCustomerByNumber(customerNo: string) {
    return this.get(`/customer_api/get/customer_no/${seg(customerNo)}`);
  }

  addCustomer(fields: Record<string, unknown>) {
    return this.postForm("/customer_api/add", fields);
  }

  updateCustomer(customerNo: string, fields: Record<string, unknown>) {
    return this.putJson(`/customer_api/${seg(customerNo)}`, fields);
  }

  // ═══════════════════════ dimension_api ═══════════════════════

  getDimensions(filters: { code?: string; dimension_type_id?: number; is_active?: number } = {}) {
    return this.get(`/dimension_api${qs(filters)}`);
  }

  getDimension(id: number) {
    return this.get(`/dimension_api/${seg(id)}`);
  }

  /** Docs: /dimension_api/get/types, or /dimension_api/get/types/<id> for one type. */
  getDimensionTypes(dimensionTypeId?: number) {
    return this.get(`/dimension_api/get/types${dimensionTypeId ? `/${seg(dimensionTypeId)}` : ""}`);
  }

  addDimension(fields: Record<string, unknown>) {
    return this.postForm("/dimension_api/add", fields);
  }

  addDimensionType(fields: Record<string, unknown>) {
    return this.postForm("/dimension_api/add/type", fields);
  }
}

export interface BudgetAccount {
  code: string;
  period_total_sum?: number;
  months?: Array<{ month: number; sum: number }>;
  dimensions?: Array<{
    dimension_id: number;
    period_total_sum?: number;
    months?: Array<{ month: number; sum: number }>;
  }>;
}

export function clientFromEnv(): FennoaClient {
  const apiKey = process.env.FENNOA_API_KEY;
  const apiUser = process.env.FENNOA_API_USER;
  if (!apiKey || !apiUser) {
    throw new Error("FENNOA_API_USER and FENNOA_API_KEY environment variables are required");
  }
  return new FennoaClient({
    apiUser,
    apiKey,
    baseUrl: process.env.FENNOA_BASE_URL,
    allowWrites: process.env.FENNOA_ALLOW_WRITES === "1" || process.env.FENNOA_ALLOW_WRITES === "true",
  });
}
