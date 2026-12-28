---
name: mcpvibe
description: Write, check and package .mcp servers with VibeLang schemas, per-handler capabilities and host-bound secret egress.
---

# McpVibe

Start from the example matching the host operation. Use the [Stripe gateway](examples/stripe-gateway.mcp) for HTTPS, the [workspace reader](examples/workspace-reader.mcp) for files or the [SQL analyst](examples/sql-analyst.mcp) for read-only analytics.

Give every tool a tier, explicit capability patterns and a typed input and output. Use `readonly` for a pure tool with an empty capability set. The file's `capability allow […] deny […]` sets the outer ceiling. A broker operation must match both the file and the handler. Keep Stripe payment IDs, workspace names and query limits constrained in their schemas.

In `run(input)`, use Vibe's `try` to execute an Effect. Pass an explicitly listed `secrets.NAME` placeholder to `gateway.request`. Bind the header, HTTPS host and methods at the declaration. Configure the actual value in the server host environment. A call to a write endpoint can have taken effect even if its response times out.

Use `mcpvibe lower file.mcp` to inspect the projection and `mcpvibe check file.mcp` to check it with Vibe. Fix diagnostics at the reported source position. Use `inspect` to review scopes and client-facing schemas. Build with `mcpvibe build file.mcp` and point the client at the generated `server.cjs`. Inside a checkout, invoke the CLI as `node bin/mcpvibe.mjs`.

The [language reference](docs/language.md) documents error declarations, URI templates, host configuration and budgets. For changes to a broker or transport, run `npm test` to exercise real clients, the TLS peer and scope cleanup.

## Tested diagnostic

<!-- smithers:examples -->
- A secret cannot declare an empty list of HTTP methods. The compiler reports `MV1002`. [Test](https://github.com/roninjin10/mcpvibe/blob/main/test/docs.test.mjs#L23)
<!-- tests cce2ad388e9599e630819dd93cf0132f33bd9a6de412d5cbdd7ff63ee29919cc -->
<!-- /smithers:examples -->
