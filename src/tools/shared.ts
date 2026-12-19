/** Helpers shared by the tool modules. */
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { FennoaClient } from "../fennoa-client.js";

/** Each tool module exports a function of this type that registers its tools on the server. */
export type RegisterTools = (server: McpServer, client: FennoaClient) => void;

/** Suffix for write-tool descriptions, so the model can see up front that writes are switched off. */
export const writeNoteFor = (client: FennoaClient) =>
  client.allowWrites
    ? ""
    : " (writes are currently DISABLED: set FENNOA_ALLOW_WRITES=1 or the extension's write switch to enable)";

/** Tool annotations. Every write is marked destructive: it changes the books. */
export const READ = { readOnlyHint: true, destructiveHint: false, openWorldHint: true };
export const WRITE = { readOnlyHint: false, destructiveHint: true, openWorldHint: true };

/** Wrap a value as the JSON text content of a tool result. */
export const json = (data: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }] });

export const fileArgs = {
  file_base64: z.base64().min(1).describe("File content encoded as plain base64 (no data: prefix, not a file path)"),
  filename: z.string().describe("Original filename including extension, e.g. 'receipt.pdf'"),
  mime_type: z.string().describe("MIME type, e.g. 'application/pdf', 'image/jpeg', 'image/png'"),
};

/** Decode a base64 tool argument into bytes. */
export const decodeFile = (b64: string): Uint8Array => Buffer.from(b64, "base64");

// Building blocks for the response schemas of the aggregate tools. Those schemas declare only
// the fields the tools read; everything else passes through untouched.
export const amount = z.coerce.number();
export const idLike = z.union([z.string(), z.number()]);
/** Most endpoints wrap their payload as { status, data }; a few return it bare. */
export const unwrap = (r: unknown) => (typeof r === "object" && r !== null && "data" in r ? r.data : r);
