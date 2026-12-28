import { Effect, Layer } from "effect";
import { McpClient, McpProtocol } from "effect/ai";
import { FetchHttpClient } from "effect/http";
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import https from "node:https";
import { once } from "node:events";
import { randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { connect, headers, save } from "./client.mjs";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mcpvibe-test-"));
const cli = (...args) =>
  execFileSync(process.execPath, ["bin/mcpvibe.mjs", ...args], {
    encoding: "utf8",
  });
const name = (f) => path.basename(f, ".mcp");
const paths = [
  "examples/stripe-gateway.mcp",
  "examples/workspace-reader.mcp",
  "examples/sql-analyst.mcp",
  "test/fixtures/bounds.mcp",
];
const bundle = (f) => path.join(tmp, name(f) + ".cjs");
const workspace = path.join(tmp, "workspace"),
  database = path.join(tmp, "sales.db");
const key = "test_only_" + randomBytes(20).toString("hex"),
  observed = [];
const releasePayments = Promise.withResolvers();
let tls;
before(async () => {
  cli("build", ...paths);
  for (const f of paths) {
    // Run the distributable from an empty directory outside node_modules.
    fs.copyFileSync(path.join("dist", f.slice(0, -4), "server.cjs"), bundle(f));
    assert.ok(
      fs.statSync(path.join("dist", f.slice(0, -4), name(f) + ".d.vibe.ts"))
        .size,
    );
  }
  fs.mkdirSync(workspace);
  fs.mkdirSync(path.join(workspace, "secrets"));
  for (const file of ["guide.md", "secrets/hidden", ".env.local"])
    fs.writeFileSync(path.join(workspace, file), "needle one\nsecond line\n");
  fs.symlinkSync(
    path.join(workspace, "secrets/hidden"),
    path.join(workspace, "indirect"),
  );
  const db = new DatabaseSync(database);
  db.exec(
    "CREATE TABLE sales(id INTEGER PRIMARY KEY,amount_cents INTEGER NOT NULL); CREATE INDEX sales_by_amount ON sales(amount_cents DESC,id ASC); INSERT INTO sales VALUES(1,150),(2,425),(3,200)",
  );
  db.close();
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-days",
      "1",
      "-subj",
      "/CN=api.stripe.com",
      "-addext",
      "subjectAltName=DNS:api.stripe.com",
      "-keyout",
      tmp + "/key",
      "-out",
      tmp + "/cert",
    ],
    { stdio: "ignore" },
  );
  tls = https.createServer(
    {
      key: fs.readFileSync(tmp + "/key"),
      cert: fs.readFileSync(tmp + "/cert"),
    },
    async (req, res) => {
      let form = "";
      for await (const chunk of req) form += chunk;
      observed.push({
        method: req.method,
        path: req.url,
        form,
        authorized: req.headers.authorization === "Bearer " + key,
        sni: req.socket.servername,
      });
      if (req.url.endsWith("/pi_HoldSentinel")) await releasePayments.promise;
      if (req.url.endsWith("/pi_error")) res.statusCode = 502;
      const raw = req.headers.authorization;
      res.setHeader("content-type", "text/plain");
      res.setHeader("x-echo", raw);
      res.write("echo " + raw.slice(0, 16));
      res.end(
        raw.slice(16) + " encoded " + Buffer.from(key).toString("base64"),
      );
    },
  );
  tls.listen(0, "127.0.0.1");
  await once(tls, "listening");
});
after(async () => {
  if (tls) await new Promise((r) => tls.close(r));
  fs.rmSync(tmp, { recursive: true, force: true });
});
function failure(r, code) {
  assert.equal(r.isError, true, JSON.stringify(r));
  assert.equal(JSON.parse(r.content[0].text).code, code);
}
function success(r) {
  assert.equal(r.isError, false, JSON.stringify(r));
  return r.structuredContent;
}
function record(client, file) {
  const all = JSON.stringify(
    { wire: client.transcript, audit: client.audit },
    null,
    2,
  );
  assert.ok(
    !all.includes(key) && !all.includes(Buffer.from(key).toString("base64")),
  );
  assert.ok(!client.audit.some((e) => e.stderr), JSON.stringify(client.audit));
  save(file + ".json", all + "\n");
}
test(
  "HTTP pairs overlapping calls and logs a single rejection without request data",
  { timeout: 30000 },
  async (t) => {
    const env = {
      STRIPE_KEY: key,
      TEST_TLS_PORT: String(tls.address().port),
      NODE_EXTRA_CA_CERTS: tmp + "/cert",
    };
    const c = await connect(t, bundle(paths[0]), "http", env, true);
    const before = observed.length;
    const payment = (i) =>
      c.exchange({
        jsonrpc: "2.0",
        id: "rpcSentinel" + i,
        method: "tools/call",
        params: { name: "payment", arguments: { id: "pi_HoldSentinel" } },
      });
    // Hold the TLS responses so admission never depends on worker startup speed.
    const pending = Promise.all([1, 2, 3, 4].map(payment));
    try {
      await t.waitFor(() => assert.equal(observed.length - before, 4), {
        timeout: 8000,
      });
      failure((await payment(5)).result, "server_busy");
    } finally {
      releasePayments.resolve();
    }
    for (const reply of await pending) success(reply.result);
    assert.equal(observed.length - before, 4);
    // stderr and HTTP responses travel on separate streams.
    await t.waitFor(() =>
      assert.equal(c.audit.filter((e) => e.phase === "finish").length, 4),
    );
    const events = c.audit.filter((e) => e.phase !== "listening");
    assert.equal(events.length, 13);
    const groups = Map.groupBy(events, (e) => e.invocationId);
    assert.equal(groups.size, 5);
    const log = JSON.stringify(c.audit);
    assert.doesNotMatch(
      log,
      /Sentinel|api\.stripe|payment_intents|echo|vibe-secret-|"method"/,
    );
    assert.ok(
      !log.includes(key) && !log.includes(Buffer.from(key).toString("base64")),
    );
    const wire = JSON.stringify(c.transcript);
    for (const [id, entries] of groups) {
      assert.match(id, /^[a-f0-9-]{36}$/);
      assert.ok(!wire.includes(id));
      let previous = 0;
      for (const e of entries) {
        assert.equal(e.event, "mcpvibe");
        assert.equal(e.handler, "payment");
        assert.equal(e.tier, "read");
        assert.ok(Number.isInteger(e.elapsedMs) && e.elapsedMs >= previous);
        previous = e.elapsedMs;
      }
      if (entries.length === 1) {
        assert.equal(entries[0].phase, "reject");
        assert.equal(entries[0].outcome, "server_busy");
        continue;
      }
      assert.deepEqual(
        entries.map((e) => e.phase),
        ["start", "egress", "finish"],
      );
      assert.equal(entries[1].operation, "net:request");
      assert.equal(entries[1].outcome, "forwarded");
      assert.equal(entries[2].outcome, "ok");
      assert.ok(entries[2].elapsedMs > 0);
    }
  },
);
for (const transport of ["stdio", "http"]) {
  test(
    transport + " reports malformed resource IDs and keeps the connection usable",
    { timeout: 30000 },
    async (t) => {
      const c = await connect(t, bundle(paths[1]), transport, {
        MCPVIBE_WORKSPACE: workspace,
      });
      for (const id of ["%", "%E0%A4%A", "%FF"]) {
        const reply = await c.rpc("resources/read", {
          uri: `workspace://guide/${id}`,
        });
        assert.equal(reply.error.code, -32602);
        assert.equal(reply.error.message, "Invalid URI encoding");
      }
      assert.deepEqual((await c.rpc("ping")).result, {});
    },
  );
  test(
    transport +
      " exchanges schema-checked tools, resource templates and prompts",
    { timeout: 30000 },
    async (t) => {
      const c = await connect(t, bundle(paths[1]), transport, {
        MCPVIBE_WORKSPACE: workspace,
      });
      const list = (await c.rpc("tools/list")).result.tools;
      assert.deepEqual(
        list.map((x) => x.name),
        ["search"],
      );
      assert.equal(list[0].inputSchema.additionalProperties, false);
      const search = (p, extra = {}) =>
        c.call("search", { path: p, needle: "needle", ...extra });
      assert.deepEqual(success(await search("/workspace/guide.md")).matches, [
        "needle one",
      ]);
      failure(await c.call("search", { needle: 1 }), "invalid_arguments");
      failure(
        await search("/workspace/guide.md", { other: true }),
        "invalid_arguments",
      );
      for (const p of [
        "/workspace/secrets/hidden",
        "/workspace/.env.local",
        "/workspace/../tmp/x",
        "/etc/passwd",
        "/workspace/indirect",
      ])
        failure(await search(p), "permission_denied");
      assert.deepEqual((await c.rpc("resources/list")).result.resources, []);
      assert.equal(
        (await c.rpc("resources/templates/list")).result.resourceTemplates[0]
          .uriTemplate,
        "workspace://guide/{id}",
      );
      assert.match(
        (await c.rpc("resources/read", { uri: "workspace://guide/guide" }))
          .result.contents[0].text,
        /needle/,
      );
      assert.equal(
        (await c.rpc("prompts/list")).result.prompts[0].arguments[0].required,
        true,
      );
      assert.match(
        (
          await c.rpc("prompts/get", {
            name: "review",
            arguments: { file: "guide.md" },
          })
        ).result.messages[0].content.text,
        /guide\.md/,
      );
      assert.equal((await c.exchange("{")).error.code, -32700);
      assert.deepEqual((await c.rpc("ping")).result, {});
      if (transport === "http") {
        assert.equal((await fetch(c.url)).status, 405);
        assert.equal(
          (
            await fetch(c.url, {
              method: "POST",
              headers: { ...headers, origin: "https://invalid.example" },
              body: "{}",
            })
          ).status,
          403,
        );
        assert.equal(
          (
            await fetch(c.url, {
              method: "POST",
              headers,
              body: " ".repeat(131073),
            })
          ).status,
          413,
        );
      }
      record(c, "workspace-" + transport);
    },
  );
  test(
    transport +
      " uses TLS, binds real headers, scrubs raw and base64 echoes and refuses foreign audiences",
    { timeout: 30000 },
    async (t) => {
      const env = {
        MCPVIBE_WORKSPACE: workspace,
        STRIPE_KEY: key,
        TEST_TLS_PORT: String(tls.address().port),
        NODE_EXTRA_CA_CERTS: tmp + "/cert",
      };
      const c = await connect(t, bundle(paths[0]), transport, env, true);
      const before = observed.length;
      const receipt = success(
        await c.call("payment", { id: "pi_example" }),
      ).receipt;
      assert.match(receipt, /echo Bearer vibe-secret-[\da-f]{64}/);
      assert.ok(!receipt.includes(key));
      failure(await c.call("payment", { id: "invalid" }), "invalid_arguments");
      failure(
        await c.call("refund", { payment: "pi_example", confirmed: false }),
        "invalid_arguments",
      );
      success(
        await c.call("refund", { payment: "pi_example", confirmed: true }),
      );
      assert.deepEqual(observed.slice(before), [
        {
          method: "GET",
          path: "/v1/payment_intents/pi_example",
          form: "",
          authorized: true,
          sni: "api.stripe.com",
        },
        {
          method: "POST",
          path: "/v1/refunds",
          form: "payment_intent=pi_example",
          authorized: true,
          sni: "api.stripe.com",
        },
      ]);
      assert.ok(
        c.audit.some(
          (x) =>
            x.phase === "egress" &&
            x.outcome === "forwarded" &&
            x.secrets.includes("STRIPE_KEY"),
        ),
      );
      const upstream = await c.call("payment", { id: "pi_error" });
      assert.ok(upstream.isError);
      assert.ok(
        ["upstream_error", "operation_failed"].includes(
          JSON.parse(upstream.content[0].text).code,
        ),
      );
      record(c, "stripe-" + transport);
      const b = await connect(t, bundle(paths[3]), transport, env, true);
      const probe = (url, method = "GET") => b.call("probe", { url, method });
      const r = success(await probe("https://api.stripe.com/probe"));
      assert.match(r.placeholder, /^vibe-secret-[a-f0-9]{64}$/);
      const count = observed.length;
      for (const url of [
        "https://evil.example.com/",
        "http://api.stripe.com",
        "https://api.stripe.com:444/",
      ])
        failure(await probe(url), "permission_denied");
      failure(
        await probe("https://api.stripe.com", "POST"),
        "permission_denied",
      );
      failure(await b.call("scope", {}), "permission_denied");
      assert.equal(observed.length, count);
      const denied = b.audit.find(
        (e) =>
          e.handler === "probe" &&
          e.phase === "operation" &&
          e.outcome === "permission_denied",
      );
      assert.equal(denied.operation, "net:request");
      assert.deepEqual(
        b.audit.filter((e) => e.invocationId === denied.invocationId)
          .map((e) => e.phase),
        ["start", "operation", "finish"],
      );
      const rejected = await b.call("reject", { id: "r1" });
      failure(rejected, "declared_error");
      assert.equal(JSON.parse(rejected.content[0].text).detail.id, "r1");
      failure(await b.call("spin", {}), "timeout");
      assert.deepEqual((await b.rpc("ping")).result, {});
      assert.ok(
        b.audit.some((e) => e.handler === "spin" && e.outcome === "allowed"),
      );
      assert.deepEqual(success(await b.call("scalar", {})), {
        result: "ready",
      });
      failure(
        await b.call("scalar", { unexpected: true }),
        "invalid_arguments",
      );
      failure(await b.call("wrongOutput", {}), "invalid_output");
      failure(await b.call("budget", {}), "request_limit");
      assert.equal(
        b.audit.filter((e) => e.handler === "budget" && e.outcome === "allowed")
          .length,
        32,
      );
      success(await b.call("cleanup", {}));
      assert.ok(
        b.audit.some(
          (e) =>
            e.handler === "cleanup" &&
            e.operation === "fs:read" &&
            e.outcome === "allowed",
        ),
      );
      record(b, "bounds-" + transport);
      save(
        "tls-" + transport + ".json",
        JSON.stringify(
          {
            peerCertificate: "api.stripe.com",
            loopback: true,
            observed: observed.slice(before),
            deniedRequestsReachedPeer: observed.length - count,
          },
          null,
          2,
        ) + "\n",
      );
    },
  );
}
test("SQLite opens a read-only indexed database with an integer row budget", async (t) => {
  const c = await connect(t, bundle(paths[2]), "http", {
    MCPVIBE_DB: database,
  });
  assert.deepEqual(success(await c.call("topSales", { limit: 2 })).rows, [
    { id: 2, amount_cents: 425 },
    { id: 3, amount_cents: 200 },
  ]);
  for (const args of [
    { limit: 0 },
    { limit: 51 },
    { limit: 1.5 },
    { limit: "2" },
    { limit: 1, sql: "SELECT 1" },
  ])
    failure(await c.call("topSales", args), "invalid_arguments");
  record(c, "sql-http");
});

test("Effect 4 McpClient negotiates HTTP and invokes the bundled server", async (t) => {
  const c = await connect(t, bundle(paths[1]), "http", {
    MCPVIBE_WORKSPACE: workspace,
  });
  const layer = McpClient.layerHttp({
    name: "effect-interop",
    version: "1",
    url: c.url,
    protocol: McpProtocol.v2025_11_25,
    timeout: "10 seconds",
  }).pipe(Layer.provide(FetchHttpClient.layer));
  const r = await Effect.runPromise(
    Effect.gen(function* () {
      const client = yield* McpClient.McpClient;
      const tools = yield* client.listTools();
      return yield* client.callTool({
        tool: tools[0],
        arguments: { path: "/workspace/guide.md", needle: "needle" },
      });
    }).pipe(Effect.provide(layer), Effect.scoped),
  );
  assert.deepEqual(r.structuredContent, { matches: ["needle one"] });
  save("effect-mcp-client.json", JSON.stringify(r, null, 2) + "\n");
});
