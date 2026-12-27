/**
 * Input validation shared by every tool.
 *
 * Rules come from the Fennoa API v1 documentation (https://tietopankki.fennoa.com/api-v1-documentation).
 * Where the docs state no limit, a conservative local cap applies so that nothing unbounded,
 * unprintable or structurally surprising is ever forwarded to Fennoa.
 */
import { z } from "zod";

// ───────────────────────── limits ─────────────────────────

/** Local cap for single-line text fields with no documented limit. */
export const LINE_MAX = 255;
/** Local cap for multi-line text fields with no documented limit. */
export const TEXT_MAX = 1000;
/** Fennoa ids are database integers. */
export const MAX_ID = 2_147_483_647;
/** Largest amount accepted in any money field. */
export const MAX_AMOUNT = 999_999_999.99;
/** Largest file accepted for upload, decoded. The docs state no limit; this is a local cap. */
export const MAX_FILE_BYTES = 10 * 1024 * 1024;
/** Largest Finvoice XML document accepted, in characters. */
export const MAX_FINVOICE_CHARS = 5 * 1024 * 1024;
/** Most rows accepted in one statement, invoice, tag set or budget. */
export const MAX_ROWS = 500;
/** Most entries accepted in a comma-separated list. */
export const MAX_LIST_ITEMS = 200;

// ───────────────────────── text ─────────────────────────

const CONTROL_CHARS = /[\u0000-\u001F\u007F-\u009F\u2028\u2029]/;
/** Control characters other than tab, line feed and carriage return. */
const CONTROL_CHARS_MULTILINE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u2028\u2029]/;

const cleanString = (max: number, forbidden: RegExp, what: string) =>
  z
    .string()
    .max(max)
    .refine((s) => s.isWellFormed(), "must be well-formed Unicode")
    .refine((s) => !forbidden.test(s), `must not contain ${what}`)
    .refine((s) => s === s.trim(), "must not start or end with whitespace");

/** Single-line free text: no control characters or line breaks. May be empty unless `.min(1)` is added. */
export const line = (max = LINE_MAX) => cleanString(max, CONTROL_CHARS, "control characters or line breaks");

/** Multi-line free text: tabs and line breaks allowed, other control characters not. */
export const text = (max = TEXT_MAX) => cleanString(max, CONTROL_CHARS_MULTILINE, "control characters");

/** A required single-line text field. */
export const requiredLine = (max = LINE_MAX) => line(max).min(1);

// ───────────────────────── numbers ─────────────────────────

/** True when `v` has at most `decimals` decimal places. */
export const hasMaxDecimals = (v: number, decimals: number) => Number(v.toFixed(decimals)) === v;

/** A finite decimal within bounds and with a limited number of decimals. */
export const decimal = (opts: { min: number; max: number; decimals: number }) =>
  z
    .number()
    .min(opts.min)
    .max(opts.max)
    .refine((v) => hasMaxDecimals(v, opts.decimals), `can have at most ${opts.decimals} decimals`);

/** Money with at most 2 decimals; may be negative (credit invoices, corrections). */
export const money = decimal({ min: -MAX_AMOUNT, max: MAX_AMOUNT, decimals: 2 });
/** Money that must not be negative, as on statement rows. */
export const nonNegativeMoney = decimal({ min: 0, max: MAX_AMOUNT, decimals: 2 });
/** Money that must be greater than zero. */
export const positiveMoney = decimal({ min: 0.01, max: MAX_AMOUNT, decimals: 2 });
/** A percentage from 0 to 100. */
export const percent = decimal({ min: 0, max: 100, decimals: 4 });
/** Unit prices and quantities: signed, up to 6 decimals. */
export const quantity = decimal({ min: -MAX_AMOUNT, max: MAX_AMOUNT, decimals: 6 });

/** A Fennoa record id. */
export const id = z.number().int().min(1).max(MAX_ID);
/** A 0/1 flag as Fennoa expects it. */
export const flag = z.union([z.literal(0), z.literal(1)]);
/** One of a fixed set of integer codes. */
export const intCode = <const T extends readonly [number, ...number[]]>(values: T) =>
  z.union(values.map((v) => z.literal(v)) as { [K in keyof T]: z.ZodLiteral<T[K]> });

// ───────────────────────── dates ─────────────────────────

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DATETIME = /^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?$/;

/** True for a real calendar date written YYYY-MM-DD, between 1900 and 2100. */
export const isIsoDate = (s: string) => {
  const m = DATE.exec(s);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (y < 1900 || y > 2100) return false;
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d;
};

/** True for YYYY-MM-DD, optionally followed by "T" or a space and HH:MM or HH:MM:SS. */
export const isIsoDateTime = (s: string) => {
  const m = DATETIME.exec(s);
  if (!m || !isIsoDate(m[1])) return false;
  return m[2] === undefined || (Number(m[2]) < 24 && Number(m[3]) < 60 && Number(m[4] ?? 0) < 60);
};

/** A calendar date, YYYY-MM-DD. */
export const isoDate = z.string().refine(isIsoDate, "must be a real calendar date written YYYY-MM-DD");

/** A date or a date with time: YYYY-MM-DD, YYYY-MM-DDTHH:MM[:SS] or YYYY-MM-DD HH:MM[:SS]. */
export const isoDateTime = z
  .string()
  .refine(isIsoDateTime, "must be YYYY-MM-DD, optionally with a time as THH:MM:SS or ' HH:MM:SS'");

// ───────────────────────── codes and identifiers ─────────────────────────

/** Patterns the HTTP client also enforces on anything it places in a URL path. */
export const PATTERNS = {
  /** An account code such as 1910 or 199999. */
  accountCode: /^\d{1,10}$/,
  /** Comma-separated digits: account codes or ids. */
  digitList: /^\d{1,10}(?:,\d{1,10})*$/,
  /** A dimension code such as 100 or ABC. */
  dimensionCode: /^[\p{L}\p{N}][\p{L}\p{N} ._-]{0,49}$/u,
  /** One or more dimension filters: dim1:100 or dim1:100/dim2:200. */
  dimensionFilter:
    /^dim\d{1,3}:[\p{L}\p{N}][\p{L}\p{N} ._-]{0,49}(?:\/dim\d{1,3}:[\p{L}\p{N}][\p{L}\p{N} ._-]{0,49})*$/u,
  /** A customer number such as F0001. */
  customerNo: /^[0-9A-Za-z][0-9A-Za-z_-]{0,31}$/,
  /** An invoice number given as text: digits only. */
  invoiceNo: /^\d{1,20}$/,
  /** A journal series id. */
  seriesId: /^\d{1,6}$/,
} as const;

const listWithin = (s: string) => s.split(",").length <= MAX_LIST_ITEMS;

export const accountCode = z.string().regex(PATTERNS.accountCode, "must be an account code of 1-10 digits");
/** An account given as a number, e.g. 1910. */
export const accountNumber = z.number().int().min(1).max(MAX_ID);
export const accountList = z
  .string()
  .regex(PATTERNS.digitList, "must be comma-separated account codes, e.g. '1900,1910'")
  .refine(listWithin, `can list at most ${MAX_LIST_ITEMS} accounts`);
export const idList = z
  .string()
  .regex(PATTERNS.digitList, "must be comma-separated numeric ids, e.g. '20,21'")
  .refine(listWithin, `can list at most ${MAX_LIST_ITEMS} ids`);
export const dimensionCode = z
  .string()
  .regex(PATTERNS.dimensionCode, "must be a dimension code of letters, digits, space, '.', '_' or '-' (max 50)");
export const dimensionFilter = z
  .string()
  .max(400)
  .regex(PATTERNS.dimensionFilter, "must look like 'dim1:100', or several joined with '/': 'dim1:100/dim2:200'");
export const customerNo = z
  .string()
  .regex(PATTERNS.customerNo, "must be a customer number of letters, digits, '_' or '-' (max 32)");
export const invoiceNo = z.union([id, z.string().regex(PATTERNS.invoiceNo, "must be a numeric invoice number")]);
export const seriesId = z.string().regex(PATTERNS.seriesId, "must be a numeric journal series id");

/** Statement series accepted by POST /accounting_api/add. */
export const seriesCode = z.enum(["CA", "GL", "GL2", "GL3", "GL4", "GL5", "GL6", "PU"]);
export const deliveryMethod = z.enum(["postal", "manual", "email", "finvoice", "consumerfinvoice", "consumerdirect"]);
/** Delivery methods that need an e-invoice or email address. */
export const ADDRESSED_METHODS: ReadonlySet<string> = new Set([
  "email",
  "finvoice",
  "consumerfinvoice",
  "consumerdirect",
]);

/** Business ids, VAT numbers, personal ids, references: compact identifiers without free punctuation. */
export const identifier = (max: number) =>
  z
    .string()
    .regex(
      new RegExp(`^[0-9A-Za-z][0-9A-Za-z .+*/_-]{0,${max - 1}}$`),
      `must be an identifier of at most ${max} characters`,
    );

export const postalCode = z.string().regex(/^[0-9A-Za-z][0-9A-Za-z -]{0,15}$/, "must be a postal code");
export const phone = z.string().regex(/^[+(]?[0-9][0-9 ()-]{2,31}$/, "must be a phone number");
export const email = z.email().max(254);
/** An e-invoice address (OVT code, IBAN-style address) or an email address. */
export const einvoiceAddress = z
  .string()
  .max(254)
  .regex(/^[0-9A-Za-z][0-9A-Za-z@._+-]*$/, "must be an e-invoice address or an email address");
/** An e-invoice operator id such as OKOYFIHH, 003721291126 or Peppol. */
export const einvoiceOperator = z.string().regex(/^[0-9A-Za-z]{1,35}$/, "must be an operator id of letters and digits");

// ISO 3166-1 alpha-2, officially assigned codes.
const COUNTRIES = new Set(
  (
    "AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ " +
    "CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR " +
    "GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP " +
    "KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT " +
    "MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW " +
    "SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ " +
    "UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW"
  ).split(" "),
);
export const COUNTRY_COUNT = COUNTRIES.size;
export const countryCode = z
  .string()
  .refine((s) => COUNTRIES.has(s), "must be an ISO 3166-1 alpha-2 country code in capitals, e.g. FI");

const CURRENCIES = new Set(Intl.supportedValuesOf("currency"));
export const currencyCode = z
  .string()
  .refine((s) => CURRENCIES.has(s), "must be an ISO 4217 currency code in capitals, e.g. EUR");

/** ISO 13616 check: move the first four characters to the end, map letters to numbers, mod 97 must be 1. */
export const isIban = (s: string) => {
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(s)) return false;
  let rem = 0;
  for (const ch of s.slice(4) + s.slice(0, 4)) {
    for (const digit of parseInt(ch, 36).toString()) rem = (rem * 10 + Number(digit)) % 97;
  }
  return rem === 1;
};
export const iban = z
  .string()
  .refine(isIban, "must be a valid IBAN without spaces, in capitals (the check digits do not match)");
export const bic = z
  .string()
  .regex(/^[A-Z]{4}[A-Z]{2}[A-Z0-9]{2}(?:[A-Z0-9]{3})?$/, "must be a BIC of 8 or 11 characters");
/** A payment reference: Finnish reference number or RF creditor reference, without spaces. */
export const bankReference = z
  .string()
  .regex(/^[0-9A-Z]{1,25}$/, "must be a reference number of digits and capitals without spaces (max 25)");

// ───────────────────────── files ─────────────────────────

const FILE_TYPES = {
  "application/pdf": { extensions: ["pdf"], magic: [0x25, 0x50, 0x44, 0x46] }, // %PDF
  "image/jpeg": { extensions: ["jpg", "jpeg"], magic: [0xff, 0xd8, 0xff] },
  "image/png": { extensions: ["png"], magic: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] },
} as const;
export type FileMime = keyof typeof FILE_TYPES;

/** Decoded size of a base64 string, from its length alone. */
const base64Bytes = (b64: string) =>
  Math.floor((b64.length * 3) / 4) - (b64.endsWith("==") ? 2 : b64.endsWith("=") ? 1 : 0);

/**
 * Arguments of an upload tool. The declared MIME type must be one the endpoint accepts, the
 * filename extension must agree with it, and the content must really start like such a file.
 */
export const fileArgs = (allowed: readonly [FileMime, ...FileMime[]]) => ({
  file_base64: z
    .base64()
    .min(1)
    .max(Math.ceil(MAX_FILE_BYTES / 3) * 4)
    .describe("File content encoded as plain base64 (no data: prefix, not a file path). Max 10 MB."),
  filename: z
    .string()
    .min(1)
    .max(LINE_MAX)
    .regex(
      /^[^\u0000-\u001F\u007F-\u009F\u2028\u2029/\\:*?"<>|]+\.[A-Za-z0-9]{1,5}$/,
      "must be a plain filename with an extension, without path separators",
    )
    .refine((s) => s.isWellFormed() && !s.startsWith(".") && s === s.trim(), "must be a plain filename")
    .describe("Original filename including extension, e.g. 'receipt.pdf'"),
  mime_type: z.enum(allowed).describe(`MIME type: ${allowed.join(", ")}`),
});

/** Cross-field checks for an upload: size, extension and content must match the declared type. */
export const checkFile = (
  args: { file_base64: string; filename: string; mime_type: FileMime },
  ctx: z.RefinementCtx,
) => {
  const type = FILE_TYPES[args.mime_type];
  const ext = args.filename.slice(args.filename.lastIndexOf(".") + 1).toLowerCase();
  if (!(type.extensions as readonly string[]).includes(ext)) {
    ctx.addIssue({ code: "custom", path: ["filename"], message: `extension .${ext} does not match ${args.mime_type}` });
  }
  if (base64Bytes(args.file_base64) > MAX_FILE_BYTES) {
    ctx.addIssue({ code: "custom", path: ["file_base64"], message: "file is larger than 10 MB" });
    return;
  }
  const head = Buffer.from(args.file_base64.slice(0, 16), "base64");
  if (!type.magic.every((byte, i) => head[i] === byte)) {
    ctx.addIssue({ code: "custom", path: ["file_base64"], message: `content is not a ${args.mime_type} file` });
  }
};

/** The only document type declaration a Finvoice may carry (Finvoice 1.x); anything else could pull in external entities. */
const FINVOICE_DOCTYPE = /<!DOCTYPE\s+Finvoice\s+SYSTEM\s+"Finvoice\.dtd"\s*>/g;

/** A Finvoice XML document, free of entity declarations and foreign document types. */
export const finvoiceXml = z
  .string()
  .min(1)
  .max(MAX_FINVOICE_CHARS)
  .refine(
    (s) => s.isWellFormed() && !CONTROL_CHARS_MULTILINE.test(s),
    "must be well-formed text without control characters",
  )
  .refine((s) => /^\s*<(\?xml\s|Finvoice[\s>])/.test(s) && /<Finvoice[\s>]/.test(s), "must be a Finvoice XML document")
  .refine(
    (s) => !/<!ENTITY/i.test(s) && !/<!DOCTYPE/i.test(s.replace(FINVOICE_DOCTYPE, "")),
    "must not declare entities or a document type other than Finvoice.dtd",
  );

// ───────────────────────── cross-field helpers ─────────────────────────

type Ctx = z.RefinementCtx;
const issue = (ctx: Ctx, path: PropertyKey[], message: string) => ctx.addIssue({ code: "custom", path, message });

/** Reject a range whose end is before its start. ISO dates compare correctly as strings. */
export const checkDateOrder = (start: string | undefined, end: string | undefined, endField: string, ctx: Ctx) => {
  if (start !== undefined && end !== undefined && end.slice(0, 10) < start.slice(0, 10)) {
    issue(ctx, [endField], "must not be before the start of the range");
  }
};

/** Require exactly one of two fields. */
export const checkExactlyOne = (
  value: Record<string, unknown>,
  a: string,
  b: string,
  path: PropertyKey[],
  ctx: Ctx,
) => {
  if ((value[a] === undefined) === (value[b] === undefined)) {
    issue(ctx, path, `give exactly one of ${a} or ${b}`);
  }
};

export { issue };
