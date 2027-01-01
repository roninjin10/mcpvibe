import assert from "node:assert/strict";
import test from "node:test";
import { isDeepStrictEqual } from "node:util";
import { analyze } from "mcpvibe/compiler";

const server = 'server Docs { version "1"; transport stdio; defaultPolicy deny }';
const root = "workspace://docs/";

function resource(name, uri, params = []) {
  const fields = params.map((key) => key + ": string").join("; ");
  return `resource ${JSON.stringify(uri)} as ${name} { input { ${fields} } output string; run(args) { return "ok" } }`;
}

function* routes(parts = [], params = []) {
  if (parts.length) yield { parts, params };
  if (parts.length === 3) return;
  for (const literal of ["a", "b"]) {
    yield* routes([...parts, literal], params);
  }
  for (const key of ["id", "_2", "X"]) {
    if (params.includes(key)) continue;
    yield* routes([...parts, "{" + key + "}"], [...params, key]);
  }
}

// Each variable independently takes both literal values. A difference at
// any component then has a concrete witness, even for overlapping routes.
function expand(parts) {
  let paths = [""];
  for (const part of parts) {
    const values = part.startsWith("{") ? ["a", "b"] : [part];
    paths = paths.flatMap((p) => values.map((v) => p + "/" + v));
  }
  return new Set(paths);
}

test("resource routes collide exactly when they match the same concrete paths", () => {
  const cases = Array.from(routes(), ({ parts, params }) => {
    const uri = root + parts.join("/");
    return {
      uri,
      matches: expand(parts),
      first: resource("first", uri, params),
      second: resource("second", uri, params),
    };
  });
  assert.equal(new Set(cases.map((r) => r.uri)).size, 113);
  let duplicates = 0;
  for (const a of cases) {
    for (const b of cases) {
      const source = [server, a.first, b.second].join("\n");
      const { diagnostics, manifest } = analyze({ source });
      if (isDeepStrictEqual(a.matches, b.matches)) {
        duplicates++;
        assert.deepEqual(diagnostics, [{
          code: "MV1000",
          message: "Duplicate resource URI " + b.uri,
          line: 3,
          column: 10,
        }], source);
      } else {
        assert.deepEqual(diagnostics, [], source);
        assert.deepEqual(
          manifest.resources.map(({ name, uri }) => [name, uri]),
          [["first", a.uri], ["second", b.uri]],
          source,
        );
      }
    }
  }
  assert.equal(duplicates, 455);
});

test("a route stays registered across declarations and equivalent string escapes", () => {
  const source = [
    server,
    String.raw`resource "workspace://docs/\u0061/{id}" as page {
      input { id: string } output string; run(q) { return q.id }
    }`,
    resource("archive", "workspace://archive/a/{id}", ["id"]),
    resource("other", "workspace://docs/a/{name}", ["name"]),
  ].join("\n");
  assert.deepEqual(analyze({ source }).diagnostics, [{
    code: "MV1000",
    message: "Duplicate resource URI workspace://docs/a/{name}",
    line: 6,
    column: 10,
  }]);
});

test("an invalid escape is diagnosed at the URI before template validation", () => {
  const source = [
    server,
    String.raw`  resource "workspace://docs/\u00zz/{id}" as page {
      input { id: string } output string; run(q) { return q.id }
    }`,
  ].join("\n");
  assert.deepEqual(analyze({ source }).diagnostics, [
    { code: "MV1000", message: "Invalid string", line: 2, column: 12 },
  ]);
});

test("resource URI length and parameter count limits are inclusive and independent", () => {
  for (const count of [16, 17]) {
    const params = Array.from({ length: count }, (_, i) => "p" + i);
    const suffix = params.map((key) => "/{" + key + "}").join("");
    for (const length of [2048, 2049]) {
      const uri = root.padEnd(length - suffix.length, "a") + suffix;
      const source = server + "\n" + resource("page", uri, params);
      const { diagnostics, manifest } = analyze({ source });
      const label = `${count} variables, ${length} characters`;
      if (count === 16 && length === 2048) {
        assert.deepEqual(diagnostics, [], label);
        assert.equal(manifest.resources[0].uri, uri, label);
      } else {
        assert.deepEqual(diagnostics.map((d) => d.code), ["MV1000"], label);
      }
    }
  }
});

test("resource parameters must be distinct identifiers filling whole components", () => {
  for (const path of [
    "{id}/a/{id}", "prefix{id}", "{id}.md", "{a}{b}", "{}", "{2id}", "{a-b}",
  ]) {
    const source = server + "\n" + resource("page", root + path);
    const { diagnostics } = analyze({ source });
    assert.deepEqual(diagnostics.map((d) => d.code), ["MV1000"], path);
  }
});
