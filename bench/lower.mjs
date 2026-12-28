import assert from "node:assert/strict";
import { hash } from "node:crypto";
import { readFileSync } from "node:fs";

const files = [
  "examples/sql-analyst.mcp",
  "examples/stripe-gateway.mcp",
  "examples/workspace-reader.mcp",
];
const inputs = files.map((fileName) => ({
  fileName,
  source: readFileSync(fileName, "utf8").replaceAll("\r\n", "\n"),
}));

const cpu = process.cpuUsage();
const start = performance.now();
const { lower } = await import("mcpvibe/compiler");
const run = () => inputs.map((input) => lower(input));
const first = run();
const firstMs = performance.now() - start;
const { user, system } = process.cpuUsage(cpu);

for (const [i, { code, diagnostics }] of first.entries()) {
  assert.deepEqual(diagnostics, [], files[i]);
  assert.ok(code.trim() && code !== inputs[i].source, files[i]);
}
const digest = (results) => hash("sha256", JSON.stringify(results));
const outputSha256 = digest(first);
// Verify the generated code and source mappings against the reference output.
assert.equal(
  outputSha256,
  "79411813f3546cdad08f70a8496c3af83bcf9f6b484f982a80c8a2bf4398cda4",
);

const warmups = 15;
for (let i = 0; i < warmups; i++) assert.equal(digest(run()), outputSha256);
const samplesMs = Array.from({ length: 31 }, () => {
  const before = performance.now();
  const results = run();
  const elapsed = performance.now() - before;
  assert.equal(digest(results), outputSha256);
  return elapsed;
});
const sorted = samplesMs.toSorted((a, b) => a - b);
console.log(
  JSON.stringify({
    benchmark: "mcpvibe/compiler",
    node: process.version,
    platform: process.platform,
    arch: process.arch,
    files,
    inputSha256: digest(inputs),
    outputSha256,
    firstMs,
    firstCpuMs: (user + system) / 1000,
    warmups,
    medianMs: sorted[Math.floor(sorted.length / 2)],
    p95Ms: sorted[Math.ceil(sorted.length * 0.95) - 1],
    samplesMs,
  }),
);
