/** sales_api: sales invoices, delivery and payments. */
import { z } from "zod";
import { type RegisterTools, READ, WRITE, json, input, decodeFile, writeNoteFor } from "./shared.js";
import {
  ADDRESSED_METHODS,
  MAX_ROWS,
  accountCode,
  bankReference,
  checkDateOrder,
  checkFile,
  countryCode,
  currencyCode,
  customerNo,
  deliveryMethod,
  dimensionCode,
  einvoiceAddress,
  einvoiceOperator,
  email,
  fileArgs,
  finvoiceXml,
  flag,
  id,
  identifier,
  intCode,
  invoiceNo,
  isoDate,
  issue,
  line,
  money,
  percent,
  phone,
  postalCode,
  quantity,
  requiredLine,
  text,
} from "../validation.js";

/** Addressed delivery needs an address, and delivery by email needs it to be an email address. */
const checkDeliveryAddress = (
  v: { delivery_method?: string; einvoice_address?: string },
  ctx: z.RefinementCtx,
  required: boolean,
) => {
  if (v.delivery_method === undefined || !ADDRESSED_METHODS.has(v.delivery_method)) return;
  if (v.einvoice_address === undefined) {
    if (required) issue(ctx, ["einvoice_address"], `is required for delivery method ${v.delivery_method}`);
  } else if (v.delivery_method === "email" && !email.safeParse(v.einvoice_address).success) {
    issue(ctx, ["einvoice_address"], "must be an email address when the delivery method is email");
  }
};

export const registerSalesTools: RegisterTools = (server, client) => {
  const writeNote = writeNoteFor(client);

  server.registerTool(
    "get_sales_invoices",
    {
      description: "Paginated list of sales invoices (myyntilaskut).",
      inputSchema: input({ page: id.optional().default(1) }),
      annotations: READ,
    },
    async ({ page }) => json(await client.getSalesInvoiceList(page)),
  );

  server.registerTool(
    "get_sales_invoice",
    {
      description:
        "One sales invoice in full: customer, totals (net/VAT/gross), total_paid/total_due, rows with VAT percent, deliveries, payments. Ledger rows link here via links[].id.",
      inputSchema: input({ id }),
      annotations: READ,
    },
    async ({ id }) => json(await client.getSalesInvoice(id)),
  );

  server.registerTool(
    "get_sales_invoice_by_number",
    {
      description: "Sales invoice by its invoice number (the number the customer sees, e.g. 1001).",
      inputSchema: input({ invoice_no: invoiceNo }),
      annotations: READ,
    },
    async ({ invoice_no }) => json(await client.getSalesInvoiceByNumber(invoice_no)),
  );

  server.registerTool(
    "get_sales_delivery_errors",
    {
      description: "Sales invoices whose delivery (e-invoice, email, print) failed, with the error message.",
      inputSchema: input({}),
      annotations: READ,
    },
    async () => json(await client.getSalesDeliveryErrors()),
  );

  server.registerTool(
    "get_sales_payments",
    {
      description: "Payments received on sales invoices within a date range, each linked to its invoice.",
      inputSchema: input({
        from_date: isoDate.describe("YYYY-MM-DD"),
        to_date: isoDate.describe("YYYY-MM-DD"),
        created_after: isoDate.optional().describe("Only payments recorded after this date, YYYY-MM-DD"),
      }).superRefine((v, ctx) => checkDateOrder(v.from_date, v.to_date, "to_date", ctx)),
      annotations: READ,
    },
    async ({ from_date, to_date, created_after }) =>
      json(await client.getSalesPayments(from_date, to_date, created_after)),
  );

  server.registerTool(
    "get_sales_invoice_pdf",
    {
      description: "Sales invoice as PDF (base64 + filename).",
      inputSchema: input({ id }),
      annotations: READ,
    },
    async ({ id }) => json(await client.getSalesInvoicePdf(id)),
  );

  server.registerTool(
    "add_sales_invoice",
    {
      description:
        "Create a sales invoice as a draft (POST /sales_api/add, form data). Fennoa calculates all sums: row net = price × quantity × (1 − discount/100). Credit invoices use negative quantities. Approve with approve_sales_invoice, then send_sales_invoice." +
        writeNote,
      inputSchema: input({
        customer_no: customerNo.optional(),
        account_type_id: intCode([1, 2]).optional().describe("1 = company (default), 2 = consumer"),
        name: requiredLine(),
        name2: line().optional(),
        address: requiredLine(),
        postalcode: postalCode,
        city: requiredLine(),
        country: countryCode.describe("ISO 3166-1 alpha-2 country code, e.g. FI"),
        phone: phone.optional(),
        email: email.optional(),
        sales_invoice_taxclass_id: intCode([1, 2, 3, 4, 5, 6, 7, 8, 9])
          .optional()
          .describe(
            "1 domestic (default), 2 EU services, 3 EU goods, 4 construction, 5 scrap metal, 6 outside EU, 7 domestic VAT-free, 8 triangulation, 9 domestic VAT-free no liability",
          ),
        invoice_type_id: intCode([1, 2, 3]).optional().describe("1 debit (default), 2 credit, 3 cash"),
        vat_number: identifier(20).optional(),
        currency: currencyCode.optional().describe("ISO 4217"),
        invoice_date: isoDate.describe("YYYY-MM-DD"),
        due_date: isoDate.describe("YYYY-MM-DD"),
        shipping_date: isoDate.optional().describe("YYYY-MM-DD"),
        cash_discount_date: isoDate.optional().describe("YYYY-MM-DD"),
        cash_discount_percent: percent.optional(),
        banking_reference: bankReference.optional().describe("If omitted Fennoa calculates it"),
        locale: z.enum(["fi", "sv", "en"]).optional(),
        our_reference: line().optional(),
        your_reference: line().optional(),
        contact_person: line().optional(),
        penal_interest: percent.optional(),
        notes_before: text(500).optional().describe("Max 500 characters"),
        delivery_method: deliveryMethod
          .optional()
          .describe("postal (default); email, finvoice, consumerfinvoice and consumerdirect need einvoice_address"),
        einvoice_address: einvoiceAddress.optional(),
        einvoice_operator: einvoiceOperator
          .optional()
          .describe("Operator id; 'Peppol' for the Peppol network; omit for email"),
        shipping_name: requiredLine().optional().describe("Required if any other shipping_ field is given"),
        shipping_name2: line().optional(),
        shipping_address: line().optional(),
        shipping_postalcode: postalCode.optional(),
        shipping_city: line().optional(),
        shipping_country: countryCode.optional(),
        delivery_period_start: isoDate.optional().describe("YYYY-MM-DD"),
        delivery_period_end: isoDate.optional().describe("YYYY-MM-DD"),
        credited_invoice_no: id.optional(),
        proposed_invoice_number: id.min(100).optional().describe("Minimum 100"),
        notes_internal: text().optional(),
        sales_factoring_partner_id: z.number().int().min(0).max(2_147_483_647).optional(),
        order_identifier: line().optional(),
        agreement_identifier: line().optional(),
        waybill_identifier: line().optional(),
        delivery_note_identifier: line().optional(),
        delivery_terms: line().optional(),
        delivery_method_text: line().optional(),
        notes_fixed_width: z
          .union([text(8000), z.array(text(8000)).min(1).max(MAX_ROWS)])
          .optional()
          .describe("Specification details, max 8000 characters in total"),
        include_vat: flag.optional().describe("1 = prices given incl. VAT"),
        sales_invoice_series_id: id.optional(),
        auxiliary_name_id: id.optional(),
        sales_pricelist_id: id.optional(),
        row: z
          .array(
            z
              .strictObject({
                product_no: identifier(40).optional(),
                name: line().optional(),
                description: text().optional().describe("For a text-only row send description alone"),
                price: quantity.optional(),
                quantity: quantity.optional(),
                unit: line(20).optional(),
                vatpercent: percent.optional().describe("0, 10, 13.5, 14, 24, 25.5"),
                account_code: accountCode.optional().describe("Works only with product_no"),
                discount_percent: percent.optional(),
                dim: z
                  .record(z.string().regex(/^dim\d{1,3}$/, "must be dim<type id>, e.g. dim1"), dimensionCode)
                  .optional()
                  .describe('Dimensions keyed by type, e.g. {"dim1": "1000"}'),
              })
              .refine((r) => Object.keys(r).length > 0, "a row needs at least one field")
              .refine((r) => r.account_code === undefined || r.product_no !== undefined, {
                path: ["account_code"],
                message: "works only on rows with product_no",
              }),
          )
          .min(1)
          .max(MAX_ROWS)
          .describe("Invoice rows; sent as row[1][...], row[2][...]"),
      }).superRefine((v, ctx) => {
        checkDeliveryAddress(v, ctx, true);
        checkDateOrder(v.delivery_period_start, v.delivery_period_end, "delivery_period_end", ctx);
        const shipping = [
          v.shipping_name2,
          v.shipping_address,
          v.shipping_postalcode,
          v.shipping_city,
          v.shipping_country,
        ];
        if (v.shipping_name === undefined && shipping.some((f) => f !== undefined))
          issue(ctx, ["shipping_name"], "is required when any other shipping_ field is given");
        if (Array.isArray(v.notes_fixed_width) && v.notes_fixed_width.join("").length > 8000)
          issue(ctx, ["notes_fixed_width"], "is limited to 8000 characters in total");
        if (v.credited_invoice_no !== undefined && v.invoice_type_id !== 2)
          issue(ctx, ["credited_invoice_no"], "is only for credit invoices (invoice_type_id 2)");
      }),
      annotations: WRITE,
    },
    async (fields) => json(await client.addSalesInvoice(fields)),
  );

  server.registerTool(
    "add_sales_invoice_finvoice",
    {
      description: "Create a sales invoice from Finvoice XML (invoice number must be numeric and > 100)." + writeNote,
      inputSchema: input({ finvoice_xml: finvoiceXml }),
      annotations: WRITE,
    },
    async ({ finvoice_xml }) => json(await client.addSalesInvoiceFromFinvoice(finvoice_xml)),
  );

  server.registerTool(
    "add_sales_payment",
    {
      description: "Record a payment against a sales invoice." + writeNote,
      inputSchema: input({
        invoice_no: invoiceNo,
        payment_date: isoDate.describe("YYYY-MM-DD"),
        sum: money.describe("Max 2 decimals"),
        payment_type: id.describe(
          "Fennoa payment type id. Defaults: 2 cash, 3 clearing account, 4 bank card receivables, 5 credit card receivables, 6 prepayment",
        ),
        is_factoring: flag.default(0),
        description: line(1000).optional(),
      }),
      annotations: WRITE,
    },
    async (args) => json(await client.addSalesPayment(args)),
  );

  server.registerTool(
    "approve_sales_invoice",
    {
      description:
        "Approve a draft sales invoice: reserves the invoice number and creates the accounting statement." + writeNote,
      inputSchema: input({ id }),
      annotations: WRITE,
    },
    async ({ id }) => json(await client.approveSalesInvoice(id)),
  );

  server.registerTool(
    "send_sales_invoice",
    {
      description:
        "Send an approved sales invoice to the customer; optionally override delivery method and address." + writeNote,
      inputSchema: input({
        id,
        delivery_method: deliveryMethod
          .optional()
          .describe(
            "If omitted, the invoice's own delivery data is used, and none of the fields below may be given. 'manual' sends nothing but clears a delivery error.",
          ),
        address: requiredLine().optional().describe("Postal method only"),
        postalcode: postalCode.optional().describe("Postal method only"),
        city: requiredLine().optional().describe("Postal method only"),
        country: countryCode.optional().describe("Postal method only"),
        einvoice_address: einvoiceAddress
          .optional()
          .describe("Email address for 'email', e-invoice address for 'finvoice'"),
        einvoice_operator_address: einvoiceOperator
          .optional()
          .describe("Operator, finvoice/consumerfinvoice only, e.g. OKOYFIHH"),
      }).superRefine((v, ctx) => {
        // Fennoa silently ignores overrides it cannot apply; refusing them here keeps an invoice
        // from going to the stored address when the caller believed it had changed it.
        const { id: _id, delivery_method, ...overrides } = v;
        const given = Object.keys(overrides);
        const postal = ["address", "postalcode", "city", "country"];
        if (delivery_method === undefined) {
          if (given.length > 0) issue(ctx, [given[0]], "has no effect without delivery_method");
          return;
        }
        for (const field of given) {
          const fits =
            delivery_method === "postal"
              ? postal.includes(field)
              : delivery_method === "email"
                ? field === "einvoice_address"
                : delivery_method !== "manual" && !postal.includes(field);
          if (!fits) issue(ctx, [field], `does not apply to delivery method ${delivery_method}`);
        }
        checkDeliveryAddress(v, ctx, false);
      }),
      annotations: WRITE,
    },
    async ({ id, ...delivery }) => json(await client.sendSalesInvoice(id, delivery)),
  );

  server.registerTool(
    "update_sales_invoice_due_date",
    {
      description: "Change the due date of a sent, unpaid sales invoice (resets reminder count)." + writeNote,
      inputSchema: input({ id, due_date: isoDate.describe("YYYY-MM-DD") }),
      annotations: WRITE,
    },
    async ({ id, due_date }) => json(await client.updateSalesInvoiceDueDate(id, due_date)),
  );

  server.registerTool(
    "upload_sales_attachment",
    {
      description: "Attach a PDF to a sales invoice." + writeNote,
      inputSchema: input({ id, ...fileArgs(["application/pdf"]) }).superRefine(checkFile),
      annotations: WRITE,
    },
    async ({ id, file_base64, filename, mime_type }) =>
      json(await client.uploadSalesAttachment(id, decodeFile(file_base64), filename, mime_type)),
  );
};
