import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const protocol = process.argv.includes("--protocol");
const dir = path.resolve(
  process.env.MCPVIBE_EVIDENCE ?? "docs/evidence",
  protocol ? "protocol" : ".",
);
fs.mkdirSync(dir, { recursive: true });
function run(command, args, expected = 0) {
  const r = spawnSync(command, args, {
    encoding: "utf8",
    env: { ...process.env, MCPVIBE_EVIDENCE: dir },
    maxBuffer: 4 * 1024 * 1024,
  });
  if (r.error) throw r.error;
  if (r.status !== expected)
    throw Error(command + " exited " + r.status + "\n" + r.stdout + r.stderr);
  return r.stdout + r.stderr;
}
function save(file, text) {
  fs.writeFileSync(path.join(dir, file), text);
}
const versions = Object.fromEntries(
  ["vibelang", "vibelang-runtime", "effect", "quickjs-emscripten-core"].map(
    (n) => [
      n,
      JSON.parse(fs.readFileSync("node_modules/" + n + "/package.json", "utf8"))
        .version,
    ],
  ),
);
save(
  "toolchain.json",
  JSON.stringify(
    {
      node: process.version,
      platform: process.platform,
      arch: process.arch,
      packages: versions,
    },
    null,
    2,
  ) + "\n",
);
if (protocol) {
  const tap = run(process.execPath, [
    "--test",
    "--test-reporter=tap",
    "test/protocol.test.mjs",
    "test/regression.test.mjs",
  ]);
  save("tests.tap", tap);
  console.log(tap.slice(tap.lastIndexOf("# tests ")));
  process.exit(0);
}
const cli = (cmd, file, expected) =>
  run(process.execPath, ["bin/mcpvibe.mjs", cmd, file], expected);
for (const f of fs
  .readdirSync("examples")
  .filter((f) => f.endsWith(".mcp"))
  .sort())
  save(f.replace(".mcp", ".manifest.json"), cli("inspect", "examples/" + f));
let negatives = "";
for (const f of fs
  .readdirSync("test/fixtures")
  .filter((f) => f.startsWith("bad-"))
  .sort()) {
  negatives +=
    "$ mcpvibe check test/fixtures/" +
    f +
    "\n" +
    cli("check", "test/fixtures/" + f, 1) +
    "\n";
}
save("compiler-diagnostics.txt", negatives.trimEnd() + "\n");
const tests = fs
  .readdirSync("test")
  .filter((f) => f.endsWith(".test.mjs"))
  .map((f) => "test/" + f);
const tap = run(process.execPath, ["--test", "--test-reporter=tap", ...tests]);
save("tests.tap", tap);
console.log(
  tap
    .split("\n")
    .filter((s) => /^# (tests|pass|fail|duration_ms)\b/.test(s))
    .join("\n"),
);
