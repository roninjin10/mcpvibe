import assert from "node:assert/strict";
import test from "node:test";
import { analyze } from "mcpvibe/compiler";

const server = 'server Docs { version "1"; transport stdio; defaultPolicy deny }';

test("same-named handlers keep separate schema bindings and deadlines", () => {
  const source = `${server}
    schema Query { id: string }
    schema Reply { text: string }
    tool page "Look up a page" {
      readonly
      timeout "30 seconds"
      run(q) { return { text: q.id } }
      input Query
      output Reply
      errors Missing { id: string }
    }
    resource "workspace://docs/{id}" as page {
      input { id: string }
      output { text: string }
      run(q) { return { text: q.id } }
    }
    prompt page "Prepare a page" {
      input Query; output string | number; errors string
      run(q) { return q.id }
      timeout "1 millisecond"
    }`;
  const { diagnostics, manifest } = analyze({ source });
  assert.deepEqual(diagnostics, []);
  for (const [handlers, symbol, error, timeout] of [
    [manifest.tools, "Mv_tool_page", "Missing", 30000],
    [manifest.resources, "Mv_resource_page", undefined, 5000],
    [manifest.prompts, "Mv_prompt_page", "Mv_prompt_pageError", 1],
  ]) {
    assert.equal(handlers.length, 1, symbol);
    const [handler] = handlers;
    assert.equal(handler.name, "page");
    assert.equal(handler.symbol, symbol);
    assert.equal(handler.input, symbol + "Input");
    assert.equal(handler.output, symbol + "Output");
    assert.equal(handler.errors, error, symbol);
    assert.equal(handler.timeoutMs, timeout, symbol);
    assert.equal(handler.tier, "read", symbol);
    assert.deepEqual(handler.capabilities, [], symbol);
  }
});

test("tools reject incomplete or conflicting tier declarations", () => {
  for (const fields of [
    'tier "read"',
    'tier "write"',
    'tier "irreversible"',
    "capabilities []",
    'readonly; tier "read"; capabilities []',
    'tier "write"; capabilities []; readonly',
  ]) {
    const source = `${server}
tool page "Page" { ${fields}; input {}; output string; run(q) { return "done" } }`;
    const { diagnostics } = analyze({ source });
    assert.deepEqual(
      diagnostics.map(({ code, line, column }) => [code, line, column]),
      [["MV1003", 2, 1]],
      fields,
    );
  }
});

test("read tiers accept exactly the subsets of read operations", () => {
  const reads = ["fs:read:/workspace/a", "net:get:example.com", "sql:read:sales"];
  const operations = [
    ...reads,
    "fs:write:/workspace/a",
    "net:post:example.com",
    "proc:spawn:example",
  ];
  for (let mask = 0; mask < 2 ** operations.length; mask++) {
    const grants = operations.filter((_, i) => mask & (1 << i));
    const readOnly = grants.every((grant) => reads.includes(grant));
    for (const [start, collection, tier] of [
      ['tool page "Page" { readonly;', "tools", "read"],
      ['tool page "Page" { tier "read";', "tools", "read"],
      ['tool page "Page" { tier "write";', "tools", "write"],
      ['tool page "Page" { tier "irreversible";', "tools", "irreversible"],
      ['resource "workspace://docs" as page {', "resources", "read"],
      ['prompt page "Page" {', "prompts", "read"],
    ]) {
      const source = `${server}
${start} capabilities ${JSON.stringify(grants)}
  input {}; output string; run(q) { return "done" }
}`;
      const { diagnostics, manifest } = analyze({ source });
      if (tier === "read" && !readOnly) {
        assert.deepEqual(
          diagnostics.map(({ code, line, column }) => [code, line, column]),
          [["MV1003", 2, 1]],
          source,
        );
      } else {
        assert.deepEqual(diagnostics, [], source);
        const [handler] = manifest[collection];
        assert.equal(handler.tier, tier, source);
        assert.deepEqual(handler.capabilities, grants, source);
      }
    }
  }
});

function withTimeout(duration) {
  const source = `${server}
    tool waitForPage "Wait for a page" {
      readonly; timeout ${JSON.stringify(duration)}
      input {}; output string; run(q) { return "done" }
    }`;
  return analyze({ source });
}

test("whole seconds and both millisecond spellings agree throughout the deadline range", () => {
  for (let seconds = 1; seconds <= 30; seconds++) {
    const ms = seconds * 1000;
    for (const duration of [
      seconds + (seconds === 1 ? " second" : " seconds"),
      ms + " milliseconds",
      ms + " ms",
    ]) {
      const { diagnostics, manifest } = withTimeout(duration);
      assert.deepEqual(diagnostics, [], duration);
      assert.equal(manifest.tools[0].timeoutMs, ms, duration);
    }
  }
  for (const ms of [1, 999, 1001, 29999]) {
    const { diagnostics, manifest } = withTimeout(ms + " ms");
    assert.deepEqual(diagnostics, [], String(ms));
    assert.equal(manifest.tools[0].timeoutMs, ms);
  }
});

test("timeouts reject out-of-range values, fractions and ambiguous units", () => {
  for (const duration of [
    "0 ms", "-1 ms", "30001 ms", "31 seconds", "1.5 seconds", "1", "1 s", "1 ms extra",
  ]) {
    const { diagnostics } = withTimeout(duration);
    assert.deepEqual(
      diagnostics.map(({ code, message }) => [code, message]),
      [["MV1000", "Timeout must be between 1 ms and 30 seconds"]],
      duration,
    );
  }
});
