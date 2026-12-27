/**
 * Fennoa API v1 HTTP client — all five modules:
 *   accounting_api, purchases_api, sales_api, customer_api, dimension_api
 * Docs: https://tietopankki.fennoa.com/api-v1-documentation
 *
 * Base URL pattern:  https://app.fennoa.com/api/<module>/...
 * Auth:              HTTP Basic — username = API user ("API-käyttäjä"), password = API key ("API-avain")
 */

import { MAX_ID, PATTERNS, isIsoDate, isIsoDateTime } from "./validation.js";

export interface FennoaConfig {
  /** Fennoa "API-käyttäjä" — the API user created under Käyttäjät → Luo uusi API-käyttäjä. */
  apiUser: string;
  /** Fennoa "API-avain" — shown once when the API user is created. */
  apiKey: string;
  /** Must be https on fennoa.com (or a subdomain), or a loopback address. Default https://app.fennoa.com */
  baseUrl?: string;
  /** Writes (POST/PUT/PATCH) are refused unless this is true. */
  allowWrites?: boolean;
  /** Requests that take longer than this are abandoned. Default 60 s. */
  timeoutMs?: number;
  /** Responses larger than this are abandoned. Default 64 MiB. */
  maxResponseBytes?: number;
}

const DEFAULT_BASE_URL = "https://app.fennoa.com";
const DEFAULT_TIMEOUT_MS = 60_000;
const DEFAULT_MAX_RESPONSE_BYTES = 64 * 1024 * 1024;

/** Appended to errors on write requests whose outcome is unknown, to discourage blind retries. */
const OUTCOME_UNKNOWN = " The request may still have been applied: check in Fennoa before retrying.";

const CONTROL_CHARS = /[\u0000-\u001F\u007F-\u009F\u2028\u2029]/;

/**
 * Decide where requests (and with them the API credentials) may be sent: https on fennoa.com
 * or one of its subdomains, or a loopback address for local testing. Anything else is refused.
 */
export function resolveBaseUrl(raw?: string): string {
  if (raw === undefined || raw.trim() === "") return DEFAULT_BASE_URL;
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new Error("FENNOA_BASE_URL is not a valid URL");
  }
  if (url.username !== "" || url.password !== "") {
    throw new Error("FENNOA_BASE_URL must not contain a username or password");
  }
  if (url.pathname !== "/" || url.search !== "" || url.hash !== "") {
    throw new Error("FENNOA_BASE_URL must be an origin only, e.g. https://app.fennoa.com, without path or query");
  }
  const host = url.hostname.toLowerCase();
  const isFennoa = host === "fennoa.com" || host.endsWith(".fennoa.com");
  const isLoopback = host === "localhost" || host === "127.0.0.1" || host === "[::1]";
  const allowed = (isFennoa && url.protocol === "https:") || (isLoopback && /^https?:$/.test(url.protocol));
  if (!allowed) {
    throw new Error(
      "FENNOA_BASE_URL must be https on fennoa.com or one of its subdomains (a loopback address is allowed for testing). Refusing to send API credentials elsewhere.",
    );
  }
  return url.origin;
}

const invalid = (what: string, value: unknown) =>
  new Error(`${what} ${JSON.stringify(value)} cannot be used in a Fennoa request`);

/** Encode a path segment, keeping the `,` and `:` Fennoa uses as list/filter separators. */
const seg = (s: string | number) => {
  const raw = String(s);
  // URL normalisation collapses "." and "..", which would silently address a different endpoint.
  if (raw === "" || raw === "." || raw === ".." || raw.length > 400 || CONTROL_CHARS.test(raw) || !raw.isWellFormed()) {
    throw invalid("The value", raw.slice(0, 80));
  }
  return encodeURIComponent(raw).replace(/%2C/gi, ",").replace(/%3A/gi, ":");
};

// Typed path segments. The tool schemas validate the same things; these are the second line of
// defence, so that no caller of the client can address an endpoint the request was not meant for.
const idSeg = (n: number) => {
  if (!Number.isInteger(n) || n < 1 || n > MAX_ID) throw invalid("The id", n);
  return String(n);
};
const dateSeg = (s: string) => {
  if (!isIsoDate(s)) throw invalid("The date", s);
  return s;
};
const dateTime = (s: string | undefined) => {
  if (s !== undefined && !isIsoDateTime(s)) throw invalid("The date", s);
  return s;
};
/**
 * A date or date-time written out in full, as the purchase endpoints require: Fennoa answers
 * 400 to a bare date there. A missing time means the start of the day.
 */
const fullDateTime = (s: string | undefined, separator: " " | "T") => {
  if (dateTime(s) === undefined) return undefined;
  const [date, time = "00:00"] = s!.split(/[T ]/);
  return `${date}${separator}${time.length === 5 ? `${time}:00` : time}`;
};
const patternSeg = (s: string, pattern: RegExp, what: string) => {
  if (!pattern.test(s)) throw invalid(what, s.slice(0, 80));
  return seg(s);
};
/** Free text carried in the path (approval comments): nothing that could be read as URL syntax. */
const commentSeg = (s: string) => {
  if (s.length > 200 || /[/\\%?#]/.test(s)) throw invalid("The comment", s.slice(0, 80));
  return seg(s);
};
/** One or more dimension filters, each its own path segment: dim1:100/dim2:200 */
const dimensionSegs = (s: string) => {
  if (!PATTERNS.dimensionFilter.test(s)) throw invalid("The dimension filter", s.slice(0, 80));
  return s.split("/").map(seg).join("/");
};

/** Build a query string from defined params only. */
const qs = (params: Record<string, string | number | undefined>) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== "") p.append(k, String(v));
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
/**
 * A filename as Fennoa reports it, reduced to its last path component and stripped of control
 * characters, so that whoever saves the file under this name cannot be steered into another folder.
 */
const safeFilename = (v: string | undefined) => {
  const name = v
    ?.replace(/^.*[/\\]/, "")
    .replace(/[\u0000-\u001F\u007F-\u009F]/g, "")
    .trim();
  return name && name !== "." && name !== ".." ? name.slice(0, 255) : undefined;
};

/**
 * Refuse request bodies that could not be a well-formed Fennoa request: field names with
 * bracket or separator characters, non-finite numbers, NUL bytes, broken Unicode, or values
 * that are not plain data. Returns the value unchanged.
 */
export function assertSafeBody<T>(value: T, where = "body"): T {
  if (value === undefined || value === null || typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error(`Refusing to send ${where}: not a finite number`);
    return value;
  }
  if (typeof value === "string") {
    if (value.includes("\u0000") || !value.isWellFormed()) throw new Error(`Refusing to send ${where}: malformed text`);
    return value;
  }
  if (Array.isArray(value)) {
    value.forEach((item, i) => assertSafeBody(item, `${where}[${i}]`));
    return value;
  }
  if (typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype) {
    for (const [k, v] of Object.entries(value)) {
      if (!/^[A-Za-z0-9_]{1,64}$/.test(k)) throw new Error(`Refusing to send ${where}: invalid field name`);
      assertSafeBody(v, `${where}.${k}`);
    }
    return value;
  }
  throw new Error(`Refusing to send ${where}: unsupported value`);
}

class ResponseTooLargeError extends Error {}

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
  private timeoutMs: number;
  private maxResponseBytes: number;
  readonly allowWrites: boolean;

  constructor(config: FennoaConfig) {
    // HTTP Basic splits user and password at the first colon, and neither may carry control characters.
    if (!config.apiUser || config.apiUser.includes(":") || CONTROL_CHARS.test(config.apiUser)) {
      throw new Error("FENNOA_API_USER is missing or contains characters an API user cannot have");
    }
    if (!config.apiKey || CONTROL_CHARS.test(config.apiKey)) {
      throw new Error("FENNOA_API_KEY is missing or contains control characters");
    }
    this.baseUrl = resolveBaseUrl(config.baseUrl);
    // Fennoa v1 authenticates with HTTP Basic: API user as username, API key as password.
    this.authHeader = "Basic " + Buffer.from(`${config.apiUser}:${config.apiKey}`).toString("base64");
    this.allowWrites = config.allowWrites ?? false;
    this.timeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.maxResponseBytes = config.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES;
  }

  /** All v1 endpoints live under /api, e.g. https://app.fennoa.com/api/accounting_api/get/periods */
  private url(path: string): string {
    return `${this.baseUrl}/api${path}`;
  }

  /** Read a response body, giving up once it exceeds the size limit. */
  private async readBody(res: Response): Promise<Buffer> {
    const chunks: Uint8Array[] = [];
    let total = 0;
    for await (const chunk of res.body ?? []) {
      total += chunk.length;
      if (total > this.maxResponseBytes) throw new ResponseTooLargeError();
      chunks.push(chunk);
    }
    return Buffer.concat(chunks);
  }

  /**
   * Send one request and read the whole body, turning network failures, timeouts and oversized
   * responses into clear errors. Redirects are never followed: the API does not use them, so a
   * redirect means Fennoa bounced the request to its login page, and following one would
   * replay the request somewhere it was not addressed to.
   */
  private async send(method: string, path: string, init: RequestInit): Promise<{ res: Response; body: Buffer }> {
    let res: Response;
    let body: Buffer;
    try {
      res = await fetch(this.url(path), {
        ...init,
        method,
        redirect: "manual",
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      body = await this.readBody(res);
    } catch (err) {
      const why =
        err instanceof ResponseTooLargeError
          ? `returned more than ${this.maxResponseBytes} bytes, which is more than this server accepts`
          : err instanceof Error && err.name === "TimeoutError"
            ? `timed out after ${this.timeoutMs / 1000} s`
            : `could not reach Fennoa (${err instanceof Error ? err.message : String(err)})`;
      throw new Error(`Fennoa API ${method} ${path} ${why}.${method === "GET" ? "" : OUTCOME_UNKNOWN}`);
    }
    if (res.status >= 300 && res.status < 400) {
      throw new Error(
        `Fennoa API ${method} ${path} redirected to ${res.headers.get("location") ?? "another page"} instead of answering. This endpoint is probably not available to this API user (insufficient rights) or the record does not exist.`,
      );
    }
    return { res, body };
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
    const { res, body: buf } = await this.send("GET", path, { headers: { Authorization: this.authHeader } });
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
            filename: safeFilename(str(d.filename) ?? str(d.file_name)),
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
      filename: safeFilename(m ? (m[1] ? decodeOrKeep(m[2]) : m[2]) : undefined),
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
    return this.write("POST", path, toForm(assertSafeBody(fields)).toString(), "application/x-www-form-urlencoded");
  }

  private postJson(path: string, body: unknown) {
    return this.write("POST", path, JSON.stringify(assertSafeBody(body)), "application/json");
  }

  private postMultipart(path: string, form: FormData) {
    return this.write("POST", path, form);
  }

  private putJson(path: string, body: unknown) {
    return this.write("PUT", path, JSON.stringify(assertSafeBody(body)), "application/json");
  }

  private patchJson(path: string, body: unknown) {
    return this.write("PATCH", path, JSON.stringify(assertSafeBody(body)), "application/json");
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
    return this.get(
      `/accounting_api/get/opening_balances/${idSeg(periodId)}${accounts ? `/accounts:${patternSeg(accounts, PATTERNS.digitList, "The account list")}` : ""}`,
    );
  }

  getAccounts(accounts?: string) {
    return this.get(
      `/accounting_api/get/accounts${accounts ? `/${patternSeg(accounts, PATTERNS.digitList, "The account list")}` : ""}`,
    );
  }

  getVatCodes() {
    return this.get("/accounting_api/get/vatcodes");
  }

  getAccountBalance(account: number, date: string, dimensions?: string) {
    return this.get(
      `/accounting_api/get/account_balance/${idSeg(account)}/${dateSeg(date)}${dimensions ? `/${dimensionSegs(dimensions)}` : ""}`,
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
    if (accounts) filters += `/accounts:${patternSeg(accounts, PATTERNS.digitList, "The account list")}`;
    if (series) filters += `/series:${patternSeg(series, PATTERNS.seriesId, "The series id")}`;
    if (dimensions) filters += `/${dimensionSegs(dimensions)}`;
    return this.get(
      `/accounting_api/get/ledger/${dateSeg(startDate)}/${dateSeg(endDate)}${filters}?page=${idSeg(page)}&limit=${idSeg(limit)}`,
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
      `/accounting_api/do/upload_attachment/${idSeg(statementId)}`,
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
    return this.patchJson(`/accounting_api/budgets/${idSeg(budgetId)}`, {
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
    return this.get(
      `/purchases_api/get/list${qs({
        ...filters,
        createdAfter: fullDateTime(filters.createdAfter, " "),
        createdBefore: fullDateTime(filters.createdBefore, " "),
      })}`,
    );
  }

  /** Full purchase invoice: {PurchaseInvoice, Attachments, ApprovalStatus} */
  getPurchaseInvoice(id: number) {
    return this.get(`/purchases_api/${idSeg(id)}`);
  }

  getPurchaseApprovalQueue(params: { page?: number; modifiedAfter?: string } = {}) {
    return this.get(
      `/purchases_api/get/approval_queue${params.page ? `/${idSeg(params.page)}` : ""}${qs({ modifiedAfter: fullDateTime(params.modifiedAfter, "T") })}`,
    );
  }

  getUnbookedPurchaseInvoices(
    filters: { showPreBooked?: number; isApproved?: number; modifiedAfter?: string; modifiedBefore?: string } = {},
  ) {
    return this.get(
      `/purchases_api/get/unbooked${qs({
        ...filters,
        modifiedAfter: fullDateTime(filters.modifiedAfter, " "),
        modifiedBefore: fullDateTime(filters.modifiedBefore, " "),
      })}`,
    );
  }

  getPurchaseTags(id: number) {
    return this.get(`/purchases_api/get/tags/${idSeg(id)}`);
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
    return this.requestBinary(`/purchases_api/get/finvoice/${idSeg(id)}`);
  }

  getPurchaseAttachment(invoiceId: number, attachmentId: number) {
    return this.requestBinary(`/purchases_api/get/attachment/${idSeg(invoiceId)}/${idSeg(attachmentId)}`);
  }

  /** comment max 200 characters (docs). */
  approvePurchaseInvoice(approvalId: number, comment?: string) {
    return this.write(
      "POST",
      `/purchases_api/do/approve/${idSeg(approvalId)}${comment ? `/${commentSeg(comment)}` : ""}`,
    );
  }

  rejectPurchaseInvoice(approvalId: number, comment: string) {
    return this.write("POST", `/purchases_api/do/reject/${idSeg(approvalId)}/${commentSeg(comment)}`);
  }

  createPurchaseTags(id: number, body: { tags_delivery_date: string; tags: unknown[] }) {
    return this.postJson(`/purchases_api/do/create_tags/${idSeg(id)}`, body);
  }

  addPurchaseInvoice(fields: Record<string, unknown>) {
    return this.postForm("/purchases_api/add", fields);
  }

  uploadPurchaseAttachment(id: number, fileContent: Uint8Array, filename: string, mimeType: string) {
    return this.postMultipart(
      `/purchases_api/do/upload_attachment/${idSeg(id)}`,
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
    return this.get(`/sales_api?page=${idSeg(page)}`);
  }

  /** Full sales invoice: {SalesInvoice, SalesInvoiceRow[], SalesInvoiceDelivery[], SalesInvoicePayment[], ...} */
  getSalesInvoice(id: number) {
    return this.get(`/sales_api/${idSeg(id)}`);
  }

  getSalesInvoiceByNumber(invoiceNo: number | string) {
    return this.get(
      `/sales_api/get/invoice_no/${patternSeg(String(invoiceNo), PATTERNS.invoiceNo, "The invoice number")}`,
    );
  }

  getSalesDeliveryErrors() {
    return this.get("/sales_api/get/delivery_errors");
  }

  getSalesPayments(fromDate: string, toDate: string, createdAfter?: string) {
    return this.get(
      `/sales_api/get/payments/${dateSeg(fromDate)}/${dateSeg(toDate)}${createdAfter ? `/created_after:${dateSeg(createdAfter)}` : ""}`,
    );
  }

  getSalesInvoicePdf(id: number) {
    return this.requestBinary(`/sales_api/get/pdf/${idSeg(id)}`);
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
    return this.write("POST", `/sales_api/do/approve/${idSeg(id)}`);
  }

  sendSalesInvoice(id: number, delivery: Record<string, unknown> = {}) {
    return this.postForm(`/sales_api/do/send/${idSeg(id)}`, delivery);
  }

  updateSalesInvoiceDueDate(id: number, dueDate: string) {
    return this.patchJson(`/sales_api/sales_invoice/${idSeg(id)}`, { due_date: dueDate });
  }

  uploadSalesAttachment(id: number, fileContent: Uint8Array, filename: string, mimeType: string) {
    return this.postMultipart(
      `/sales_api/do/upload_attachment/${idSeg(id)}`,
      this.fileForm(fileContent, filename, mimeType),
    );
  }

  // ═══════════════════════ customer_api ═══════════════════════

  getCustomers(modifiedAfter?: string) {
    return this.get(`/customer_api/${qs({ modifiedAfter: dateTime(modifiedAfter) })}`);
  }

  getCustomer(id: number) {
    return this.get(`/customer_api/${idSeg(id)}`);
  }

  getCustomerByNumber(customerNo: string) {
    return this.get(
      `/customer_api/get/customer_no/${patternSeg(customerNo, PATTERNS.customerNo, "The customer number")}`,
    );
  }

  addCustomer(fields: Record<string, unknown>) {
    return this.postForm("/customer_api/add", fields);
  }

  updateCustomer(customerNo: string, fields: Record<string, unknown>) {
    return this.putJson(`/customer_api/${patternSeg(customerNo, PATTERNS.customerNo, "The customer number")}`, fields);
  }

  // ═══════════════════════ dimension_api ═══════════════════════

  getDimensions(filters: { code?: string; dimension_type_id?: number; is_active?: number } = {}) {
    return this.get(`/dimension_api${qs(filters)}`);
  }

  getDimension(id: number) {
    return this.get(`/dimension_api/${idSeg(id)}`);
  }

  /** Docs: /dimension_api/get/types, or /dimension_api/get/types/<id> for one type. */
  getDimensionTypes(dimensionTypeId?: number) {
    return this.get(`/dimension_api/get/types${dimensionTypeId ? `/${idSeg(dimensionTypeId)}` : ""}`);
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
