import test from "node:test";
import assert from "node:assert/strict";
import { lower } from "../src/compiler.mjs";
import { authorities } from "../src/authority.mjs";

test("regex literals after an arrow do not disturb declaration boundaries", () => {
  for (const regex of ["/{/", "/}/", '/"/']) {
    const source = [
      'server Demo { version "1"; transport stdio; defaultPolicy deny }',
      'tool match "Match text" {',
      "  readonly",
      "  input { text: string }",
      "  output { ok: boolean }",
      "  run(input) { return { ok: [input.text].some(x => " +
        regex +
        ".test(x)) } }",
      "}",
    ].join("\n");
    const r = lower({ source, fileName: "regex.mcp" });
    assert.deepEqual(r.diagnostics, [], regex);
    assert.ok(r.code.includes("x => " + regex + ".test(x)"));
  }
});

test("an empty HTTP path is rejected", () => {
  const r = lower({
    source:
      'server Demo { version "1"; transport http ""; defaultPolicy deny }',
    fileName: "path.mcp",
  });
  assert.deepEqual(
    r.diagnostics.map((d) => d.code),
    ["MV1000"],
  );
});

test("policy diagnostics point at the offending list", () => {
  for (const [declaration, code, column] of [
    ['egress allow ["*.example.com"]', "MV1001", 14],
    ['capability allow ["bad"] deny []', "MV1003", 18],
    ['capability allow [] deny ["bad"]', "MV1003", 26],
  ]) {
    const { diagnostics } = lower({
      source: declaration + "\nschema Next { value: string }",
      fileName: "policy.mcp",
    });
    assert.deepEqual(
      diagnostics.map((d) => [d.code, d.line, d.column]),
      [[code, 1, column]],
    );
  }
});

test("the default HTTP port may be omitted from the loopback authority", () => {
  assert.deepEqual(authorities(80).sort(), [
    "127.0.0.1",
    "127.0.0.1:80",
    "localhost",
    "localhost:80",
  ]);
  assert.deepEqual(authorities(3000), ["127.0.0.1:3000", "localhost:3000"]);
});
