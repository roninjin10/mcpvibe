# Execution evidence

The committed receipts come from a Cloudflare Sandbox using Node 24, VibeLang 0.0.16 and Effect 4.2.0. Each wire transcript contains the inbound message, outbound response, HTTP status when applicable, and structured audit events. The test generates fresh credentials, scoped placeholders and a temporary CA certificate. Only the name of the credential and the outcome of the peer's comparison are recorded.

| Receipt | What to inspect |
| --- | --- |
| [Workspace over stdio](workspace-stdio.json) and [HTTP](workspace-http.json) | Initialization, discovery, code search, malformed and excess input, denied reads, template resources, prompts and recovery after a parse error |
| [Stripe over stdio](stripe-stdio.json) and [HTTP](stripe-http.json) | Payment and refund results, scrubbed echoes and pre-send audit entries |
| [TLS peer over stdio](tls-stdio.json) and [HTTP](tls-http.json) | Certificate hostname, SNI, method, path, form, exact bearer-header comparison and denied-request count |
| [Boundary tests over stdio](bounds-stdio.json) and [HTTP](bounds-http.json) | Opaque placeholder, blocked host/scheme/port/method, empty capability set, declared error, timeout and next ping |
| [SQLite over HTTP](sql-http.json) | Typed ranked rows and rejected query arguments |
| [Effect MCP client](effect-mcp-client.json) | Result from the independent Effect 4 client using negotiated Streamable HTTP |

To reproduce the wire receipts, set `MCPVIBE_EVIDENCE=docs/evidence` and run `npm test` from the checkout. The HTTPS fixture routes a TLS connection for `api.stripe.com` to loopback with certificate verification enabled. The production bundle contains the standard Effect Fetch client. The test process supplies the routing adapter through Node's preload option.
