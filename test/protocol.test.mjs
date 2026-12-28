import test, { before } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { connect, headers } from "./client.mjs";

const file = "dist/test/fixtures/protocol/server.cjs";
before(() =>
  execFileSync(process.execPath, [
    "bin/mcpvibe.mjs",
    "build",
    "test/fixtures/protocol.mcp",
  ]),
);

test(
  "stdio answers ping during calls and queues calls above the limit",
  { timeout: 60000 },
  async (t) => {
    const child = spawn(process.execPath, [file, "--stdio"], {
      env: {
        PATH: process.env.PATH,
        NODE_NO_WARNINGS: "1",
      },
      stdio: ["pipe", "pipe", "pipe"],
    });
    t.after(() => child.kill());
    const closed = once(child, "close");
    let out = "",
      err = "";
    child.stdout.on("data", (chunk) => (out += chunk));
    child.stderr.on("data", (chunk) => (err += chunk));
    const calls = [1, 2, 3, 4, 5];
    const messages = [
      ...calls.map((id) => ({
        jsonrpc: "2.0",
        id,
        method: "tools/call",
        params: { name: "echo", arguments: {} },
      })),
      ...Array.from({ length: 70 }, (_, i) => ({
        jsonrpc: "2.0",
        id: "ping" + i,
        method: "ping",
      })),
    ];
    child.stdin.end(messages.map((m) => JSON.stringify(m) + "\n").join(""));
    await closed;
    const parse = (text) =>
      text
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
    const replies = parse(out);
    assert.equal(replies.length, messages.length);
    assert.equal(replies[0].id, "ping0");
    assert.equal(new Set(replies.map((r) => r.id)).size, messages.length);
    for (const id of calls)
      assert.equal(replies.find((r) => r.id === id).result.isError, false);
    const phases = parse(err)
      .filter(
        (e) => e.handler === "echo" && ["start", "finish"].includes(e.phase),
      )
      .map((e) => e.phase);
    assert.deepEqual(phases.slice(0, 5), [
      "start",
      "start",
      "start",
      "start",
      "finish",
    ]);
    assert.equal(phases.length, 10);
  },
);
for (const transport of ["stdio", "http"]) {
  test(
    transport + " preserves response limits and falsy declared error details",
    { timeout: 30000 },
    async (t) => {
      const c = await connect(t, file, transport);
      for (const [name, expected] of [
        ["oversized", { code: "response_limit" }],
        ["emptyFailure", { code: "declared_error", detail: "" }],
      ]) {
        const result = await c.call(name, {});
        assert.equal(result.isError, true, name);
        assert.deepEqual(JSON.parse(result.content[0].text), expected);
      }
      assert.deepEqual((await c.rpc("ping")).result, {});
    },
  );
  test(
    transport + " accepts batches only under protocol 2025-03-26",
    { timeout: 30000 },
    async (t) => {
      const c = await connect(t, file, transport, {}, false, "2025-03-26");
      const ping = (id) => ({ jsonrpc: "2.0", id, method: "ping" });
      const pong = (id) => ({ jsonrpc: "2.0", id, result: {} });
      const note = { jsonrpc: "2.0", method: "notifications/test" };
      const batch = (messages) => c.exchange(messages);
      assert.deepEqual(await batch([ping("a")]), [pong("a")]);
      assert.deepEqual(await batch([ping("a"), note, ping("b")]), [
        pong("a"),
        pong("b"),
      ]);
      const invalid = {
        jsonrpc: "2.0",
        id: null,
        error: { code: -32600, message: "Invalid Request" },
      };
      for (const malformed of [null, 7, { ...ping("bad"), jsonrpc: "1.0" }]) {
        assert.deepEqual(
          await batch([ping(0), malformed, note, ping("after")]),
          [pong(0), invalid, pong("after")],
        );
      }
      assert.equal(await c.exchange([note]), null);
      assert.equal((await batch([])).error.code, -32600);
      const init = { ...ping("i"), method: "initialize" };
      assert.equal((await batch([init])).error.code, -32600);
      assert.deepEqual((await c.rpc("ping")).result, {});
      const current = await connect(t, file, transport);
      if (transport === "http") {
        const legacy = { ...headers };
        delete legacy["mcp-protocol-version"];
        const response = await fetch(c.url, {
          method: "POST",
          headers: legacy,
          body: JSON.stringify([ping("b")]),
        });
        assert.deepEqual(await response.json(), [pong("b")]);
      }
      const rejected = await current.exchange([ping("a")]);
      assert.equal(rejected.error.code, -32600);
    },
  );
  test(
    transport + " prefers concrete resources and classifies handler failures",
    { timeout: 30000 },
    async (t) => {
      const c = await connect(t, file, transport);
      const readText = async (uri) =>
        (await c.rpc("resources/read", { uri })).result.contents[0].text;
      const expected = JSON.stringify({ text: 42 });
      assert.equal(await readText("workspace://answer"), expected);
      const answer = await c.rpc("prompts/get", { name: "answer" });
      assert.equal(answer.result.messages[0].content.text, expected);
      assert.equal(await readText("workspace://guide/index"), "concrete");
      assert.equal(await readText("workspace://guide/other"), "template:other");
      assert.equal(
        (await c.rpc("resources/read", { uri: "workspace://slow" })).error.code,
        -32603,
      );
      assert.equal(
        (await c.rpc("prompts/get", { name: "slow", arguments: {} })).error
          .code,
        -32603,
      );
      const invalid = await c.rpc("prompts/get", {
        name: "greet",
        arguments: {},
      });
      assert.equal(invalid.error.code, -32602);
      assert.equal(invalid.error.message, "invalid_arguments");
      assert.equal(
        (
          await c.rpc("prompts/get", {
            name: "greet",
            arguments: { name: "Ada" },
          })
        ).result.messages[0].content.text,
        "Hello Ada",
      );
      assert.deepEqual((await c.rpc("ping")).result, {});
    },
  );
}
