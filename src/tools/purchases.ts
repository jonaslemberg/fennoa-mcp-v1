/** purchases_api: purchase invoices, approval, prebooking tags, suppliers and payments. */
import { z } from "zod";
import {
  type RegisterTools,
  READ,
  WRITE,
  json,
  input,
  decodeFile,
  amount,
  idLike,
  unwrap,
  writeNoteFor,
} from "./shared.js";
import {
  MAX_ROWS,
  accountCode,
  accountNumber,
  bankReference,
  bic,
  checkDateOrder,
  checkExactlyOne,
  checkFile,
  countryCode,
  currencyCode,
  decimal,
  fileArgs,
  flag,
  iban,
  id,
  idList,
  identifier,
  intCode,
  isoDate,
  isoDateTime,
  issue,
  line,
  money,
  percent,
  positiveMoney,
  requiredLine,
} from "../validation.js";

/** An approval comment travels in the URL path, so URL syntax characters are not accepted. Max 200 (docs). */
const comment = line(200)
  .regex(/^[^/\\%?#]*$/, "must not contain / \\ % ? or #")
  .refine((s) => s !== "." && s !== "..", "must be a sentence, not a path");

// Shapes of the purchase responses, as far as the list and open-invoice tools need them.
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

export const registerPurchasesTools: RegisterTools = (server, client) => {
  const writeNote = writeNoteFor(client);

  server.registerTool(
    "get_purchase_invoices",
    {
      description:
        "List purchase invoices (ostolaskut) as a thin list {id, is_receipt, created, finvoice_available}. Newest have the highest ids. Use get_purchase_invoice for details.",
      inputSchema: input({
        newest: z.number().int().min(1).max(500).optional().describe("Return only the N newest (by id)"),
        is_approved: flag.optional(),
        include_receipts: flag.optional(),
        exclude_invoices: flag.optional(),
        exclude_ids: idList.optional().describe("Comma-separated ids to exclude"),
        created_after: isoDateTime.optional().describe("YYYY-MM-DD or YYYY-MM-DD HH:MM:SS"),
        created_before: isoDateTime.optional().describe("YYYY-MM-DD or YYYY-MM-DD HH:MM:SS"),
      }).superRefine((v, ctx) => checkDateOrder(v.created_after, v.created_before, "created_before", ctx)),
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
      inputSchema: input({ id }),
      annotations: READ,
    },
    async ({ id }) => json(await client.getPurchaseInvoice(id)),
  );

  server.registerTool(
    "get_open_purchase_invoices",
    {
      description:
        "Purchase invoices not fully paid (total_due > 0): supplier, due date, amount, approval status, plus open and overdue totals. Inspects the N newest invoices; rejected ones are listed separately.",
      inputSchema: input({
        scan: z
          .number()
          .int()
          .min(1)
          .max(300)
          .optional()
          .default(40)
          .describe("How many of the newest invoices to inspect"),
      }),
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
      // Due dates are Finnish calendar dates, so "today" is taken in Finnish time (sv-SE formats as YYYY-MM-DD).
      const today = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Helsinki" }).format(new Date());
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
      inputSchema: input({
        page: id.optional(),
        modified_after: isoDateTime.optional().describe("YYYY-MM-DD or YYYY-MM-DDTHH:MM:SS"),
      }),
      annotations: READ,
    },
    async ({ page, modified_after }) =>
      json(await client.getPurchaseApprovalQueue({ page, modifiedAfter: modified_after })),
  );

  server.registerTool(
    "get_unbooked_purchase_invoices",
    {
      description: "Purchase invoices not yet booked (or prebooked) in accounting, with filters.",
      inputSchema: input({
        show_prebooked: flag.optional(),
        is_approved: flag.optional(),
        modified_after: isoDateTime.optional().describe("YYYY-MM-DD or YYYY-MM-DD HH:MM:SS"),
        modified_before: isoDateTime.optional().describe("YYYY-MM-DD or YYYY-MM-DD HH:MM:SS"),
      }).superRefine((v, ctx) => checkDateOrder(v.modified_after, v.modified_before, "modified_before", ctx)),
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
      inputSchema: input({ id }),
      annotations: READ,
    },
    async ({ id }) => json(await client.getPurchaseTags(id)),
  );

  server.registerTool(
    "get_suppliers",
    {
      description: "Suppliers, paginated, with optional created/modified date filters.",
      inputSchema: input({
        page: id.optional(),
        created_after: isoDate.optional().describe("YYYY-MM-DD"),
        created_before: isoDate.optional().describe("YYYY-MM-DD"),
        modified_after: isoDate.optional().describe("YYYY-MM-DD"),
        modified_before: isoDate.optional().describe("YYYY-MM-DD"),
      }).superRefine((v, ctx) => {
        checkDateOrder(v.created_after, v.created_before, "created_before", ctx);
        checkDateOrder(v.modified_after, v.modified_before, "modified_before", ctx);
      }),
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
      inputSchema: input({ id }),
      annotations: READ,
    },
    async ({ id }) => json(await client.getPurchaseFinvoice(id)),
  );

  server.registerTool(
    "get_purchase_attachment",
    {
      description:
        "Download a purchase invoice attachment (base64 + content type + filename). Attachment ids come from get_purchase_invoice → Attachments.",
      inputSchema: input({ invoice_id: id, attachment_id: id }),
      annotations: READ,
    },
    async ({ invoice_id, attachment_id }) => json(await client.getPurchaseAttachment(invoice_id, attachment_id)),
  );

  server.registerTool(
    "approve_purchase_invoice",
    {
      description: "Approve a purchase invoice in the approval queue, with optional comment." + writeNote,
      inputSchema: input({
        approval_id: id.describe("Approval id from the approval queue (PurchaseInvoiceApproval.id)"),
        comment: comment.min(1).optional().describe("Max 200 characters"),
      }),
      annotations: WRITE,
    },
    async ({ approval_id, comment }) => json(await client.approvePurchaseInvoice(approval_id, comment)),
  );

  server.registerTool(
    "reject_purchase_invoice",
    {
      description: "Reject a purchase invoice in the approval queue. A reason is mandatory." + writeNote,
      inputSchema: input({
        approval_id: id.describe("Approval id from the approval queue (PurchaseInvoiceApproval.id)"),
        comment: comment.min(1).describe("Reason for rejection, max 200 characters"),
      }),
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
      inputSchema: input({
        id,
        tags_delivery_date: isoDate.describe("YYYY-MM-DD"),
        tags: z
          .array(
            z.strictObject({
              percent: decimal({ min: 0.0001, max: 100, decimals: 4 })
                .optional()
                .describe("Percentage of the gross sum being tagged (either percent or sum, not both)"),
              sum: money.optional().describe("Gross sum being tagged (either percent or sum, not both)"),
              account_code: accountCode.optional(),
              vatcode_id: id.optional().describe("Purchase-type VAT code id from get_vatcodes"),
              description: line().optional(),
              dimensions: z
                .array(z.strictObject({ dimension_type_id: id, dimension_id: id }))
                .min(1)
                .max(20)
                .optional(),
            }),
          )
          .min(1)
          .max(MAX_ROWS),
      }).superRefine((v, ctx) => {
        v.tags.forEach((t, i) => checkExactlyOne(t, "percent", "sum", ["tags", i], ctx));
        const total = v.tags.reduce((s, t) => s + (t.percent ?? 0), 0);
        if (total > 100.0001) issue(ctx, ["tags"], "percentages add up to more than 100");
      }),
      annotations: WRITE,
    },
    async ({ id, tags_delivery_date, tags }) => json(await client.createPurchaseTags(id, { tags_delivery_date, tags })),
  );

  server.registerTool(
    "add_purchase_invoice",
    {
      description:
        "Create a purchase invoice (POST /purchases_api/add, form data). Remember to upload the PDF image with upload_purchase_attachment. Either bank_reference or bank_message is required." +
        writeNote,
      inputSchema: input({
        purchase_invoice_type_id: intCode([1, 2]).describe("1 = invoice, 2 = credit invoice"),
        purchase_supplier_id: z
          .string()
          .regex(/^\d{1,10}$/, "must be a numeric supplier id")
          .optional()
          .describe("Supplier id; if omitted a new supplier is created (non-EU suppliers must exist beforehand)"),
        supplier_name: requiredLine(),
        supplier_vat_number: identifier(20).optional(),
        supplier_business_id: identifier(20).optional().describe("Y-tunnus"),
        supplier_country: countryCode.optional().describe("ISO 3166 alpha-2, default FI"),
        invoice_number: identifier(40).optional(),
        credited_invoice_no: identifier(40).optional().describe("Credited invoice number, if credit invoice"),
        invoice_date: isoDate.describe("YYYY-MM-DD"),
        due_date: isoDate.describe("YYYY-MM-DD"),
        discount_date1: isoDate.optional().describe("YYYY-MM-DD"),
        discount_percent1: percent.optional(),
        discount_sum1: positiveMoney.optional(),
        entry_date: isoDate.optional().describe("YYYY-MM-DD"),
        bank_account: iban.describe("IBAN without spaces"),
        bank_bic: bic.describe("BIC/SWIFT"),
        bank_reference: bankReference.optional(),
        bank_message: requiredLine(140).optional(),
        total_net: money.optional().describe("Max 2 decimals"),
        total_gross: money.describe("Max 2 decimals"),
        currency: currencyCode.optional().describe("ISO 4217, default EUR"),
        order_number: line().optional(),
        your_reference: line().optional(),
        our_reference: line().optional(),
        terms_of_payment: line().optional(),
        payable_account_code: accountNumber.optional().describe("e.g. 2780"),
      }).superRefine((v, ctx) => {
        if (v.bank_reference === undefined && v.bank_message === undefined)
          issue(ctx, ["bank_reference"], "Either bank_reference or bank_message is required");
        if (v.credited_invoice_no !== undefined && v.purchase_invoice_type_id !== 2)
          issue(ctx, ["credited_invoice_no"], "is only for credit invoices (purchase_invoice_type_id 2)");
      }),
      annotations: WRITE,
    },
    async (fields) => json(await client.addPurchaseInvoice(fields)),
  );

  server.registerTool(
    "upload_purchase_attachment",
    {
      description: "Attach a PDF to a purchase invoice." + writeNote,
      inputSchema: input({ id, ...fileArgs(["application/pdf"]) }).superRefine(checkFile),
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
      inputSchema: input({
        purchase_invoice_id: id,
        sum: money.describe("Max 2 decimals"),
        payment_date: isoDate.describe("YYYY-MM-DD"),
        description: line().optional(),
        account_code: accountCode.optional(),
      }),
      annotations: WRITE,
    },
    async (args) => json(await client.addPurchasePayment(args)),
  );
};
