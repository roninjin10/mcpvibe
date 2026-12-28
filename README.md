# McpVibe

Write an MCP server in a `.mcp` file. VibeLang checks its handlers, Effect schemas describe its wire contract, and a host broker decides which operations each call may perform. Build once and give the MCP client the generated `server.cjs`. The bundle contains its JavaScript engine, Effect and Vibe runtime code.

```vibe
server Handbook { version "1.0.0"; transport stdio; defaultPolicy deny }
capability allow ["fs:read:/workspace/**"] deny ["fs:read:*/.env*", "fs:read:/workspace/secrets/**"]

tool readGuide "Read a named guide from the workspace" {
  tier "read"; capabilities ["fs:read:/workspace/**"]
  timeout "3 seconds"
  input { name: string where /^[A-Za-z0-9_-]+$/u }
  output { text: string }
  run(input) { return { text: try gateway.read("/workspace/" + input.name + ".md") } }
}
```

## Build and run

From a checkout with Node 26.15.1 or newer, run these commands.

```sh
npm ci
node bin/mcpvibe.mjs check examples/*.mcp
node bin/mcpvibe.mjs inspect examples/workspace-reader.mcp
node bin/mcpvibe.mjs build examples/workspace-reader.mcp
MCPVIBE_WORKSPACE="$PWD" node dist/examples/workspace-reader/server.cjs --stdio
```

For a desktop client, use `node` as the command and the absolute path to `server.cjs` as the argument. Set the workspace directory in the server's environment. The filesystem broker uses Linux directory descriptors and procfs. The client can run on another OS.

For Streamable HTTP, run `MCPVIBE_WORKSPACE="$PWD" node dist/examples/workspace-reader/server.cjs --http 3000` and connect to `http://127.0.0.1:3000/mcp`. The same bundle supports both transports. HTTP binds to loopback and accepts same-origin or originless clients. Running `MCPVIBE_WORKSPACE="$PWD" node bin/mcpvibe.mjs serve examples/workspace-reader.mcp --http 3000` builds and starts the server in one step.

| Server | What it can do |
| --- | --- |
| [Stripe gateway](examples/stripe-gateway.mcp) | Look up a payment intent or submit a confirmed refund. The host reads `STRIPE_KEY` and binds it to Stripe HTTPS requests. |
| [Workspace reader](examples/workspace-reader.mcp) | Search one bounded file, read a guide resource or get a review prompt. The host supplies `MCPVIBE_WORKSPACE`. |
| [SQLite analyst](examples/sql-analyst.mcp) | Return up to 50 typed sales rows from the indexed table in `MCPVIBE_DB`. |

## Check the security claims

`npm test` compiles fixtures with the real Vibe compiler, builds standalone servers and launches live stdio and HTTP clients. The TLS test generates a one-day certificate and a random fixture credential. Its peer verifies the bearer header and deliberately echoes the value. The client checks the scrubbed result, the audit record and the peer's request count after denials.

See the [language and limits](docs/language.md), [sandbox test receipts](docs/evidence/README.md), [agent skill](SKILL.md) and [CI runs](https://github.com/roninjin10/mcpvibe/actions/workflows/ci.yml).

MIT licensed.

## Tested diagnostic

<!-- smithers:examples -->
- A secret cannot declare an empty list of HTTP methods. The compiler reports `MV1002`. [Test](https://github.com/roninjin10/mcpvibe/blob/main/test/docs.test.mjs#L23)
<!-- tests cce2ad388e9599e630819dd93cf0132f33bd9a6de412d5cbdd7ff63ee29919cc -->
<!-- /smithers:examples -->

[Refresh this example](https://github.com/smithersai/action/blob/40d0826e9f0fab38e189aa64ab8fa6a25af23303/docs/README.md) after changing the test.

## Lowering benchmark

From a checkout with Node 26.15.1, run `npm ci --ignore-scripts` once, then
`npm run --silent bench`. Each sample calls `lower()` from `mcpvibe/compiler` on
3 checked-in examples. The benchmark reads the files before timing and
doesn't run the generated programs.

Run `npm run --silent bench -- --check` for one pass without warmups or timing
samples. Both commands verify the output digest and reject a secret with an
empty method list (MV1002 at 10:41). The JSON names the failing input in
`rejected`. A missing or unexpected diagnostic stops the run.

The full benchmark reports import plus the first pass (`firstMs` and `firstCpuMs`),
then 31 whole-corpus wall times after 15 warmups, with median and p95 in
milliseconds. Compare runs on the same machine and Node version with matching
input and output hashes. Every pass checks the generated output outside the
timer. If it changes intentionally, review the code and source mappings before
updating the expected digest in [the benchmark](bench/lower.mjs).
