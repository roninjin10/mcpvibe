import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";
import { lower } from "../src/compiler.mjs";

test("the documented .mcp examples lower to VibeLang without diagnostics", () => {
  const examples = readdirSync("examples").filter(name => name.endsWith(".mcp"));
  const guide = readFileSync("README.md", "utf8");
  for (const file of ["sql-analyst.mcp", "stripe-gateway.mcp", "workspace-reader.mcp"]) {
    assert.ok(guide.includes(file), "missing README example " + file);
    assert.ok(examples.includes(file), "missing example file " + file);
  }
  for (const name of examples) {
    const fileName = "examples/" + name;
    const source = readFileSync(fileName, "utf8");
    const result = lower({ fileName, source });
    assert.deepEqual(result.diagnostics, [], fileName);
    assert.ok(result.code.trim(), fileName);
    assert.notEqual(result.code, source, fileName);
  }
});

test("Docs: A secret cannot declare an empty list of HTTP methods. The compiler reports `MV1002`.", () => {
  const fileName = "test/fixtures/bad-methods.mcp";
  const source = readFileSync(fileName, "utf8");
  const { diagnostics } = lower({ fileName, source });
  assert.ok(diagnostics.some(d => d.code === "MV1002" && d.line === 10),
    JSON.stringify(diagnostics));
});
