/** customer_api: the customer register. */
import { z } from "zod";
import { type RegisterTools, READ, WRITE, json, input, writeNoteFor } from "./shared.js";
import {
  ADDRESSED_METHODS,
  accountCode,
  countryCode,
  customerNo,
  deliveryMethod,
  einvoiceAddress,
  einvoiceOperator,
  email,
  id,
  identifier,
  intCode,
  isoDate,
  issue,
  line,
  phone,
  postalCode,
  requiredLine,
  text,
  MAX_LIST_ITEMS,
} from "../validation.js";

/** With delivery by email the e-invoice address field carries the email address, so it must be one. */
const checkDelivery = (
  v: { sales_invoice_delivery_method?: string; einvoice_address?: string },
  ctx: z.RefinementCtx,
) => {
  if (
    v.sales_invoice_delivery_method === "email" &&
    v.einvoice_address !== undefined &&
    !email.safeParse(v.einvoice_address).success
  ) {
    issue(ctx, ["einvoice_address"], "must be an email address when the delivery method is email");
  }
};

export const registerCustomersTools: RegisterTools = (server, client) => {
  const writeNote = writeNoteFor(client);

  server.registerTool(
    "get_customers",
    {
      description:
        "All customers (optionally only those modified after a date): customer_no, name, address, business id, VAT number, delivery method, e-invoice address.",
      inputSchema: input({ modified_after: isoDate.optional().describe("YYYY-MM-DD") }),
      annotations: READ,
    },
    async ({ modified_after }) => json(await client.getCustomers(modified_after)),
  );

  server.registerTool(
    "get_customer",
    {
      description: "One customer by internal id.",
      inputSchema: input({ id }),
      annotations: READ,
    },
    async ({ id }) => json(await client.getCustomer(id)),
  );

  server.registerTool(
    "get_customer_by_number",
    {
      description: "One customer by customer number (e.g. 'F0001').",
      inputSchema: input({ customer_no: customerNo }),
      annotations: READ,
    },
    async ({ customer_no }) => json(await client.getCustomerByNumber(customer_no)),
  );

  const customerCommon = {
    name2: line().optional(),
    description: text().optional(),
    email: email.optional(),
    phone: phone.optional(),
    fax: phone.optional(),
    website: line().optional(),
    business_id: identifier(20).optional().describe("Y-tunnus, e.g. 1234567-8"),
    vat_number: identifier(20).optional().describe("e.g. FI12345678"),
    sales_invoice_delivery_method: deliveryMethod.optional(),
    einvoice_address: einvoiceAddress
      .optional()
      .describe("E-invoice address, or email address when delivery method is email"),
    einvoice_operator_id: einvoiceOperator.optional().describe("Operator id, e.g. OKOYFIHH"),
    customer_group_ids: z.array(id).min(1).max(MAX_LIST_ITEMS).optional(),
    locale_id: intCode([1, 2, 4]).optional().describe("1 FI, 2 EN, 4 SV (dominates over locale_code)"),
    locale_code: z.enum(["FI", "EN", "SV"]).optional(),
  };

  server.registerTool(
    "add_customer",
    {
      description:
        "Create a customer (POST /customer_api/add, form data). customer_no is generated if omitted." + writeNote,
      inputSchema: input({
        customer_no: customerNo.optional(),
        name: requiredLine(),
        address: requiredLine(),
        postalcode: postalCode,
        city: requiredLine(),
        country_id: countryCode.describe("ISO 3166-1 alpha-2, e.g. FI"),
        identity_number: identifier(20).optional().describe("Consumer customer's personal id"),
        account_type_id: intCode([1, 2]).optional().describe("1 company, 2 consumer"),
        contact_person: line().optional(),
        account_code: accountCode.optional().describe("Receivables account, e.g. 1703"),
        ...customerCommon,
      }).superRefine((v, ctx) => {
        checkDelivery(v, ctx);
        if (
          v.sales_invoice_delivery_method !== undefined &&
          ADDRESSED_METHODS.has(v.sales_invoice_delivery_method) &&
          v.einvoice_address === undefined
        ) {
          issue(ctx, ["einvoice_address"], `is required for delivery method ${v.sales_invoice_delivery_method}`);
        }
      }),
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
      inputSchema: input({
        customer_no: customerNo,
        name: requiredLine().optional(),
        address: requiredLine().optional(),
        postalcode: postalCode.optional(),
        city: requiredLine().optional(),
        country_id: countryCode.optional().describe("ISO 3166-1 alpha-2"),
        ...customerCommon,
      }).superRefine((v, ctx) => {
        checkDelivery(v, ctx);
        if (Object.keys(v).length < 2) issue(ctx, [], "give at least one field to change");
      }),
      annotations: WRITE,
    },
    async ({ customer_no, ...fields }) => json(await client.updateCustomer(customer_no, fields)),
  );
};
