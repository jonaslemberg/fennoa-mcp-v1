/** sales_api: sales invoices, delivery and payments. */
import { z } from "zod";
import { type RegisterTools, READ, WRITE, json, fileArgs, decodeFile, writeNoteFor } from "./shared.js";

export const registerSalesTools: RegisterTools = (server, client) => {
  const writeNote = writeNoteFor(client);

  server.registerTool(
    "get_sales_invoices",
    {
      description: "Paginated list of sales invoices (myyntilaskut).",
      inputSchema: { page: z.number().int().positive().optional().default(1) },
      annotations: READ,
    },
    async ({ page }) => json(await client.getSalesInvoiceList(page)),
  );

  server.registerTool(
    "get_sales_invoice",
    {
      description:
        "One sales invoice in full: customer, totals (net/VAT/gross), total_paid/total_due, rows with VAT percent, deliveries, payments. Ledger rows link here via links[].id.",
      inputSchema: { id: z.number().int().positive() },
      annotations: READ,
    },
    async ({ id }) => json(await client.getSalesInvoice(id)),
  );

  server.registerTool(
    "get_sales_invoice_by_number",
    {
      description: "Sales invoice by its invoice number (the number the customer sees, e.g. 1001).",
      inputSchema: { invoice_no: z.union([z.number().int(), z.string().min(1)]) },
      annotations: READ,
    },
    async ({ invoice_no }) => json(await client.getSalesInvoiceByNumber(invoice_no)),
  );

  server.registerTool(
    "get_sales_delivery_errors",
    {
      description: "Sales invoices whose delivery (e-invoice, email, print) failed, with the error message.",
      inputSchema: {},
      annotations: READ,
    },
    async () => json(await client.getSalesDeliveryErrors()),
  );

  server.registerTool(
    "get_sales_payments",
    {
      description: "Payments received on sales invoices within a date range, each linked to its invoice.",
      inputSchema: {
        from_date: z.string().describe("YYYY-MM-DD"),
        to_date: z.string().describe("YYYY-MM-DD"),
        created_after: z.string().optional().describe("Only payments recorded after this date, YYYY-MM-DD"),
      },
      annotations: READ,
    },
    async ({ from_date, to_date, created_after }) =>
      json(await client.getSalesPayments(from_date, to_date, created_after)),
  );

  server.registerTool(
    "get_sales_invoice_pdf",
    {
      description: "Sales invoice as PDF (base64 + filename).",
      inputSchema: { id: z.number().int().positive() },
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
      inputSchema: {
        customer_no: z.string().optional(),
        account_type_id: z.number().int().optional().describe("1 = company (default), 2 = consumer"),
        name: z.string(),
        name2: z.string().optional(),
        address: z.string(),
        postalcode: z.string(),
        city: z.string(),
        country: z.string().describe("Country code, e.g. FI"),
        phone: z.string().optional(),
        email: z.string().optional(),
        sales_invoice_taxclass_id: z
          .number()
          .int()
          .optional()
          .describe(
            "1 domestic (default), 2 EU services, 3 EU goods, 4 construction, 5 scrap metal, 6 outside EU, 7 domestic VAT-free, 8 triangulation, 9 domestic VAT-free no liability",
          ),
        invoice_type_id: z.number().int().optional().describe("1 debit (default), 2 credit, 3 cash"),
        vat_number: z.string().optional(),
        currency: z.string().optional().describe("ISO 4217"),
        invoice_date: z.string().describe("YYYY-MM-DD"),
        due_date: z.string().describe("YYYY-MM-DD"),
        shipping_date: z.string().optional(),
        cash_discount_date: z.string().optional(),
        cash_discount_percent: z.number().optional(),
        banking_reference: z.string().optional().describe("If omitted Fennoa calculates it"),
        locale: z.string().optional().describe("fi, sv, en"),
        our_reference: z.string().optional(),
        your_reference: z.string().optional(),
        contact_person: z.string().optional(),
        penal_interest: z.number().optional(),
        notes_before: z.string().max(500).optional(),
        delivery_method: z
          .string()
          .optional()
          .describe(
            "postal (default), manual, email, finvoice, consumerfinvoice, consumerdirect; email/finvoice need einvoice_address",
          ),
        einvoice_address: z.string().optional(),
        einvoice_operator: z
          .string()
          .optional()
          .describe("Operator id; 'Peppol' for the Peppol network; empty for email"),
        shipping_name: z.string().optional(),
        shipping_name2: z.string().optional(),
        shipping_address: z.string().optional(),
        shipping_postalcode: z.string().optional(),
        shipping_city: z.string().optional(),
        shipping_country: z.string().optional(),
        delivery_period_start: z.string().optional(),
        delivery_period_end: z.string().optional(),
        credited_invoice_no: z.number().int().optional(),
        proposed_invoice_number: z.number().int().min(100).optional(),
        notes_internal: z.string().optional(),
        sales_factoring_partner_id: z.number().int().optional(),
        order_identifier: z.string().optional(),
        agreement_identifier: z.string().optional(),
        waybill_identifier: z.string().optional(),
        delivery_note_identifier: z.string().optional(),
        delivery_terms: z.string().optional(),
        delivery_method_text: z.string().optional(),
        notes_fixed_width: z
          .union([z.string(), z.array(z.string())])
          .optional()
          .describe("Specification details, max 8000 characters"),
        include_vat: z.number().int().min(0).max(1).optional().describe("1 = prices given incl. VAT"),
        sales_invoice_series_id: z.number().int().optional(),
        auxiliary_name_id: z.number().int().optional(),
        sales_pricelist_id: z.number().int().optional(),
        row: z
          .array(
            z.object({
              product_no: z.string().optional(),
              name: z.string().optional(),
              description: z.string().optional().describe("For a text-only row send description alone"),
              price: z.number().optional(),
              quantity: z.number().optional(),
              unit: z.string().optional(),
              vatpercent: z.number().optional().describe("0, 10, 13.5, 14, 24, 25.5"),
              account_code: z.string().optional().describe("Works only with product_no"),
              discount_percent: z.number().optional(),
              dim: z
                .record(z.string(), z.string())
                .optional()
                .describe('Dimensions keyed by type, e.g. {"dim1": "1000"}'),
            }),
          )
          .min(1)
          .describe("Invoice rows; sent as row[1][...], row[2][...]"),
      },
      annotations: WRITE,
    },
    async (fields) => json(await client.addSalesInvoice(fields)),
  );

  server.registerTool(
    "add_sales_invoice_finvoice",
    {
      description: "Create a sales invoice from Finvoice XML (invoice number must be numeric and > 100)." + writeNote,
      inputSchema: { finvoice_xml: z.string() },
      annotations: WRITE,
    },
    async ({ finvoice_xml }) => json(await client.addSalesInvoiceFromFinvoice(finvoice_xml)),
  );

  server.registerTool(
    "add_sales_payment",
    {
      description: "Record a payment against a sales invoice." + writeNote,
      inputSchema: {
        invoice_no: z.union([z.number().int(), z.string().min(1)]),
        payment_date: z.string().describe("YYYY-MM-DD"),
        sum: z.number(),
        payment_type: z.union([z.string(), z.number()]).describe("Fennoa payment type"),
        is_factoring: z.number().int().min(0).max(1).default(0),
        description: z.string().optional(),
      },
      annotations: WRITE,
    },
    async (args) => json(await client.addSalesPayment(args)),
  );

  server.registerTool(
    "approve_sales_invoice",
    {
      description:
        "Approve a draft sales invoice: reserves the invoice number and creates the accounting statement." + writeNote,
      inputSchema: { id: z.number().int().positive() },
      annotations: WRITE,
    },
    async ({ id }) => json(await client.approveSalesInvoice(id)),
  );

  server.registerTool(
    "send_sales_invoice",
    {
      description:
        "Send an approved sales invoice to the customer; optionally override delivery method and address." + writeNote,
      inputSchema: {
        id: z.number().int().positive(),
        delivery_method: z
          .string()
          .optional()
          .describe(
            "finvoice, email, postal, consumerfinvoice, consumerdirect, manual. If omitted, the invoice's own delivery data is used and nothing else below is applied.",
          ),
        address: z.string().optional().describe("Postal method only"),
        postalcode: z.string().optional().describe("Postal method only"),
        city: z.string().optional().describe("Postal method only"),
        country: z.string().optional().describe("Postal method only"),
        einvoice_address: z.string().optional().describe("Email address for 'email', e-invoice address for 'finvoice'"),
        einvoice_operator_address: z
          .string()
          .optional()
          .describe("Operator, finvoice/consumerfinvoice only, e.g. OKOYFIHH"),
      },
      annotations: WRITE,
    },
    async ({ id, ...delivery }) => json(await client.sendSalesInvoice(id, delivery)),
  );

  server.registerTool(
    "update_sales_invoice_due_date",
    {
      description: "Change the due date of a sent, unpaid sales invoice (resets reminder count)." + writeNote,
      inputSchema: { id: z.number().int().positive(), due_date: z.string().describe("YYYY-MM-DD") },
      annotations: WRITE,
    },
    async ({ id, due_date }) => json(await client.updateSalesInvoiceDueDate(id, due_date)),
  );

  server.registerTool(
    "upload_sales_attachment",
    {
      description: "Attach a PDF to a sales invoice." + writeNote,
      inputSchema: { id: z.number().int().positive(), ...fileArgs },
      annotations: WRITE,
    },
    async ({ id, file_base64, filename, mime_type }) =>
      json(await client.uploadSalesAttachment(id, decodeFile(file_base64), filename, mime_type)),
  );
};
