import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";

test("benchmark verifies 3 examples and reports per-corpus latency", () => {
  const report = JSON.parse(
    execFileSync(process.execPath, ["bench/lower.mjs"], { encoding: "utf8" }),
  );
  assert.equal(report.benchmark, "mcpvibe/compiler");
  assert.equal(new Set(report.files).size, 3);
  assert.match(report.inputSha256, /^[0-9a-f]{64}$/);
  assert.ok(report.firstMs > 0);
  assert.equal(report.warmups, 15);
  const samples = report.samplesMs.toSorted((a, b) => a - b);
  assert.equal(samples.length, 31);
  assert.ok(samples.every((ms) => Number.isFinite(ms) && ms > 0));
  assert.equal(report.medianMs, samples[15]);
  assert.equal(report.p95Ms, samples[29]);
});
