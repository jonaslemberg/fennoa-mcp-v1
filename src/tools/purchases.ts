/** purchases_api: purchase invoices, approval, prebooking tags, suppliers and payments. */
import { z } from "zod";
import {
  type RegisterTools,
  READ,
  WRITE,
  json,
  fileArgs,
  decodeFile,
  amount,
  idLike,
  unwrap,
  writeNoteFor,
} from "./shared.js";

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
      inputSchema: {
        newest: z.number().int().min(1).max(500).optional().describe("Return only the N newest (by id)"),
        is_approved: z.number().int().min(0).max(1).optional(),
        include_receipts: z.number().int().min(0).max(1).optional(),
        exclude_invoices: z.number().int().min(0).max(1).optional(),
        exclude_ids: z.string().optional().describe("Comma-separated ids to exclude"),
        created_after: z.string().optional().describe("YYYY-MM-DD"),
        created_before: z.string().optional().describe("YYYY-MM-DD"),
      },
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
      inputSchema: { id: z.number().int().positive() },
      annotations: READ,
    },
    async ({ id }) => json(await client.getPurchaseInvoice(id)),
  );

  server.registerTool(
    "get_open_purchase_invoices",
    {
      description:
        "Purchase invoices not fully paid (total_due > 0): supplier, due date, amount, approval status, plus open and overdue totals. Inspects the N newest invoices; rejected ones are listed separately.",
      inputSchema: {
        scan: z
          .number()
          .int()
          .min(1)
          .max(300)
          .optional()
          .default(40)
          .describe("How many of the newest invoices to inspect"),
      },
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
      inputSchema: {
        page: z.number().int().positive().optional(),
        modified_after: z.string().optional().describe("YYYY-MM-DD"),
      },
      annotations: READ,
    },
    async ({ page, modified_after }) =>
      json(await client.getPurchaseApprovalQueue({ page, modifiedAfter: modified_after })),
  );

  server.registerTool(
    "get_unbooked_purchase_invoices",
    {
      description: "Purchase invoices not yet booked (or prebooked) in accounting, with filters.",
      inputSchema: {
        show_prebooked: z.number().int().min(0).max(1).optional(),
        is_approved: z.number().int().min(0).max(1).optional(),
        modified_after: z.string().optional().describe("YYYY-MM-DD HH:MM:SS"),
        modified_before: z.string().optional(),
      },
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
      inputSchema: { id: z.number().int().positive() },
      annotations: READ,
    },
    async ({ id }) => json(await client.getPurchaseTags(id)),
  );

  server.registerTool(
    "get_suppliers",
    {
      description: "Suppliers, paginated, with optional created/modified date filters.",
      inputSchema: {
        page: z.number().int().positive().optional(),
        created_after: z.string().optional(),
        created_before: z.string().optional(),
        modified_after: z.string().optional(),
        modified_before: z.string().optional(),
      },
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
      inputSchema: { id: z.number().int().positive() },
      annotations: READ,
    },
    async ({ id }) => json(await client.getPurchaseFinvoice(id)),
  );

  server.registerTool(
    "get_purchase_attachment",
    {
      description:
        "Download a purchase invoice attachment (base64 + content type + filename). Attachment ids come from get_purchase_invoice → Attachments.",
      inputSchema: { invoice_id: z.number().int().positive(), attachment_id: z.number().int().positive() },
      annotations: READ,
    },
    async ({ invoice_id, attachment_id }) => json(await client.getPurchaseAttachment(invoice_id, attachment_id)),
  );

  server.registerTool(
    "approve_purchase_invoice",
    {
      description: "Approve a purchase invoice in the approval queue, with optional comment." + writeNote,
      inputSchema: {
        approval_id: z
          .number()
          .int()
          .positive()
          .describe("Approval id from the approval queue (PurchaseInvoiceApproval.id)"),
        comment: z.string().max(200).optional().describe("Max 200 characters"),
      },
      annotations: WRITE,
    },
    async ({ approval_id, comment }) => json(await client.approvePurchaseInvoice(approval_id, comment)),
  );

  server.registerTool(
    "reject_purchase_invoice",
    {
      description: "Reject a purchase invoice in the approval queue. A reason is mandatory." + writeNote,
      inputSchema: {
        approval_id: z.number().int().positive(),
        comment: z.string().min(1).describe("Reason for rejection"),
      },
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
      inputSchema: {
        id: z.number().int().positive(),
        tags_delivery_date: z.string().describe("YYYY-MM-DD"),
        tags: z
          .array(
            z.object({
              percent: z
                .number()
                .optional()
                .describe("Percentage of the gross sum being tagged (either percent or sum, not both)"),
              sum: z.number().optional().describe("Sum being tagged (either percent or sum, not both)"),
              account_code: z.string().optional(),
              vatcode_id: z.number().int().optional().describe("Purchase-type VAT code id from get_vatcodes"),
              description: z.string().optional(),
              dimensions: z
                .array(z.object({ dimension_type_id: z.number().int(), dimension_id: z.number().int() }))
                .optional(),
            }),
          )
          .min(1),
      },
      annotations: WRITE,
    },
    async ({ id, tags_delivery_date, tags }) => {
      tags.forEach((t, i) => {
        if ((t.percent === undefined) === (t.sum === undefined))
          throw new Error(`Tag ${i + 1}: give exactly one of percent or sum`);
      });
      return json(await client.createPurchaseTags(id, { tags_delivery_date, tags }));
    },
  );

  server.registerTool(
    "add_purchase_invoice",
    {
      description:
        "Create a purchase invoice (POST /purchases_api/add, form data). Remember to upload the PDF image with upload_purchase_attachment. Either bank_reference or bank_message is required." +
        writeNote,
      inputSchema: {
        purchase_invoice_type_id: z.number().int().describe("1 = invoice, 2 = credit invoice"),
        purchase_supplier_id: z
          .string()
          .optional()
          .describe("Supplier id; if empty a new supplier is created (non-EU suppliers must exist beforehand)"),
        supplier_name: z.string(),
        supplier_vat_number: z.string().optional(),
        supplier_business_id: z.string().optional().describe("Y-tunnus"),
        supplier_country: z.string().optional().describe("ISO 3166 alpha-2, default FI"),
        invoice_number: z.string().optional(),
        credited_invoice_no: z.string().optional().describe("Credited invoice number, if credit invoice"),
        invoice_date: z.string().describe("YYYY-MM-DD"),
        due_date: z.string().describe("YYYY-MM-DD"),
        discount_date1: z.string().optional().describe("YYYY-MM-DD"),
        discount_percent1: z.number().optional(),
        discount_sum1: z.number().optional(),
        entry_date: z.string().optional().describe("YYYY-MM-DD"),
        bank_account: z.string().describe("IBAN"),
        bank_bic: z.string().describe("BIC/SWIFT"),
        bank_reference: z.string().optional(),
        bank_message: z.string().optional(),
        total_net: z.number().optional().describe("Max 2 decimals"),
        total_gross: z.number().describe("Max 2 decimals"),
        currency: z.string().optional().describe("ISO 4217, default EUR"),
        order_number: z.string().optional(),
        your_reference: z.string().optional(),
        our_reference: z.string().optional(),
        terms_of_payment: z.string().optional(),
        payable_account_code: z.number().optional().describe("e.g. 2780"),
      },
      annotations: WRITE,
    },
    async (fields) => {
      if (!fields.bank_reference && !fields.bank_message)
        throw new Error("Either bank_reference or bank_message is required");
      return json(await client.addPurchaseInvoice(fields));
    },
  );

  server.registerTool(
    "upload_purchase_attachment",
    {
      description: "Attach a PDF to a purchase invoice." + writeNote,
      inputSchema: { id: z.number().int().positive(), ...fileArgs },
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
      inputSchema: {
        purchase_invoice_id: z.number().int().positive(),
        sum: z.number(),
        payment_date: z.string().describe("YYYY-MM-DD"),
        description: z.string().optional(),
        account_code: z.string().optional(),
      },
      annotations: WRITE,
    },
    async (args) => json(await client.addPurchasePayment(args)),
  );
};
