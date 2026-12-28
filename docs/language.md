# The .mcp language

A module combines ordinary Vibe declarations and contextual MCP declarations. Use standard TypeScript expressions and Vibe `effect`, `try`, `schema`, unions and refinements. A pure Vibe module can be lowered and checked. A runnable server has one server declaration.

## Compilation

`mcpvibe/compiler` exports synchronous, deterministic `lower({fileName, source})`. Its result has `code`, `diagnostics` and `segments` in the VIP-84 format. Lines and columns start at one. Copied expression spans retain their columns through the segment map. Generated boilerplate occupies existing declaration lines. The CLI projects beside the input for relative import resolution, invokes the pinned Vibe compiler and maps its diagnostics back to the original source.

Import `analyze` from the same entry point to also get a typed `manifest`. Check `diagnostics` before using it. This source manifest names the input, output and error schema bindings. Run `inspect` for their evaluated JSON Schema documents. A pure Vibe module has `manifest.server === null`.

`lower` prints Vibe. `check` runs security checks and `vibe --noEmit`. `inspect` emits the manifest and schema documents. `build` writes emitted JS, its `.d.vibe.ts` sidecar and the standalone `server.cjs` under `dist/<source-path-without-extension>/`. `serve` compiles and launches that entry. `prompt` prints the agent skill.

Inputs outside the working directory use `dist/<basename-without-extension>/`. A single build command rejects duplicate destination directories before writing any output. If two files share a basename, run the build from a common parent so their distinct paths are preserved.

## Server and policy

```vibe
server Billing { version "1.0.0"; transport http "/mcp"; defaultPolicy deny }
capability allow ["net:get:api.stripe.com", "fs:read:/workspace/**"] deny ["fs:read:*/.env*"]
secret STRIPE_KEY {
  hosts ["api.stripe.com"]; methods [GET]; header "authorization" prefix "Bearer "
}
egress allow ["status.example.com"]
```

Use `transport stdio` or `transport http "/path"`. Use `--stdio` or `--http PORT` to override the default at launch. HTTP accepts JSON POST and responds with JSON. Accepted notifications receive an empty 202. GET receives 405. Stdio uses one JSON-RPC message per line. Stdio replies can arrive out of order, so match them by `id`. Both support initialization, ping, tool listing and calling, resource listing and reading, resource template discovery, and prompt listing and retrieval. Protocol negotiation supports 2025-11-25, 2025-06-18 and 2025-03-26. JSON-RPC batches are accepted only under 2025-03-26, which HTTP assumes when the `MCP-Protocol-Version` header is absent. HTTP is stateless.

Capability patterns use the upstream VIP-58 matcher. `*` crosses slashes. Every broker decision intersects the handler's allowed patterns with the server policy. A matching deny vetoes the operation. An unmatched operation fails with `permission_denied`. A resource is a virtual absolute path for `fs:read`, a lowercase hostname for `net:get` or `net:post`, and the named dataset for `sql:read`. The broker exposes file reads, HTTPS requests and the indexed sales query. Process spawning and filesystem writes have no broker operation.

`egress allow` lists exact HTTPS hosts for requests with a null key. Each such operation still requires its network capability. Secret bindings accept lowercase DNS hosts and GET or POST. The host constructs the configured header. Each call gets fresh `vibe-secret-` handles. The upstream Vibe egress performs substitution, audits before sending, disables redirect following, and scrubs literal and supported encoded echoes from the response. The handler receives the scrubbed response body. Logs contain operation names and outcomes. HTTP errors return a fixed code.

## Handlers

```vibe
tool lookup "Look up a payment intent" {
  tier "read"; capabilities ["net:get:api.stripe.com"]; secrets [STRIPE_KEY]
  timeout "5 seconds"
  input { id: string where /^pi_[A-Za-z0-9]+$/u }
  output { receipt: string }
  run(input) {
    const url = "https://api.stripe.com/v1/payment_intents/" + input.id
    return { receipt: try gateway.request(secrets.STRIPE_KEY, "GET", url) }
  }
}
```

Each tool declares `read`, `write` or `irreversible` and a capability list. `readonly` supplies the read tier and defaults capabilities to an empty list. Read handlers accept only read capabilities. An irreversible tier is exposed as a destructive MCP annotation. Client confirmation and authentication belong to the deploying application. The Stripe example requires a literal `confirmed: true` input for refunds.

`input` declares an object schema. `output` declares a schema for the handler result. Inline structs and references to Vibe schemas are supported. Use the Unicode `u` flag on regular expressions when their patterns should appear in Effect's JSON Schema export. Vibe also evaluates refinements while decoding. A scalar tool output travels in a structured object with a single `result` field. A declared error such as `errors Missing { id: string }` can be raised inside an effect with `throw new Missing({ id: input.id })`. Expected domain failures return `declared_error` and validated detail. A throw in an ordinary synchronous helper is checked by Vibe.

`resource "workspace://guide/{id}" as guide` binds a URI template to typed input. `prompt review "Prepare a review"` binds MCP prompt arguments to typed input. Both use `input`, `output`, `run`, and the same broker and timeout as tools. A string `text` field supplies resource or prompt text. Otherwise the server serializes the entire output as JSON text. Template variables occupy one URI component and are decoded once.

A concrete resource URI takes precedence over a template that also matches it. Each resource route must be unique. Changing only the handler name or a template variable name still produces `MV1000` at the second URI. A failed resource read or prompt retrieval returns JSON-RPC error `-32602` for invalid arguments and `-32603` for other handler failures.

For tools, parse the JSON in `content[0].text` when `isError` is true. Declared errors retain their encoded `detail` even for an empty string, zero or false. Oversized serialized results return `response_limit`. Rebuild existing bundles to pick up these responses on both transports.

| Gateway operation | Result and host requirements |
| --- | --- |
| `gateway.request(key, method, url, form?)` | Scrubbed text. HTTPS uses its default port. A POST may supply a URL-encoded form. Supplying a key requires a matching secret binding. |
| `gateway.read(path)` | UTF-8 text from `/workspace/…`. Set `MCPVIBE_WORKSPACE` to an operator-controlled Linux directory, or mount it at `/workspace`. Component-by-component opens use directory descriptors and reject symlinks and multiply linked files. |
| `gateway.sales(limit)` | An array of integer `id` and `amount_cents` fields. Set `MCPVIBE_DB` to an absolute path to a trusted SQLite file of at most 16 MiB. |

Initialize an analytics database with this schema. The broker opens it read-only, disables extensions, enables query-only mode and checks for a covering index scan. The prepared statement accepts one integer limit. The client supplies no SQL text.

```sql
CREATE TABLE sales(id INTEGER PRIMARY KEY, amount_cents INTEGER NOT NULL);
CREATE INDEX sales_by_amount ON sales(amount_cents DESC, id ASC);
INSERT INTO sales VALUES (1, 1250), (2, 8400);
```

## Reading the audit log

Rebuild existing bundles to enable per-call audit records. Capture stderr separately from the MCP stream, for example with `node server.cjs --stdio 2>audit.jsonl`. Filter for JSON lines with `event` equal to `mcpvibe`. The HTTP `listening` record describes the server.

Group handler events by `invocationId`, a fresh host-generated UUID that stays in the log. Overlapping calls can share a `handler` and `tier`. Each admitted call emits `start`, any `operation` or `egress` events, and a `finish` with the final `outcome`. Read `elapsedMs` on the finish record for the total duration in monotonic milliseconds since admission, excluding stdio queue time. Count `reject` events with `outcome` equal to `server_busy` separately. Each represents one HTTP call refused before execution and has its own ID.

Use `operation` to distinguish `fs:read`, `sql:read`, `net:request` and `unknown`. An `allowed` or `forwarded` event records a decision before I/O. Check the finish outcome to see whether the handler succeeded. Egress records retain configured secret binding names and drop the previous `host` and `method` fields. Handler events omit client IDs, arguments, URLs, credentials, file paths, response bodies and error details.

## Runtime bounds and trust

| Quantity | Enforced bound |
| --- | --- |
| Deadline | 5 seconds by default, configurable from 1 millisecond to 30 seconds |
| QuickJS heap and stack | 32 MiB and 512 KiB per call |
| Concurrent handler invocations | 4 per server process. Stdio queues further calls. HTTP answers them with `server_busy`. |
| Gateway operations | 32 per call |
| Inbound protocol message | 128 KiB |
| Serialized handler result including its envelope | 256 KiB in UTF-8 |
| File read or scrubbed upstream body | 64 KiB |
| SQLite result | 1–50 indexed rows |
| Guest timers | 256 pending timers |

A separate QuickJS context decodes the published input contract before the guest module loads and validates the returned wire value. Native Vibe schemas also check the decoded handler input and encode its output.

The host runs handler JavaScript in a fresh QuickJS/Wasm runtime in a disposable worker. Guest code has a JSON operation bridge, a timer queue and its declared handles. The host owns network access, descriptors, database configuration and the vault. The call count decreases before every operation. Both policy checks precede the side effect. The parent deadline can terminate a worker executing a synchronous loop. Effect scope cleanup aborts broker I/O and joins worker termination.

These bounds describe one invocation on a functioning host. Deployment-wide traffic, kernel scheduling and upstream side effects have separate lifetimes. Review the source, compiler dependencies, database and host configuration before building or deploying. A permitted remote service can use credentials it receives and can transform an echo beyond the scrubber's encodings. Bind each credential to an audience you trust. The build toolchain runs on a trusted build host.

| Diagnostic | Meaning |
| --- | --- |
| MV1000 | Malformed, duplicate or incomplete declaration |
| MV1001 | Invalid HTTPS audience |
| MV1002 | Missing entries or unsupported methods in a methods list |
| MV1003 | Missing tier or capabilities, invalid capability or write grant at read tier |
| MV1004 | Unbound, unlisted or dynamic secret reference |
| EK / TS | Diagnostic from the pinned Vibe compiler or its TypeScript checker |

See [VIP-84](https://github.com/smithersai/vibelang/blob/vibe/docs/design/vips/0084-project-file-types.md), [VIP-58](https://github.com/smithersai/vibelang/blob/vibe/docs/design/vips/0058-capabilities.md), [VIP-68](https://github.com/smithersai/vibelang/blob/vibe/docs/design/vips/0068-std-secrets.md) and the [MCP transport specification](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports).

## Tested diagnostic

<!-- smithers:examples -->
- A secret cannot declare an empty list of HTTP methods. The compiler reports `MV1002`. [Test](https://github.com/roninjin10/mcpvibe/blob/main/test/docs.test.mjs#L23)
<!-- tests cce2ad388e9599e630819dd93cf0132f33bd9a6de412d5cbdd7ff63ee29919cc -->
<!-- /smithers:examples -->
