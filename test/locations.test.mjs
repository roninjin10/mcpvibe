import test from "node:test";
import assert from "node:assert/strict";
import { lower } from "../src/compiler.mjs";
import { lex } from "../src/lex.mjs";

const SEEDS = Array.from({ length: 128 }, (_, i) => i + 1);
const TRIVIA = [
  " ",
  "\t ",
  "\n",
  "\r\n",
  "\r",
  "\u2028",
  "\u2029",
  ' /* } 😀 " ` */ ',
  "/* first\r\n * 😀 { second\n */",
  "// it's { 😀 `\n",
  "// tool \" }\r\n",
];
// Odd entries are the words and strings inside interpolations.
const TEMPLATE = [
  "`😀\r\n\\${no}${ ",
  "left",
  " /* } 😀 */ + ",
  '"}😀"',
  " + `in\n${",
  "deep",
  "}\n`}😀`",
];
const ATOMS = [
  ["name"],
  ["$x_9"],
  ["{", "}"],
  ["=>"],
  ['"a\\"😀}//"'],
  ["'\\\\'"],
  ["=", '/[/"}]\\/+/gu'],
  [TEMPLATE],
];

function random(seed) {
  let state = seed;
  return (xs) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return xs[Math.floor((state / 2 ** 32) * xs.length)];
  };
}
// The oracle rescans the source prefix, in UTF-16 units, for every location.
function locate(source, v, start) {
  const lines = source.slice(0, start).replaceAll("\r\n", "\n").split(/[\r\n\u2028\u2029]/);
  return {
    v,
    start,
    end: start + v.length,
    line: lines.length,
    column: lines.at(-1).length + 1,
  };
}
const offset = (text, { line, column }) =>
  text.split(/(?<=\n|\u2028|\u2029|\r(?!\n))/)
    .slice(0, line - 1)
    .reduce((n, s) => n + s.length, column - 1);

test("tokens and interpolation tokens have exact UTF-16 spans and locations", () => {
  for (const seed of SEEDS) {
    const pick = random(seed),
      tokens = [],
      holes = [];
    let source = pick(TRIVIA);
    // Every atom appears at least once, then in a seeded order.
    const atoms = [...ATOMS, ...Array.from({ length: 16 }, () => pick(ATOMS))];
    for (const token of atoms.flat()) {
      const parts = [token].flat();
      tokens.push([parts.join(""), source.length]);
      parts.forEach((part, i) => {
        if (i % 2) holes.push([part, source.length]);
        source += part;
      });
      source += pick(TRIVIA);
    }
    const expected = (xs) => xs.map(([v, start]) => locate(source, v, start));
    const actual = lex(source),
      message = "seed " + seed + ": " + JSON.stringify(source);
    assert.deepEqual(actual.tokens, expected(tokens), message);
    assert.deepEqual(
      actual.holes
        .filter(({ v }) => /^[\w"]/.test(v))
        .sort((a, b) => a.start - b.start),
      expected(holes),
      message,
    );
  }
});

test("lowering maps every copied character and no replaced character", () => {
  const server =
    'server Demo { version "1" ; transport stdio ; defaultPolicy deny }';
  const gateway = lower({ source: server }).code;
  for (const seed of SEEDS) {
    const pick = random(seed),
      pairs = [];
    let source = "",
      code = "";
    const gap = () => pick(TRIVIA);
    const spaced = (tokens) => tokens.reduce((s, token) => s + gap() + token);
    function separate(text) {
      if (code.endsWith("\r") && text.startsWith("\n")) code += " ";
    }
    function copy(text) {
      separate(text);
      for (let i = 0; i < text.length; i++)
        if (!/[\r\n\u2028\u2029]/.test(text[i])) pairs.push([code.length + i, source.length + i]);
      source += text;
      code += text;
    }
    function replace(text, value = "") {
      source += text;
      code += value;
      // Keep a space on a line whose removal would coalesce two separators.
      for (const br of text.match(/\r\n|[\r\n\u2028\u2029]/g) ?? []) {
        separate(br);
        code += br;
      }
    }
    copy(gap());
    replace(spaced(server.split(" ")), gateway);
    copy(gap());
    replace(spaced(["egress", "allow", "[", '"api.example.com"', "]"]));
    copy(gap() + '\nconst before = "tool 😀 {"; ');
    replace(spaced(["tool", "echo", '"Echo 😀"', "{"]));
    copy(gap());
    replace("readonly");
    copy(gap());
    replace(";");
    copy(gap());
    replace("input", "export schema Mv_tool_echoInput");
    copy(gap() + spaced(["{", "text", ":", "string", "}"]) + gap());
    replace("output", "export schema Mv_tool_echoOutput");
    copy(gap() + spaced(["{", "ok", ":", "string", "}"]) + gap());
    replace(
      spaced(["run", "(", "input", ")"]),
      "export effect function Mv_tool_echo(input: Mv_tool_echoInput, secrets: {}): Mv_tool_echoOutput!MvGatewayFault!MvScope ",
    );
    const body = ["{", "const", "out", "=", TEMPLATE.join(""), ";"];
    copy(gap() + spaced([...body, "return { ok: out }", "}"]) + gap());
    replace("}");
    copy(gap() + 'const after = "😀"' + gap());

    const r = lower({ source, fileName: "generated.mcp" }),
      message = "seed " + seed + ": " + JSON.stringify(source);
    assert.deepEqual(r.diagnostics, [], message);
    assert.equal(r.code, code, message);
    const mapped = r.segments.flatMap(({ source: s, lowered: l }) => {
      assert.equal(s.length, l.length, message);
      const from = offset(source, s),
        to = offset(r.code, l);
      return Array.from({ length: s.length }, (_, i) => [to + i, from + i]);
    });
    assert.deepEqual(mapped, pairs, message);
  }
});

test("diagnostics after comments and astral strings use UTF-16 columns", () => {
  for (const seed of SEEDS) {
    const pick = random(seed);
    const prefix =
      pick(TRIVIA) + pick(TRIVIA) + 'const s = "😀"; egress allow ';
    const source = prefix + '["bad"]';
    const { line, column } = locate(source, "[", prefix.length);
    assert.deepEqual(
      lower({ source }).diagnostics.map((d) => [d.code, d.line, d.column]),
      [["MV1001", line, column]],
      "seed " + seed + ": " + JSON.stringify(source),
    );
  }
});
