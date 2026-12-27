// Shared test fixtures: a programmable fake Fennoa and an in-process MCP client.
import http from "node:http";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { FennoaClient } from "../dist/fennoa-client.js";
import { createServer } from "../dist/server.js";

export const API_USER = "apiuser";
export const API_KEY = "k-good";
export const AUTH = "Basic " + Buffer.from(`${API_USER}:${API_KEY}`).toString("base64");

export const PDF = Buffer.from("%PDF-1.4 fake invoice");
export const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);
export const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);
export const FINVOICE = '<?xml version="1.0" encoding="UTF-8"?><Finvoice Version="3.0"><InvoiceDetails/></Finvoice>';

const OK = { status: 200, json: { status: "ok", data: [] } };

/**
 * A local HTTP server standing in for Fennoa. Every request is recorded in `requests`.
 * `handler(req)` decides the answer: { status, headers, body | json }, or "hang" to never answer.
 */
export async function startFake() {
  const fake = { requests: [], handler: () => OK };
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const record = { method: req.method, url: req.url, headers: req.headers, body: Buffer.concat(chunks) };
    fake.requests.push(record);
    const answer = (await fake.handler(record)) ?? OK;
    if (answer === "hang") return;
    if (answer === "destroy") return res.destroy();
    const headers = { ...(answer.json !== undefined ? { "Content-Type": "application/json" } : {}), ...answer.headers };
    res.writeHead(answer.status ?? 200, headers);
    res.end(answer.json !== undefined ? JSON.stringify(answer.json) : answer.body);
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  fake.base = `http://127.0.0.1:${server.address().port}`;
  fake.reset = () => {
    fake.requests.length = 0;
    fake.handler = () => OK;
  };
  fake.close = () =>
    new Promise((r) => {
      server.closeAllConnections();
      server.close(r);
    });
  return fake;
}

export const newClient = (fake, config = {}) =>
  new FennoaClient({ apiUser: API_USER, apiKey: API_KEY, baseUrl: fake.base, allowWrites: true, ...config });

/** An MCP client talking in-process to a server built on a FennoaClient pointed at the fake. */
export async function connect(fake, config = {}) {
  const server = createServer(newClient(fake, config));
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const mcp = new Client({ name: "test", version: "0" });
  await Promise.all([server.connect(serverSide), mcp.connect(clientSide)]);
  return {
    mcp,
    /** Call a tool and return { isError, text, data } where data is the parsed JSON result, if any. */
    async call(name, args = {}) {
      const r = await mcp.callTool({ name, arguments: args });
      const text = r.content[0].text;
      let data;
      try {
        data = JSON.parse(text);
      } catch {
        data = undefined;
      }
      return { isError: r.isError === true, text, data };
    },
    close: () => mcp.close(),
  };
}

export const b64 = (buf) => Buffer.from(buf).toString("base64");
export const form = (req) => Object.fromEntries(new URLSearchParams(req.body.toString("utf8")));
export const jsonBody = (req) => JSON.parse(req.body.toString("utf8"));
