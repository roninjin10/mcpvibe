# Execution evidence

The [compiler and protocol checks](protocol/tests.tap) ran on [Node 26.15.1 and Effect 4.2.1](protocol/toolchain.json). Run `npm run evidence -- --protocol` to regenerate these checks using real compiled handlers, stdio and loopback HTTP. They cover request batches, pipelining, resource selection, error codes and compiler diagnostics.

The full [CI runs](https://github.com/roninjin10/mcpvibe/actions/workflows/ci.yml) upload separate receipts for each revision. The historical wire transcripts below came from a Cloudflare Sandbox using Node 24, VibeLang 0.0.16 and Effect 4.2.0. Each wire transcript contains the inbound message, outbound response, HTTP status when applicable, and structured audit events. The test generates fresh credentials, scoped placeholders and a temporary CA certificate. Only the name of the credential and the outcome of the peer's comparison are recorded.

| Receipt | What to inspect |
| --- | --- |
| [Workspace over stdio](workspace-stdio.json) and [HTTP](workspace-http.json) | Initialization, discovery, code search, malformed and excess input, denied reads, template resources, prompts and recovery after a parse error |
| [Stripe over stdio](stripe-stdio.json) and [HTTP](stripe-http.json) | Payment and refund results, scrubbed echoes and pre-send audit entries |
| [TLS peer over stdio](tls-stdio.json) and [HTTP](tls-http.json) | Certificate hostname, SNI, method, path, form, exact bearer-header comparison and denied-request count |
| [Boundary tests over stdio](bounds-stdio.json) and [HTTP](bounds-http.json) | Opaque placeholder, blocked host/scheme/port/method, empty capability set, declared error, timeout and next ping |
| [SQLite over HTTP](sql-http.json) | Typed ranked rows and rejected query arguments |
| [Installed package and standalone entry](standalone-consumer.json) | A clean consumer builds an importing module, then Node and Bun execute the distributed file in isolation |
| [Effect MCP client](effect-mcp-client.json) | Result from the independent Effect 4 client using negotiated Streamable HTTP |

Run `npm run evidence` from a checkout to regenerate manifests, diagnostics, wire transcripts, [toolchain versions](toolchain.json) and the [test report](tests.tap). The [negative fixture receipt](compiler-diagnostics.txt) includes native EK and TypeScript locations. Set `MCPVIBE_EVIDENCE` to write to another directory. The HTTPS fixture routes a TLS connection for `api.stripe.com` to loopback with certificate verification enabled. The production bundle contains the standard Effect Fetch client. The test process supplies the routing adapter through Node's preload option.

The generated manifests record the input and output schemas, tiers, timeouts and host grants for [Stripe](stripe-gateway.manifest.json), the [workspace](workspace-reader.manifest.json) and [SQLite](sql-analyst.manifest.json).
