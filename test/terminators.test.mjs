import assert from "node:assert/strict";
import test from "node:test";
import { lower } from "../src/compiler.mjs";
import { lex } from "../src/lex.mjs";

for (const sep of ["\n", "\r\n", "\r", "\u2028", "\u2029"]) {
  test(`line comment ends at ${JSON.stringify(sep)} in source and template expressions`, () => {
    const source = ["// intro", 'const x = `${// comment', '  item}`;', 'egress allow ["bad"]'].join(sep);
    const { tokens, holes } = lex(source);
    assert.equal(tokens[0].v, "const");
    assert.equal(tokens[0].line, 2);
    const item = holes.find((t) => t.v === "item");
    assert.deepEqual([item?.line, item?.column], [3, 3]);
    const { diagnostics } = lower({ source });
    assert.deepEqual(diagnostics.map((d) => [d.code, d.line, d.column]), [["MV1001", 4, 14]]);
  });
}

test("lowering cannot merge adjacent source lines into one CRLF", () => {
  for (const body of [
    'const a = 1;\regress allow ["example.com"]\nconst b = 2;',
    'egress\rallow\n["example.com"] const b = 2;',
  ]) {
    const source = 'server Demo { version "1"; transport stdio; defaultPolicy deny }\n' + body;
    const result = lower({ source });
    assert.deepEqual(result.diagnostics, []);
    assert.equal(result.code.split(/\r\n|[\r\n]/).length, 4);
    const last = result.segments.at(-1);
    assert.equal(last.source.line, 4);
    assert.equal(last.lowered.line, 4);
  }
});

test("truncated string and template literals retain the complete source range", () => {
  for (const text of [
    '"open', "'open", "`unfinished", "`unfinished ${n + 1}", '"open\\', "`end\\", "'end\\",
  ]) {
    const { tokens } = lex(text);
    assert.deepEqual(tokens, [
      { v: text, start: 0, end: text.length, line: 1, column: 1 },
    ]);
  }
});

test("regexp flags stop at EOF and an incomplete regexp cannot cross a line", () => {
  for (const source of ["/abc/", "/[a-z]/giu"]) {
    const { tokens } = lex(source);
    assert.deepEqual(tokens.map((t) => t.v), [source]);
  }
  const { tokens } = lex("/broken\u2028name / 2");
  assert.deepEqual(tokens.map((t) => [t.v, t.line]), [
    ["/", 1], ["broken", 1], ["name", 2], ["/", 2], ["2", 2],
  ]);
});

test("nested interpolation braces stay balanced before an unfinished comment", () => {
  const source = '`result ${{ x: { y: 1 } }.x.y}` /* open';
  const { tokens, holes } = lex(source);
  assert.deepEqual(tokens.map((t) => t.v), [source.split(" /*")[0]]);
  assert.deepEqual(holes.map((t) => t.v), ["{", "x", ":", "{", "y", ":", "1", "}", "}", ".", "x", ".", "y", "}"]);
});
