import { parentPort, workerData } from "node:worker_threads";
import variant from "@jitl/quickjs-singlefile-cjs-release-sync";
import { newQuickJSWASMModuleFromVariant } from "quickjs-emscripten-core";

const { guest, payload, shared, deadline } = workerData;
const words = new Int32Array(shared, 0, 2),
  bytes = new Uint8Array(shared, 8);
async function execute() {
  const engine = await newQuickJSWASMModuleFromVariant(variant);
  const runtime = engine.newRuntime();
  runtime.setMemoryLimit(32 * 1024 * 1024);
  runtime.setMaxStackSize(512 * 1024);
  runtime.setInterruptHandler(() => Date.now() >= deadline);
  const ctx = runtime.newContext();
  let remaining = payload.maxOperations ?? 0;
  const broker = ctx.newFunction("__broker", (raw) => {
    if (remaining === 0)
      return ctx.newString('{"ok":false,"code":"request_limit"}');
    remaining--;
    if (ctx.typeof(raw) !== "string")
      return ctx.newString('{"ok":false,"code":"invalid_operation"}');
    const request = ctx.getString(raw);
    if (Buffer.byteLength(request, "utf8") > 16384)
      return ctx.newString('{"ok":false,"code":"request_limit"}');
    Atomics.store(words, 0, 0);
    parentPort.postMessage({ request });
    Atomics.wait(words, 0, 0, Math.max(1, deadline - Date.now()));
    if (Atomics.load(words, 0) !== 1)
      return ctx.newString('{"ok":false,"code":"timeout"}');
    return ctx.newString(
      new TextDecoder().decode(bytes.subarray(0, Atomics.load(words, 1))),
    );
  });
  ctx.setProp(ctx.global, "__broker", broker);
  broker.dispose();
  function evalCode(code, context = ctx) {
    const r = context.evalCode(code);
    if (r.error) {
      // Build diagnostics have no vault. Runtime errors never carry guest text.
      let message = "handler_failed";
      if (payload.describe)
        message = String(
          context.dump(r.error)?.message ?? "schema evaluation failed",
        ).slice(0, 240);
      r.error.dispose();
      throw Error(message);
    }
    return r.value;
  }
  const verifier = payload.describe ? null : runtime.newContext();
  function accepts(schema, value) {
    const data = JSON.stringify([schema, value]);
    const checked = evalCode(
      "Wire.accepts(...JSON.parse(" + JSON.stringify(data) + "))",
      verifier,
    );
    try {
      return verifier.dump(checked) === true;
    } finally {
      checked.dispose();
    }
  }
  try {
    if (verifier) {
      evalCode(shims, verifier).dispose();
      evalCode(MCPVIBE_VERIFIER, verifier).dispose();
      if (!accepts(payload.handler.inputSchema, payload.args))
        return { ok: false, code: "invalid_arguments" };
    }
    evalCode(shims).dispose();
    evalCode(guest).dispose();
    const data = JSON.stringify(payload);
    evalCode(
      "Promise.resolve(McpGuest.execute(JSON.parse(" +
        JSON.stringify(data) +
        '))).then(x=>globalThis.__result=JSON.stringify(x),()=>globalThis.__result=\'{"ok":false,"code":"handler_failed"}\')',
    ).dispose();
    while (Date.now() < deadline) {
      const jobs = runtime.executePendingJobs(32);
      if (jobs.error) {
        jobs.error.dispose();
        throw Error("handler_failed");
      }
      const out = ctx.getProp(ctx.global, "__result");
      if (ctx.typeof(out) === "string") {
        const result = ctx.getString(out);
        out.dispose();
        if (Buffer.byteLength(result, "utf8") > 262144) {
          // Schema discovery expects an array. Handler calls use a result envelope.
          if (payload.describe) throw Error("response_limit");
          return { ok: false, code: "response_limit" };
        }
        const parsed = JSON.parse(result);
        if (verifier && typeof parsed?.ok !== "boolean")
          return { ok: false, code: "invalid_output" };
        if (
          verifier &&
          parsed?.ok === true &&
          !accepts(
            payload.handler.valueSchema ?? payload.handler.outputSchema,
            parsed.value,
          )
        )
          return { ok: false, code: "invalid_output" };
        if (
          verifier &&
          parsed?.detail !== undefined &&
          (!payload.handler.errorSchema ||
            !accepts(payload.handler.errorSchema, parsed.detail))
        )
          return { ok: false, code: "invalid_output" };
        return parsed;
      }
      out.dispose();
      evalCode("__tick()").dispose();
      if (!jobs.value) await new Promise((resolve) => setTimeout(resolve, 2));
    }
    throw Error("timeout");
  } finally {
    verifier?.dispose();
    ctx.dispose();
    runtime.dispose();
  }
}
// Timers run only while this request's bounded guest is alive.
const shims =
  "(" +
  function () {
    const timers = new Map();
    let id = 0;
    globalThis.setTimeout = (fn, ms = 0, ...args) => {
      if (timers.size >= 256) throw Error("timer_limit");
      timers.set(++id, { at: Date.now() + ms, fn: () => fn(...args) });
      return id;
    };
    globalThis.clearTimeout = (id) => timers.delete(id);
    globalThis.queueMicrotask = (fn) => Promise.resolve().then(fn);
    globalThis.__tick = () => {
      for (const [k, v] of Array.from(timers))
        if (v.at <= Date.now()) {
          timers.delete(k);
          v.fn();
        }
    };
    globalThis.console = {
      log() {},
      error() {},
      info() {},
      warn() {},
      debug() {},
    };
    globalThis.TextEncoder = class {
      encode(s) {
        return Uint8Array.from(unescape(encodeURIComponent(s)), (c) =>
          c.charCodeAt(0),
        );
      }
    };
    globalThis.TextDecoder = class {
      decode(a) {
        let s = "";
        for (const b of a ?? []) s += String.fromCharCode(b);
        return decodeURIComponent(escape(s));
      }
    };
  }.toString() +
  ")()";
execute().then(
  (result) => parentPort.postMessage({ result }),
  (err) =>
    parentPort.postMessage({
      failed: payload.describe ? err.message : "handler_failed",
    }),
);
