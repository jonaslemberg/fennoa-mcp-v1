/** customer_api: the customer register. */
import { z } from "zod";
import { type RegisterTools, READ, WRITE, json, writeNoteFor } from "./shared.js";

export const registerCustomersTools: RegisterTools = (server, client) => {
  const writeNote = writeNoteFor(client);

  server.registerTool(
    "get_customers",
    {
      description:
        "All customers (optionally only those modified after a date): customer_no, name, address, business id, VAT number, delivery method, e-invoice address.",
      inputSchema: { modified_after: z.string().optional().describe("YYYY-MM-DD") },
      annotations: READ,
    },
    async ({ modified_after }) => json(await client.getCustomers(modified_after)),
  );

  server.registerTool(
    "get_customer",
    {
      description: "One customer by internal id.",
      inputSchema: { id: z.number().int().positive() },
      annotations: READ,
    },
    async ({ id }) => json(await client.getCustomer(id)),
  );

  server.registerTool(
    "get_customer_by_number",
    {
      description: "One customer by customer number (e.g. 'F0001').",
      inputSchema: { customer_no: z.string().min(1) },
      annotations: READ,
    },
    async ({ customer_no }) => json(await client.getCustomerByNumber(customer_no)),
  );

  const customerCommon = {
    name2: z.string().optional(),
    description: z.string().optional(),
    email: z.string().optional(),
    phone: z.string().optional(),
    fax: z.string().optional(),
    website: z.string().optional(),
    business_id: z.string().optional().describe("Y-tunnus, e.g. 1234567-8"),
    vat_number: z.string().optional().describe("e.g. FI12345678"),
    sales_invoice_delivery_method: z
      .string()
      .optional()
      .describe("email, finvoice, postal, consumerfinvoice, consumerdirect, manual"),
    einvoice_address: z
      .string()
      .optional()
      .describe("E-invoice address, or email address when delivery method is email"),
    einvoice_operator_id: z.string().optional().describe("Operator id, e.g. OKOYFIHH"),
    customer_group_ids: z.array(z.number().int()).optional(),
    locale_id: z.number().int().optional().describe("1 FI, 2 EN, 4 SV (dominates over locale_code)"),
    locale_code: z.string().optional().describe("FI, EN, SV"),
  };

  server.registerTool(
    "add_customer",
    {
      description:
        "Create a customer (POST /customer_api/add, form data). customer_no is generated if omitted." + writeNote,
      inputSchema: {
        customer_no: z.string().optional(),
        name: z.string(),
        address: z.string(),
        postalcode: z.string(),
        city: z.string(),
        country_id: z.string().describe("ISO 3166-1 alpha-2, e.g. FI"),
        identity_number: z.string().optional().describe("Consumer customer's personal id"),
        account_type_id: z.number().int().optional().describe("1 company, 2 consumer"),
        contact_person: z.string().optional(),
        account_code: z.string().optional().describe("Receivables account, e.g. 1703"),
        ...customerCommon,
      },
      annotations: WRITE,
    },
    async (fields) => json(await client.addCustomer(fields)),
  );

  server.registerTool(
    "update_customer",
    {
      description:
        "Update a customer by customer number (PUT /customer_api/<customer_no>, JSON). Send only the fields to change." +
        writeNote,
      inputSchema: {
        customer_no: z.string().min(1),
        name: z.string().optional(),
        address: z.string().optional(),
        postalcode: z.string().optional(),
        city: z.string().optional(),
        country_id: z.string().optional().describe("ISO 3166-1 alpha-2"),
        ...customerCommon,
      },
      annotations: WRITE,
    },
    async ({ customer_no, ...fields }) => json(await client.updateCustomer(customer_no, fields)),
  );
};
