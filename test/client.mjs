import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { once } from "node:events";
import { writeFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";

export const headers = {
  "content-type": "application/json",
  accept: "application/json, text/event-stream",
  "mcp-protocol-version": "2025-11-25",
};
export function save(file, body) {
  const dir = process.env.MCPVIBE_EVIDENCE;
  if (dir) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, file), body);
  }
}
export async function connect(
  t,
  bundle,
  transport,
  env = {},
  adapter = false,
  protocol = "2025-11-25",
) {
  const child = spawn(
    process.execPath,
    [
      ...(adapter ? ["--require", path.resolve("test/mock-fetch.cjs")] : []),
      bundle,
      ...(transport === "http" ? ["--http", "0"] : ["--stdio"]),
    ],
    {
      env: { PATH: process.env.PATH, NODE_NO_WARNINGS: "1", ...env },
      stdio: ["pipe", "pipe", "pipe"],
    },
  );
  const lines = createInterface({ input: child.stdout })[
      Symbol.asyncIterator
    ](),
    audit = [],
    transcript = [];
  const closed = once(child, "close");
  t.after(async () => {
    child.kill();
    await closed;
  });
  let ready;
  const listening = new Promise((resolve) => (ready = resolve));
  const stdErr = createInterface({ input: child.stderr });
  stdErr.on("line", (line) => {
    try {
      const a = JSON.parse(line);
      audit.push(a);
      if (a.phase === "listening") ready(a.port);
    } catch {
      audit.push({ stderr: line });
    }
  });
  const port =
    transport === "http"
      ? await Promise.race([
          listening,
          closed.then(() => {
            throw Error("HTTP startup failed");
          }),
        ])
      : 0;
  const url = "http://127.0.0.1:" + port + "/mcp";
  let id = 0;
  async function exchange(msg) {
    const text = typeof msg === "string" ? msg : JSON.stringify(msg);
    const isNotification = (item) =>
      typeof item?.method === "string" && item.id === undefined;
    const notification = Array.isArray(msg)
      ? msg.length > 0 && msg.every(isNotification)
      : isNotification(msg);
    let reply = null,
      status;
    if (transport === "http") {
      const res = await fetch(url, {
        method: "POST",
        headers: { ...headers, "mcp-protocol-version": protocol },
        body: text,
      });
      status = res.status;
      if (notification) {
        assert.equal(status, 202);
        assert.equal(await res.text(), "");
      } else reply = await res.json();
    } else {
      child.stdin.write(text + "\n");
      if (!notification) {
        const r = await lines.next();
        assert.ok(!r.done, "server closed");
        reply = JSON.parse(r.value);
      }
    }
    transcript.push({
      send: msg,
      ...(status ? { status } : {}),
      receive: reply,
    });
    return reply;
  }
  const rpc = async (method, params) => {
    const mid = ++id,
      r = await exchange({ jsonrpc: "2.0", id: mid, method, params });
    assert.equal(r.id, mid);
    assert.equal(r.jsonrpc, "2.0");
    return r;
  };
  const call = async (name, args) =>
    (await rpc("tools/call", { name, arguments: args })).result;
  const init = await rpc("initialize", {
    protocolVersion: protocol,
    capabilities: {},
    clientInfo: { name: "wire-test", version: "1" },
  });
  assert.equal(init.result.protocolVersion, protocol);
  await exchange({ jsonrpc: "2.0", method: "notifications/initialized" });
  return { rpc, call, exchange, audit, transcript, url };
}
