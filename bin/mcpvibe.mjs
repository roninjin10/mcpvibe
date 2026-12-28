#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { spawnSync, spawn } from "node:child_process";
import { build } from "esbuild";
import { analyze } from "../src/compiler.mjs";
import { isolated } from "../src/isolate.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const usage =
  "mcpvibe lower|check|build|inspect <file.mcp> ...\nmcpvibe serve <file.mcp> [--stdio | --http PORT]\nmcpvibe prompt";
const handlers = (m) => [...m.tools, ...m.resources, ...m.prompts];
const json = JSON.stringify;
function bundle(options) {
  return build({
    bundle: true,
    write: false,
    minify: true,
    logLevel: "silent",
    target: "es2022",
    ...options,
  }).then((r) => r.outputFiles[0].text);
}
function errors(file, result, output, temp) {
  return output
    .split("\n")
    .map((line) => {
      const m = /^(.*?)\((\d+),(\d+)\)(:.*)$/.exec(line);
      if (!m || path.resolve(m[1]) !== temp) return line;
      const n = Number(m[2]),
        c = Number(m[3]);
      const s = result.segments.find(
        ({ lowered: l }) =>
          l.line === n && c >= l.column && c < l.column + l.length,
      );
      return (
        file +
        "(" +
        n +
        "," +
        (s ? s.source.column + c - s.lowered.column : 1) +
        ")" +
        m[4]
      );
    })
    .join("\n");
}
function outputDirectory(file) {
  const relative = path.relative(process.cwd(), file);
  const stem = path.basename(file).slice(0, -4);
  if (!stem || stem === "." || stem === "..")
    throw Error("Expected a nonempty .mcp module name: " + file);
  const external = relative.startsWith(".." + path.sep) || path.isAbsolute(relative);
  return path.resolve("dist", external ? stem : relative.slice(0, -4));
}

// Resolve every destination before the first compiler invocation or write.
function planBuild(files) {
  const owners = new Map();
  return files.map((file) => {
    const out = outputDirectory(file);
    if (owners.has(out))
      throw Error(
        "Build output collision: " + owners.get(out) + " and " + file +
        " both target " + path.relative(process.cwd(), out),
      );
    owners.set(out, file);
    return { file, out };
  });
}

async function compile(file, cmd, out) {
  const source = fs.readFileSync(file, "utf8"),
    result = analyze({ fileName: file, source });
  if (result.diagnostics.length)
    throw Error(
      result.diagnostics
        .map(
          (d) =>
            file +
            "(" +
            d.line +
            "," +
            d.column +
            "): " +
            d.code +
            " " +
            d.message,
        )
        .join("\n"),
    );
  if (cmd === "lower") {
    process.stdout.write(result.code);
    return;
  }
  const abs = path.resolve(file),
    dir = path.dirname(abs);
  const temp = path.join(dir, ".mcpvibe-" + randomUUID() + ".vibe");
  const scratch = fs.mkdtempSync(path.join(process.cwd(), ".mcpvibe-"));
  try {
    fs.writeFileSync(temp, result.code, { flag: "wx" });
    const project = path.join(scratch, "tsconfig.json");
    // NodeNext resolves imports next to their original source file.
    fs.writeFileSync(
      project,
      json({
        compilerOptions: {
          target: "ES2022",
          module: "ESNext",
          moduleResolution: "Bundler",
          strict: true,
          rootDir: path.parse(abs).root,
          outDir: path.join(scratch, "js"),
          declaration: true,
          noEmitOnError: true,
          skipLibCheck: true,
          allowArbitraryExtensions: true,
          rewriteRelativeImportExtensions: true,
          types: ["node"],
          typeRoots: [
            path.dirname(
              path.dirname(
                fileURLToPath(import.meta.resolve("@types/node/package.json")),
              ),
            ),
          ],
        },
        vibe: { sidecarDir: path.join(scratch, "sidecars") },
        files: [temp],
      }),
    );
    const executable = path.join(
      path.dirname(fileURLToPath(import.meta.resolve("vibelang/package.json"))),
      "bin/vibelang",
    );
    const r = spawnSync(
      executable,
      [
        "-p",
        project,
        "--pretty",
        "false",
        ...(cmd === "check" ? ["--noEmit"] : []),
      ],
      { encoding: "utf8" },
    );
    if (r.error) throw r.error;
    if (r.status !== 0)
      throw Error(errors(file, result, r.stdout + r.stderr, temp));
    if (cmd === "check") {
      console.log("checked " + file);
      return;
    }
    const m = result.manifest;
    if (!m.server)
      throw Error("A runnable .mcp file requires a server declaration");
    const js = path.join(
      scratch,
      "js",
      path.relative(path.parse(abs).root, temp).replace(/\.vibe$/, ".js"),
    );
    const entry =
      "import * as program from " +
      json(js) +
      ";import {describe,run} from " +
      json(path.join(root, "src/guest.mjs")) +
      ";export function execute(p){return p.describe?describe(program,p.handlers):run(program,p.handler,p.args,p.keys)}";
    const guest = await bundle({
      stdin: { contents: entry, resolveDir: root },
      platform: "browser",
      format: "iife",
      globalName: "McpGuest",
      nodePaths: [path.join(root, "node_modules")],
    });
    const verifier = await bundle({
      entryPoints: [path.join(root, "src/validate-wire.mjs")],
      platform: "browser",
      format: "iife",
      globalName: "Wire",
    });
    const worker = await bundle({
      define: { MCPVIBE_VERIFIER: json(verifier) },
      entryPoints: [path.join(root, "src/worker.mjs")],
      platform: "node",
      format: "cjs",
    });
    const all = handlers(m);
    const schemas = await isolated(
      worker,
      guest,
      { describe: true, handlers: all },
      Date.now() + 10000,
      () => ({ ok: false, code: "permission_denied" }),
    );
    all.forEach((h, i) => {
      Object.assign(h, schemas[i]);
      if (h.inputSchema.type !== "object")
        throw Error(h.name + " requires an object input schema");
      if (m.tools.includes(h) && h.outputSchema.type !== "object") {
        h.valueSchema = h.outputSchema;
        h.outputSchema = {
          type: "object",
          properties: { result: h.valueSchema },
          required: ["result"],
          additionalProperties: false,
          ...(h.valueSchema.$defs ? { $defs: h.valueSchema.$defs } : {}),
        };
      }
    });
    m.audit = { sink: "stderr", format: "jsonl", beforeEgress: true };
    if (cmd === "inspect") {
      console.log(json(m, null, 2));
      return;
    }
    fs.mkdirSync(out, { recursive: true });
    const server = await bundle({
      stdin: {
        contents:
          "import {start} from " +
          json(path.join(root, "src/server.mjs")) +
          "; start(" +
          json(m) +
          "," +
          json(worker) +
          "," +
          json(guest) +
          ').catch(()=>{console.error("McpVibe startup failed");process.exitCode=1})',
        resolveDir: root,
      },
      platform: "node",
      format: "cjs",
    });
    const dest = path.join(out, "server.cjs");
    const write = (name, content) => {
      const stage = name + "." + randomUUID() + ".tmp";
      fs.writeFileSync(stage, content);
      fs.renameSync(stage, name);
    };
    write(
      path.join(out, path.basename(file, ".mcp") + ".js"),
      fs.readFileSync(js),
    );
    const sidecar = fs
      .readdirSync(path.join(scratch, "sidecars"), { recursive: true })
      .find(
        (x) => path.basename(x) === path.basename(temp, ".vibe") + ".d.vibe.ts",
      );
    if (!sidecar) throw Error("Vibe declaration sidecar missing");
    write(
      path.join(out, path.basename(file, ".mcp") + ".d.vibe.ts"),
      fs.readFileSync(path.join(scratch, "sidecars", sidecar)),
    );
    write(dest, server);
    if (cmd === "build") console.log(path.relative(process.cwd(), dest));
    return dest;
  } finally {
    fs.rmSync(temp, { force: true });
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}
async function main() {
  const [cmd, ...args] = process.argv.slice(2);
  if (!cmd || ["--help", "help", "-h"].includes(cmd)) {
    console.log(usage);
    return;
  }
  if (cmd === "prompt") {
    process.stdout.write(fs.readFileSync(path.join(root, "SKILL.md")));
    return;
  }
  if (
    !["lower", "check", "inspect", "build", "serve"].includes(cmd) ||
    !args.length
  )
    throw Error(usage);
  const files = cmd === "serve" ? args.slice(0, 1) : args;
  if (files.some((file) => !file.endsWith(".mcp")))
    throw Error("Expected a .mcp file");
  if (cmd === "serve") {
    const [file, ...flags] = args;
    if (
      flags.length &&
      !(flags.length === 1 && flags[0] === "--stdio") &&
      !(flags.length === 2 && flags[0] === "--http" && /^\d+$/.test(flags[1]))
    )
      throw Error(usage);
    const child = spawn(
      process.execPath,
      [await compile(file, cmd, outputDirectory(file)), ...flags],
      { stdio: "inherit" },
    );
    for (const sig of ["SIGTERM", "SIGINT"])
      process.once(sig, () => child.kill(sig));
    child.on("exit", (code, sig) => {
      process.exitCode = code ?? (sig ? 1 : 0);
    });
    return;
  }
  const jobs = cmd === "build" ? planBuild(args) : args.map((file) => ({ file }));
  for (const { file, out } of jobs) await compile(file, cmd, out);
}
main().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
