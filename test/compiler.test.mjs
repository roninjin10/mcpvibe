import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { lower } from "../src/compiler.mjs";
import * as compiler from "mcpvibe/compiler";
import { api, lowered, manifest } from "./fixtures/compiler-consumer.ts";

const cli = (...args) =>
  spawnSync(process.execPath, ["bin/mcpvibe.mjs", ...args], {
    encoding: "utf8",
  });
const read = (file) => fs.readFileSync(file, "utf8");
test("the TypeScript compiler consumer sees all runtime exports", (t) => {
  assert.deepEqual(Object.keys(api).sort(), Object.keys(compiler).sort());
  assert.deepEqual(lowered.diagnostics, []);
  assert.equal(manifest.server.name, "Demo");
  const dir = fs.mkdtempSync("consumer-");
  t.after(() => fs.rmSync(dir, { recursive: true }));
  // Pass the same consumer through the pinned Vibe TypeScript checker.
  const file = path.join(dir, "consumer.mcp");
  fs.copyFileSync("test/fixtures/compiler-consumer.ts", file);
  const result = cli("check", file);
  assert.equal(result.status, 0, result.stderr);
});

test("build rejects colliding external destinations before writing any output", (t) => {
  const dir = fs.mkdtempSync("build-");
  t.after(() => fs.rmSync(dir, { recursive: true }));
  for (const folder of ["a", "b", "work"]) fs.mkdirSync(path.join(dir, folder));
  for (const folder of ["a", "b"])
    fs.copyFileSync("test/fixtures/protocol.mcp", path.join(dir, folder, "demo.mcp"));
  const cwd = path.join(dir, "work");
  const result = spawnSync(
    process.execPath,
    [path.resolve("bin/mcpvibe.mjs"), "build", "../a/demo.mcp", "../b/demo.mcp"],
    { cwd, encoding: "utf8" },
  );
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Build output collision: .*a\/demo\.mcp.*b\/demo\.mcp/);
  assert.deepEqual(fs.readdirSync(cwd), []);
});

test("a duplicate resource route points to the second URI", () => {
  for (const [first, second] of [
    ["workspace://guide", "workspace://guide"],
    ["workspace://guide/{id}", "workspace://guide/{name}"],
  ]) {
    const source = [
      'server Demo { version "1"; transport stdio; defaultPolicy deny }',
      `resource "${first}" as first { input {} output string; run(x) { return "a" } }`,
      `resource "${second}" as second { input {} output string; run(x) { return "b" } }`,
    ].join("\n");
    assert.deepEqual(lower({ source }).diagnostics, [{
      line: 3,
      column: 10,
      code: "MV1000",
      message: "Duplicate resource URI " + second,
    }]);
  }
});

test("ordinary Vibe and contextual names pass through byte-for-byte", () => {
  const source = [
    'const tool = {server: "secret"}',
    "schema X { tool: string }",
    "export effect function prompt(n: number) { return try succeed(n) }",
    '/* tool ignored "x" { } */',
    "const template = " +
      String.fromCharCode(96) +
      'tool x "brace" { }' +
      String.fromCharCode(96),
  ].join("\r\n");
  const r = lower({ source, fileName: "pure.mcp" });
  assert.equal(r.code, source);
  assert.deepEqual(r.diagnostics, []);
});
test("every VIP-84 segment reproduces its source substring, including CRLF and shifted same-line code", () => {
  for (const f of fs.readdirSync("examples")) {
    const source = read("examples/" + f).replaceAll("\n", "\r\n");
    const r = lower({ source, fileName: f }),
      before = source.split("\n"),
      after = r.code.split("\n");
    assert.equal(before.length, after.length);
    assert.deepEqual(r.diagnostics, []);
    for (const { source: s, lowered: l } of r.segments) {
      assert.equal(l.line, s.line);
      assert.equal(
        after[l.line - 1].slice(l.column - 1, l.column - 1 + l.length),
        before[s.line - 1].slice(s.column - 1, s.column - 1 + s.length),
      );
    }
    assert.ok(
      r.segments.some(({ source: s }) => before[s.line - 1].includes("return")),
    );
  }
});
for (const [file, expected] of Object.entries({
  host: "MV1001",
  methods: "MV1002",
  policy: "MV1003",
  secret: "MV1004",
  unlisted: "MV1004",
  env: "error EK4402:",
  node: "error EK4402:",
  throw: "EK0401",
  type: "TS2322",
})) {
  test("compiler refuses " + file, () => {
    const name = "test/fixtures/bad-" + file + ".mcp",
      r = cli("check", name);
    assert.notEqual(r.status, 0);
    assert.ok(r.stderr.includes(expected), r.stderr);
    assert.ok(r.stderr.includes(name + "("), r.stderr);
    if (file === "type")
      assert.match(r.stderr, /bad-type\.mcp\(7,11\).*TS2322/);
  });
}
test("only exact HTTPS DNS audiences are accepted", () => {
  const source = read("test/fixtures/bad-host.mcp");
  for (const host of [
    "*",
    "http://api.example.com",
    "api.example.com:8080",
    "127.0.0.1",
    "api.example.com/route",
  ]) {
    assert.ok(
      lower({ source: source.replace("*.example.com", host) }).diagnostics.some(
        (d) => d.code === "MV1001",
      ),
    );
  }
});
test("references inside interpolations are checked while ordinary property names remain contextual", () => {
  const source = read("test/fixtures/bad-secret.mcp");
  const quote = String.fromCharCode(96);
  const interpolated = source.replace(
    "secrets.MISSING",
    quote + "key=" + "$" + "{secrets.MISSING}" + quote,
  );
  assert.ok(
    lower({ source: interpolated }).diagnostics.some(
      (d) => d.code === "MV1004" && d.line === 7,
    ),
  );
  assert.deepEqual(
    lower({ source: source.replace("secrets.MISSING", "input.secrets") })
      .diagnostics,
    [],
  );
});

test("egress accepts 16 hosts but rejects empty and oversized lists", () => {
  for (const [count, expected] of [
    [0, ["MV1001"]],
    [16, []],
    [17, ["MV1001"]],
  ]) {
    const hosts = Array.from({ length: count }, (_, i) => "api" + i + ".example.com");
    const r = lower({ source: "egress allow " + JSON.stringify(hosts) });
    assert.deepEqual(
      r.diagnostics.filter((d) => d.code === "MV1001").map((d) => d.code),
      expected,
      "host count: " + count,
    );
  }
});

test("a second egress declaration is reported as a duplicate", () => {
  const source = [
    'egress allow ["api.example.com"]',
    'egress allow ["other.example.com"]',
  ].join("\n");
  const r = lower({ source });
  assert.deepEqual(
    r.diagnostics.map(({ line, code, message }) => ({ line, code, message })),
    [{ line: 2, code: "MV1000", message: "Duplicate egress" }],
  );
});

test("diagnostic columns include Unicode whitespace after multiline trivia", () => {
  const source = [
    'egress allow ["api.example.com"]',
    "",
    "  /* block",
    "     comment */",
    '\t\u00a0  egress allow ["example.com"]',
  ].join("\r\n");
  assert.deepEqual(lower({ source }).diagnostics, [
    { line: 5, column: 5, code: "MV1000", message: "Duplicate egress" },
  ]);
});
