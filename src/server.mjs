import { createServer } from "node:http";
import { once } from "node:events";
import { call, audit } from "./broker.mjs";

const versions = ["2025-11-25", "2025-06-18", "2025-03-26"];
const MAX_FRAME = 131072,
  MAX_CALLS = 4;
const obj = (x) => x !== null && typeof x === "object" && !Array.isArray(x);
const error = (id, code, message) => ({
  jsonrpc: "2.0",
  id,
  error: { code, message },
});
const content = (text) => ({ type: "text", text });
const stringify = (x) => JSON.stringify(x);
function toolSpec(h) {
  return {
    name: h.name,
    description: h.description,
    inputSchema: h.inputSchema,
    outputSchema: h.outputSchema,
    annotations: {
      readOnlyHint: h.tier === "read",
      destructiveHint: h.tier === "irreversible",
      openWorldHint: h.capabilities.some((c) => c.startsWith("net:")),
    },
  };
}
function resourceArgs(template, uri) {
  const keys = [],
    parts = template.split(/(\{[A-Za-z_]\w*\})/);
  const pattern = parts
    .map((p) => {
      if (p.startsWith("{") && p.endsWith("}")) {
        keys.push(p.slice(1, -1));
        return "([^/?#]+)";
      }
      return p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    })
    .join("");
  const match = new RegExp("^" + pattern + "$").exec(uri);
  return (
    match &&
    Object.fromEntries(
      keys.map((k, i) => [k, decodeURIComponent(match[i + 1])]),
    )
  );
}
function textArgs(h, args) {
  if (!obj(args)) return args;
  return Object.fromEntries(
    Object.entries(args).map(([k, v]) => {
      const type = h.inputSchema.properties?.[k]?.type;
      if (typeof v === "string") {
        if (
          ["integer", "number"].includes(type) &&
          /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(v)
        )
          return [k, Number(v)];
        if (type === "boolean" && ["true", "false"].includes(v))
          return [k, v === "true"];
      }
      return [k, v];
    }),
  );
}
function router(m, worker, guest) {
  let active = 0;
  async function invoke(h, args) {
    if (active >= MAX_CALLS) return { ok: false, code: "server_busy" };
    active++;
    try {
      return await call(m, h, args, worker, guest);
    } finally {
      active--;
    }
  }
  return async (message) => {
    if (!obj(message) || message.jsonrpc !== "2.0")
      return error(null, -32600, "Invalid Request");
    const { method, id, params } = message;
    if (typeof method !== "string") {
      if (id != null && "result" in message !== "error" in message) return null;
      return error(null, -32600, "Invalid Request");
    }
    if (id === undefined) return null;
    if (!(typeof id === "string" || Number.isSafeInteger(id)))
      return error(null, -32600, "Invalid Request");
    if (params !== undefined && !obj(params))
      return error(id, -32602, "Invalid params");
    const p = params ?? {},
      ok = (result) => ({ jsonrpc: "2.0", id, result });
    switch (method) {
      case "initialize":
        if (
          typeof p.protocolVersion !== "string" ||
          !obj(p.capabilities) ||
          !obj(p.clientInfo) ||
          typeof p.clientInfo.name !== "string" ||
          typeof p.clientInfo.version !== "string"
        )
          return error(id, -32602, "Invalid initialize parameters");
        return ok({
          protocolVersion: versions.includes(p.protocolVersion)
            ? p.protocolVersion
            : versions[0],
          capabilities: { tools: {}, resources: {}, prompts: {} },
          serverInfo: { name: m.server.name, version: m.server.version },
        });
      case "ping":
        return ok({});
      case "tools/list":
        return ok({ tools: m.tools.map(toolSpec) });
      case "tools/call": {
        const h = m.tools.find((h) => h.name === p.name);
        if (!h) return error(id, -32602, "Unknown tool");
        const r = await invoke(h, p.arguments === undefined ? {} : p.arguments);
        if (!r.ok)
          return ok({
            isError: true,
            content: [
              content(
                stringify({
                  code: r.code,
                  ...(r.detail ? { detail: r.detail } : {}),
                }),
              ),
            ],
          });
        const value = h.valueSchema ? { result: r.value } : r.value;
        return ok({
          isError: false,
          structuredContent: value,
          content: [content(stringify(value))],
        });
      }
      case "resources/list":
        return ok({
          resources: m.resources
            .filter((h) => !h.uri.includes("{"))
            .map((h) => ({ uri: h.uri, name: h.name, mimeType: "text/plain" })),
        });
      case "resources/templates/list":
        return ok({
          resourceTemplates: m.resources
            .filter((h) => h.uri.includes("{"))
            .map((h) => ({
              uriTemplate: h.uri,
              name: h.name,
              mimeType: "text/plain",
            })),
        });
      case "resources/read": {
        if (typeof p.uri !== "string" || p.uri.length > 2048)
          return error(id, -32602, "Invalid URI");
        for (const h of m.resources) {
          let args;
          try {
            args = resourceArgs(h.uri, p.uri);
          } catch {
            return error(id, -32602, "Invalid URI encoding");
          }
          if (!args) continue;
          const r = await invoke(h, textArgs(h, args));
          return r.ok
            ? ok({
                contents: [
                  {
                    uri: p.uri,
                    mimeType: "text/plain",
                    text: r.value.text ?? stringify(r.value),
                  },
                ],
              })
            : error(id, -32602, r.code);
        }
        return error(id, -32002, "Resource not found");
      }
      case "prompts/list":
        return ok({
          prompts: m.prompts.map((h) => ({
            name: h.name,
            description: h.description,
            arguments: Object.keys(h.inputSchema.properties ?? {}).map(
              (name) => ({
                name,
                required: h.inputSchema.required?.includes(name) ?? false,
              }),
            ),
          })),
        });
      case "prompts/get": {
        const h = m.prompts.find((h) => h.name === p.name);
        if (!h) return error(id, -32602, "Unknown prompt");
        const r = await invoke(
          h,
          textArgs(h, p.arguments === undefined ? {} : p.arguments),
        );
        return r.ok
          ? ok({
              description: h.description,
              messages: [
                {
                  role: "user",
                  content: content(r.value.text ?? stringify(r.value)),
                },
              ],
            })
          : error(id, -32602, r.code);
      }
      default:
        return error(id, -32601, "Method not found");
    }
  };
}
async function parse(bytes, dispatch) {
  let msg;
  try {
    msg = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    return error(null, -32700, "Parse error");
  }
  try {
    return await dispatch(msg);
  } catch {
    return error(null, -32603, "Internal error");
  }
}
async function stdio(dispatch) {
  let size = 0,
    parts = [],
    discard = false;
  for await (const chunk of process.stdin) {
    let start = 0;
    while (start < chunk.length) {
      const nl = chunk.indexOf(10, start),
        end = nl < 0 ? chunk.length : nl;
      const piece = chunk.subarray(start, end);
      if (!discard) {
        size += piece.length;
        if (size <= MAX_FRAME) parts.push(piece);
        else {
          parts = [];
          discard = true;
        }
      }
      if (nl < 0) break;
      const reply = discard
        ? error(null, -32600, "Frame too large")
        : await parse(Buffer.concat(parts, size), dispatch);
      if (reply && !process.stdout.write(stringify(reply) + "\n"))
        await once(process.stdout, "drain");
      size = 0;
      parts = [];
      discard = false;
      start = nl + 1;
    }
  }
}
async function http(dispatch, endpoint, port) {
  if (!Number.isInteger(port) || port < 0 || port > 65535)
    throw Error("Invalid HTTP port");
  const server = createServer(
    { requestTimeout: 10000, headersTimeout: 10000, maxHeaderSize: 8192 },
    async (req, res) => {
      const end = (status, body, headers = {}) => {
        res.writeHead(status, headers);
        res.end(body);
      };
      try {
        const authority = "127.0.0.1:" + server.address().port;
        if (
          ![authority, "localhost:" + server.address().port].includes(
            req.headers.host,
          )
        )
          return end(403);
        if (
          req.headers.origin !== undefined &&
          req.headers.origin !== "http://" + req.headers.host
        )
          return end(403);
        if (req.url !== endpoint) return end(404);
        if (req.method !== "POST")
          return end(405, undefined, { Allow: "POST" });
        if (
          req.headers["mcp-protocol-version"] &&
          !versions.includes(req.headers["mcp-protocol-version"])
        )
          return end(400);
        if (
          !/^application\/json(?:\s*;|$)/i.test(
            req.headers["content-type"] ?? "",
          )
        )
          return end(415);
        const accept = (req.headers.accept ?? "").toLowerCase();
        if (
          !accept.includes("application/json") ||
          !accept.includes("text/event-stream")
        )
          return end(406);
        if (Number(req.headers["content-length"]) > MAX_FRAME) return end(413);
        let size = 0;
        const chunks = [];
        for await (const chunk of req) {
          size += chunk.length;
          if (size > MAX_FRAME) return end(413);
          chunks.push(chunk);
        }
        const reply = await parse(Buffer.concat(chunks, size), dispatch);
        if (!reply) return end(202);
        end(
          [-32600, -32700].includes(reply.error?.code) ? 400 : 200,
          stringify(reply),
          { "content-type": "application/json" },
        );
      } catch {
        if (!res.headersSent) end(400);
        else res.destroy();
      }
    },
  );
  server.maxConnections = 32;
  server.maxRequestsPerSocket = 128;
  server.listen(port, "127.0.0.1");
  await once(server, "listening");
  audit({ phase: "listening", port: server.address().port, path: endpoint });
}
export async function start(manifest, worker, guest) {
  const flags = process.argv.slice(2),
    dispatch = router(manifest, worker, guest);
  if (
    (!flags.length && manifest.server.transport === "stdio") ||
    (flags.length === 1 && flags[0] === "--stdio")
  )
    return stdio(dispatch);
  if (
    flags.length &&
    !(flags.length === 2 && flags[0] === "--http" && /^\d+$/.test(flags[1]))
  )
    throw Error("Invalid transport");
  return http(
    dispatch,
    manifest.server.path ?? "/mcp",
    Number(flags[1] ?? 3000),
  );
}
