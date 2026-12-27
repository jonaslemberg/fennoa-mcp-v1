// The validators on their own: what each accepts and refuses.
import { test } from "node:test";
import assert from "node:assert/strict";
import { z } from "zod";
import * as v from "../dist/validation.js";

const accepts = (schema, values) => {
  for (const value of values)
    assert.equal(schema.safeParse(value).success, true, `should accept ${JSON.stringify(value)}`);
};
const rejects = (schema, values) => {
  for (const value of values)
    assert.equal(schema.safeParse(value).success, false, `should refuse ${JSON.stringify(value)}`);
};

test("dates must be real calendar dates written YYYY-MM-DD", () => {
  accepts(v.isoDate, ["2026-12-27", "2024-02-29", "1900-01-01", "2100-12-31"]);
  rejects(v.isoDate, [
    "2026-02-29",
    "2026-13-01",
    "2026-00-10",
    "2026-1-1",
    "27.12.2026",
    "2026-12-27T10:00",
    "",
    "1899-12-31",
    "2101-01-01",
    20261227,
    null,
  ]);
});

test("date-times allow an optional time with T or a space", () => {
  accepts(v.isoDateTime, ["2026-12-27", "2026-12-27T10:00", "2026-12-27T10:00:59", "2026-12-27 23:59:59"]);
  rejects(v.isoDateTime, [
    "2026-12-27T24:00",
    "2026-12-27T10:60",
    "2026-12-27T10:00:60",
    "2026-02-30T10:00",
    "2026-12-27T10",
    "2026-12-27T10:00:00Z",
    "tomorrow",
  ]);
});

test("text fields refuse control characters, broken Unicode, padding and overlong values", () => {
  accepts(v.line(), ["", "Riverhill Oy – ääkköset & merkit: /?#%", "x".repeat(255)]);
  rejects(v.line(), ["a\nb", "a\tb", "a\u0000b", "a\u2028b", "a\u0085b", " a", "a ", "\ud800", "x".repeat(256), 5]);
  accepts(v.text(), ["rivi 1\nrivi 2\ttab\r\nrivi 3", "x".repeat(1000)]);
  rejects(v.text(), ["a\u0000b", "a\u001bb", "x".repeat(1001)]);
  accepts(v.line(3), ["abc"]);
  rejects(v.line(3), ["abcd"]);
  rejects(v.requiredLine(), [""]);
  accepts(v.requiredLine(2), ["ab"]);
});

test("amounts are finite, bounded and limited in decimals", () => {
  accepts(v.money, [0, 1, -1, 0.1, 100.55, 1234567.89, -999999999.99, 999999999.99, 0.07, 1.15]);
  rejects(v.money, [0.001, 100.555, 1e12, -1e12, NaN, Infinity, "1", null]);
  accepts(v.nonNegativeMoney, [0, 5.5]);
  rejects(v.nonNegativeMoney, [-0.01]);
  accepts(v.positiveMoney, [0.01]);
  rejects(v.positiveMoney, [0]);
  accepts(v.percent, [0, 13.5, 25.5, 100]);
  rejects(v.percent, [-1, 100.1, 1.23456]);
  accepts(v.quantity, [-2, 0.000001, 12.5]);
  rejects(v.quantity, [0.0000001]);
  assert.equal(v.hasMaxDecimals(292041.07, 2), true);
  assert.equal(v.hasMaxDecimals(0.1 + 0.2, 2), false);
});

test("ids, flags and integer codes", () => {
  accepts(v.id, [1, 2147483647]);
  rejects(v.id, [0, -1, 1.5, 2147483648, "1", NaN]);
  accepts(v.flag, [0, 1]);
  rejects(v.flag, [2, true, "1"]);
  accepts(v.intCode([1, 2, 4]), [1, 2, 4]);
  rejects(v.intCode([1, 2, 4]), [3, 0, "1"]);
  accepts(v.accountNumber, [1910, 199999]);
  rejects(v.accountNumber, [0, 19.1]);
});

test("codes and lists carry only what Fennoa's URL syntax expects", () => {
  accepts(v.accountCode, ["1910", "199999", "0"]);
  rejects(v.accountCode, ["", "19 10", "19a", "12345678901"]);
  accepts(v.accountList, ["1900", "1900,1910,1920"]);
  rejects(v.accountList, ["", "1900,", ",1900", "1900, 1910", "1900/1910", Array(201).fill("1").join(",")]);
  accepts(v.idList, ["20,21", Array(200).fill("1").join(",")]);
  rejects(v.idList, ["20;21", Array(201).fill("1").join(",")]);
  accepts(v.dimensionCode, ["100", "ABC", "Projekti A", "a.b_c-d", "Ä1"]);
  rejects(v.dimensionCode, ["", " a", "a/b", "a:b", "a,b", "x".repeat(51)]);
  accepts(v.dimensionFilter, ["dim1:100", "dim1:100/dim2:200", "dim12:Projekti A"]);
  rejects(v.dimensionFilter, [
    "100",
    "dim:100",
    "dim1:",
    "dim1:100/",
    "dim1:100/..",
    "dim1:100?x",
    "accounts:1900",
    `dim1:${"x".repeat(400)}`,
  ]);
  accepts(v.customerNo, ["F0001", "1000", "a_b-c"]);
  rejects(v.customerNo, ["", "..", "F 1", "F/1", "-1", "x".repeat(33)]);
  accepts(v.invoiceNo, [1071, "00123"]);
  rejects(v.invoiceNo, [0, "", "10a", "1/2"]);
  accepts(v.seriesId, ["1", "40"]);
  rejects(v.seriesId, ["GL", "1,2", ""]);
  accepts(v.seriesCode, ["CA", "GL", "GL6", "PU"]);
  rejects(v.seriesCode, ["GL7", "IN", "gl"]);
  accepts(v.deliveryMethod, ["postal", "manual", "email", "finvoice", "consumerfinvoice", "consumerdirect"]);
  rejects(v.deliveryMethod, ["fax", "Email"]);
  assert.deepEqual([...v.ADDRESSED_METHODS].sort(), ["consumerdirect", "consumerfinvoice", "email", "finvoice"]);
});

test("contact and address details", () => {
  accepts(v.identifier(20), ["2593931-3", "FI25939313", "010180-123T", "INV 2026/11"]);
  rejects(v.identifier(20), ["", "-1", "a;b", "a\nb", "x".repeat(21)]);
  accepts(v.postalCode, ["00170", "SW1A 1AA", "111 22"]);
  rejects(v.postalCode, ["", " 00170", "00170\n", "x".repeat(17)]);
  accepts(v.phone, ["040123456789", "+358 40 123 4567", "(09) 123-456"]);
  rejects(v.phone, ["12", "call me", "+358;40"]);
  accepts(v.email, ["laskut@example.com"]);
  rejects(v.email, ["laskut@", "a b@example.com", `${"x".repeat(250)}@example.com`]);
  accepts(v.einvoiceAddress, ["003725939313", "FI2112345600000785", "laskut@example.com"]);
  rejects(v.einvoiceAddress, ["", "a b", "@x", "a/b", "x".repeat(255)]);
  accepts(v.einvoiceOperator, ["OKOYFIHH", "003721291126", "Peppol"]);
  rejects(v.einvoiceOperator, ["", "OKOY FIHH", "x".repeat(36)]);
});

test("countries and currencies are checked against the ISO lists", () => {
  assert.equal(v.COUNTRY_COUNT, 249);
  accepts(v.countryCode, ["FI", "SE", "DK", "US", "AX"]);
  rejects(v.countryCode, ["fi", "FIN", "XX", "", "F"]);
  accepts(v.currencyCode, ["EUR", "SEK", "USD"]);
  rejects(v.currencyCode, ["eur", "EURO", "XYZ1", ""]);
});

test("IBAN check digits and BIC shape", () => {
  for (const good of [
    "FI2112345600000785",
    "DE89370400440532013000",
    "GB82WEST12345698765432",
    "SE4550000000058398257466",
  ]) {
    assert.equal(v.isIban(good), true, good);
  }
  for (const bad of [
    "FI2112345600000786",
    "FI21 1234 5600 0007 85",
    "fi2112345600000785",
    "FI21",
    "",
    "DE89370400440532013001",
  ]) {
    assert.equal(v.isIban(bad), false, bad);
  }
  accepts(v.iban, ["FI2112345600000785"]);
  rejects(v.iban, ["FI2112345600000786"]);
  accepts(v.bic, ["NDEAFIHH", "OKOYFIHHXXX", "DABAFIHH"]);
  rejects(v.bic, ["NDEAFI", "ndeafihh", "NDEAFIHHXX", "1DEAFIHH"]);
  accepts(v.bankReference, ["13", "RF18539007547034", "1234561"]);
  rejects(v.bankReference, ["", "12 34", "rf18", "x".repeat(26)]);
});

test("upload arguments: type, name, size and content must agree", () => {
  const pdf = Buffer.from("%PDF-1.7 content").toString("base64");
  const schema = z.strictObject(v.fileArgs(["application/pdf", "image/png"])).superRefine(v.checkFile);
  const base = { file_base64: pdf, filename: "lasku 12.pdf", mime_type: "application/pdf" };
  accepts(schema, [base, { ...base, filename: "LASKU.PDF" }]);
  rejects(schema, [
    { ...base, filename: "lasku.png" },
    { ...base, filename: "lasku" },
    { ...base, filename: ".pdf" },
    { ...base, filename: " lasku.pdf" },
    { ...base, filename: "dir/lasku.pdf" },
    { ...base, filename: "dir\\lasku.pdf" },
    { ...base, filename: 'a".pdf' },
    { ...base, filename: "\ud800.pdf" },
    { ...base, filename: `${"x".repeat(252)}.pdf` },
    { ...base, mime_type: "image/jpeg" },
    { ...base, mime_type: "image/png" },
    { ...base, file_base64: Buffer.from("hello").toString("base64") },
    { ...base, file_base64: "%%%" },
  ]);
  // Size is judged from the decoded length, with or without padding.
  const big = (n) => ({
    ...base,
    file_base64: Buffer.concat([Buffer.from("%PDF"), Buffer.alloc(n - 4)]).toString("base64"),
  });
  accepts(schema, [big(v.MAX_FILE_BYTES), big(v.MAX_FILE_BYTES - 1), big(v.MAX_FILE_BYTES - 2)]);
  rejects(schema, [big(v.MAX_FILE_BYTES + 1), big(v.MAX_FILE_BYTES + 2), big(v.MAX_FILE_BYTES + 3)]);
});

test("Finvoice XML must be a Finvoice and may not declare entities", () => {
  accepts(v.finvoiceXml, [
    '<?xml version="1.0" encoding="UTF-8"?><Finvoice Version="3.0"></Finvoice>',
    '  <?xml version="1.0"?>\n<?xml-stylesheet href="Finvoice.xsl" type="text/xsl"?>\n<Finvoice>\n</Finvoice>',
    '<?xml version="1.0"?><!DOCTYPE Finvoice SYSTEM "Finvoice.dtd"><Finvoice/>'.replace(
      "<Finvoice/>",
      "<Finvoice></Finvoice>",
    ),
    "<Finvoice Version='3.0'></Finvoice>",
  ]);
  rejects(v.finvoiceXml, [
    "",
    "<html></html>",
    '<?xml version="1.0"?><Order/>',
    '<?xml version="1.0"?><!DOCTYPE Finvoice [<!ENTITY a "b">]><Finvoice></Finvoice>',
    '<?xml version="1.0"?><!DOCTYPE Finvoice SYSTEM "https://example.org/evil.dtd"><Finvoice></Finvoice>',
    '<?xml version="1.0"?><!doctype x><Finvoice></Finvoice>',
    '<?xml version="1.0"?><Finvoice><!entity x "y"></Finvoice>',
    '<?xml version="1.0"?><Finvoice>\u0001</Finvoice>',
    '<?xml version="1.0"?><Finvoice>\udfff</Finvoice>',
    42,
  ]);
});

test("cross-field helpers", () => {
  const range = z
    .object({ a: z.string().optional(), b: z.string().optional() })
    .superRefine((val, ctx) => v.checkDateOrder(val.a, val.b, "b", ctx));
  accepts(range, [
    {},
    { a: "2026-01-01" },
    { b: "2026-01-01" },
    { a: "2026-01-01", b: "2026-01-01" },
    { a: "2026-01-01 23:00", b: "2026-01-01" },
  ]);
  rejects(range, [{ a: "2026-01-02", b: "2026-01-01" }]);
  const one = z
    .object({ x: z.number().optional(), y: z.number().optional() })
    .superRefine((val, ctx) => v.checkExactlyOne(val, "x", "y", [], ctx));
  accepts(one, [{ x: 1 }, { y: 1 }]);
  rejects(one, [{}, { x: 1, y: 1 }]);
});
