import fs from "node:fs";
import { randomUUID } from "node:crypto";
import { open, stat } from "node:fs/promises";
import path from "node:path";
import { Effect, Layer, Stream } from "effect";
import * as Http from "effect/http/HttpClientRequest";
import * as FetchClient from "effect/http/FetchHttpClient";
import * as Cap from "vibelang-runtime/experimental/Capability";
import * as Secrets from "vibelang-runtime/experimental/Secrets";
import { isolated } from "./isolate.mjs";

const deny = () => {
  throw Error("permission_denied");
};
const limit = 65536;
export function audit(entry) {
  fs.writeSync(2, JSON.stringify({ event: "mcpvibe", ...entry }) + "\n");
}
function invocationAudit(handler) {
  const started = performance.now();
  const context = {
    invocationId: randomUUID(),
    handler: handler.name,
    tier: handler.tier,
  };
  return (entry) =>
    audit({
      ...context,
      ...entry,
      elapsedMs: Math.floor(performance.now() - started),
    });
}
export function rejectBusy(handler) {
  const code = "server_busy";
  invocationAudit(handler)({ phase: "reject", outcome: code });
  return { ok: false, code };
}
const operations = new Map([
  ["read", "fs:read"],
  ["sales", "sql:read"],
  ["request", "net:request"],
]);
const known = new Set([
  "permission_denied",
  "request_limit",
  "response_limit",
  "invalid_arguments",
  "invalid_output",
  "declared_error",
  "timeout",
  "handler_failed",
  "upstream_error",
  "operation_failed",
]);
function check(policy, handler, action) {
  // VIP-58 has no SQL action. Use its read-only named-memory action in a
  // disjoint namespace. The language admits no memory:* capabilities.
  const native = (s) => s.replace(/^sql:read:/, "memory:read:sql/");
  const allowed = (p) =>
    Cap.evaluate(
      { allow: p.allow.map(native), deny: p.deny.map(native) },
      native(action),
    ) === "allow";
  if (!allowed(policy) || !allowed({ allow: handler.capabilities, deny: [] }))
    deny();
}
async function readFile(virtual, signal) {
  if (process.platform !== "linux" || !virtual.startsWith("/workspace/"))
    deny();
  const parts = virtual.slice(11).split("/");
  if (
    !parts.length ||
    parts.length > 64 ||
    parts.some((p) => !p || p === "." || p === ".." || p.includes("\0"))
  )
    deny();
  const { O_RDONLY, O_NOFOLLOW, O_DIRECTORY, O_NONBLOCK } = fs.constants;
  const root = process.env.MCPVIBE_WORKSPACE ?? "/workspace";
  let handle = await open(root, O_RDONLY | O_DIRECTORY | O_NOFOLLOW);
  try {
    for (const [i, part] of parts.entries()) {
      signal.throwIfAborted();
      const flags =
        O_RDONLY |
        O_NOFOLLOW |
        O_NONBLOCK |
        (i < parts.length - 1 ? O_DIRECTORY : 0);
      // Each lookup is relative to an already-open directory, including
      // when another process renames an ancestor during traversal.
      const child = await open(
        "/proc/self/fd/" + handle.fd + "/" + part,
        flags,
      );
      await handle.close();
      handle = child;
    }
    const info = await handle.stat();
    if (!info.isFile() || info.nlink !== 1) deny();
    if (info.size > limit) throw Error("response_limit");
    const buffer = Buffer.alloc(limit + 1);
    let n = 0;
    while (n < buffer.length) {
      signal.throwIfAborted();
      const { bytesRead } = await handle.read(buffer, n, buffer.length - n, n);
      if (!bytesRead) break;
      n += bytesRead;
    }
    if (n > limit) throw Error("response_limit");
    return buffer.toString("utf8", 0, n);
  } finally {
    await handle.close();
  }
}
async function sales(n, signal) {
  if (!Number.isInteger(n) || n < 1 || n > 50) throw Error("invalid_arguments");
  const file = process.env.MCPVIBE_DB;
  if (!file || !path.isAbsolute(file)) deny();
  const info = await stat(file);
  if (!info.isFile() || info.size > 16 * 1024 * 1024) deny();
  signal.throwIfAborted();
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(file, {
    readOnly: true,
    allowExtension: false,
    timeout: 100,
  });
  try {
    db.exec("PRAGMA query_only=ON; PRAGMA trusted_schema=OFF");
    const sql =
      "SELECT id, amount_cents FROM sales INDEXED BY sales_by_amount ORDER BY amount_cents DESC, id ASC LIMIT ?";
    const plan = db.prepare("EXPLAIN QUERY PLAN " + sql).all(n);
    if (
      plan.length !== 1 ||
      !plan[0].detail.includes("USING COVERING INDEX sales_by_amount")
    )
      deny();
    const rows = db.prepare(sql).all(n);
    if (
      rows.some(
        (r) =>
          !Number.isSafeInteger(r.id) || !Number.isSafeInteger(r.amount_cents),
      )
    )
      throw Error("invalid_output");
    return rows;
  } finally {
    db.close();
  }
}
function fetchBound(egress, binding, token, method, url, form) {
  return Effect.gen(function* () {
    let req = Http.make(method)(url);
    if (form != null)
      req = Http.bodyText(req, form, "application/x-www-form-urlencoded");
    if (binding)
      req = Http.setHeader(req, binding.header, binding.prefix + token);
    const response = yield* egress.execute(req);
    const chunks = [];
    let total = 0;
    yield* Stream.runForEach(response.body, (chunk) => {
      total += chunk.length;
      if (total > limit) return Effect.fail(Error("response_limit"));
      chunks.push(chunk);
      return Effect.void;
    });
    if (response.status < 200 || response.status >= 300)
      return yield* Effect.fail(Error("upstream_error"));
    return Buffer.concat(chunks, total).toString("utf8");
  });
}
export async function call(m, handler, args, worker, guest) {
  const deadline = Date.now() + handler.timeoutMs;
  const bindings = m.secrets.filter((s) => handler.secrets.includes(s.name));
  const report = invocationAudit(handler);
  const auditLayer = Layer.succeed(Secrets.Audit, {
    record: ({ outcome, secrets }) =>
      Effect.try({
        try: () =>
          report({
            phase: "egress",
            operation: "net:request",
            outcome,
            secrets,
          }),
        catch: () => new Secrets.AuditUnavailable({}),
      }),
  });
  const layer = Secrets.egress(bindings, { allow: m.egress }).pipe(
    Layer.provide([FetchClient.layer, auditLayer]),
  );
  const maxOperations = 32;
  let budget = maxOperations;
  const effect = Effect.gen(function* () {
    const proxy = yield* Secrets.Egress;
    const keys = Object.create(null);
    for (const s of bindings) keys[s.name] = yield* Secrets.placeholder(s.name);
    // This scope owns the worker, its outbound requests and open handles.
    const controller = new AbortController();
    let running;
    yield* Effect.addFinalizer(() =>
      Effect.promise(async () => {
        controller.abort();
        await running?.catch(() => {});
      }),
    );
    const signal = controller.signal;
    async function dispatch({ op, args: a }, signal) {
      const operation = operations.get(op) ?? "unknown";
      try {
        signal.throwIfAborted();
        if (--budget < 0) throw Error("request_limit");
        if (!Array.isArray(a)) deny();
        let value;
        if (op === "request") {
          const [token, method, raw, form] = a;
          if (
            typeof raw !== "string" ||
            raw.length > 2048 ||
            !["GET", "POST"].includes(method)
          )
            deny();
          const url = new URL(raw);
          if (
            url.protocol !== "https:" ||
            url.port ||
            url.username ||
            url.password ||
            url.hash
          )
            deny();
          check(
            m.policy,
            handler,
            "net:" + method.toLowerCase() + ":" + url.hostname,
          );
          const binding = bindings.find((s) => keys[s.name] === token);
          if (
            token !== null &&
            (!binding ||
              !binding.hosts.includes(url.hostname) ||
              !binding.methods.includes(method))
          )
            deny();
          if (token === null && !m.egress.includes(url.hostname)) deny();
          if (form != null && (typeof form !== "string" || method !== "POST"))
            deny();
          value = await Effect.runPromise(
            fetchBound(proxy, binding, token, method, url.href, form),
            { signal },
          );
        } else if (op === "read") {
          const [file] = a;
          if (
            typeof file !== "string" ||
            file.length > 2048 ||
            path.posix.normalize(file) !== file
          )
            deny();
          check(m.policy, handler, "fs:read:" + file);
          report({ phase: "operation", operation, outcome: "allowed" });
          try {
            value = await readFile(file, signal);
          } catch (e) {
            if (["ELOOP", "ENOTDIR", "ENOENT", "EACCES"].includes(e.code))
              deny();
            throw e;
          }
        } else if (op === "sales") {
          check(m.policy, handler, "sql:read:sales");
          report({ phase: "operation", operation, outcome: "allowed" });
          value = await sales(a[0], signal);
        } else deny();
        return { ok: true, value };
      } catch (e) {
        const code = known.has(e.message) ? e.message : "operation_failed";
        report({ phase: "operation", operation, outcome: code });
        return { ok: false, code };
      }
    }
    running = isolated(
      worker,
      guest,
      { handler, args, keys, maxOperations },
      deadline,
      dispatch,
      signal,
    );
    return yield* Effect.tryPromise(() => running);
  }).pipe(
    Effect.provide(layer),
    Effect.scoped,
    Effect.timeout(handler.timeoutMs),
  );
  try {
    report({ phase: "start" });
    const r = await Effect.runPromise(effect);
    if (!r?.ok && !known.has(r?.code)) throw Error("handler_failed");
    report({ phase: "finish", outcome: r.ok ? "ok" : r.code });
    return r;
  } catch {
    const code = Date.now() >= deadline ? "timeout" : "handler_failed";
    try {
      report({ phase: "finish", outcome: code });
    } catch {}
    return { ok: false, code };
  }
}
