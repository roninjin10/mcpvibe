import { Worker } from "node:worker_threads";

export function isolated(worker, guest, payload, deadline, dispatch, signal) {
  return new Promise((resolve, reject) => {
    const shared = new SharedArrayBuffer(8 + 262144);
    const words = new Int32Array(shared, 0, 2),
      bytes = new Uint8Array(shared, 8);
    const thread = new Worker(worker, {
      eval: true,
      env: {},
      execArgv: [],
      workerData: { guest, payload, shared, deadline },
      resourceLimits: {
        maxOldGenerationSizeMb: 96,
        maxYoungGenerationSizeMb: 16,
        stackSizeMb: 4,
      },
    });
    let done = false,
      operation;
    const resources = new AbortController();
    const timer = setTimeout(
      () => finish(Error("timeout")),
      Math.max(1, deadline - Date.now()),
    );
    const cancel = () => finish(Error("timeout"));
    function finish(error, value) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", cancel);
      resources.abort();
      Promise.allSettled([thread.terminate(), operation]).then(() =>
        error ? reject(error) : resolve(value),
      );
    }
    signal?.addEventListener("abort", cancel, { once: true });
    if (signal?.aborted) cancel();
    thread.on("error", () => finish(Error("handler_failed")));
    thread.on("exit", () => {
      if (!done) finish(Error("handler_failed"));
    });
    thread.on("message", async (msg) => {
      if (done) return;
      if ("result" in msg) return finish(null, msg.result);
      if ("failed" in msg) return finish(Error(msg.failed));
      let reply;
      try {
        operation = Promise.resolve(
          dispatch(JSON.parse(msg.request), resources.signal),
        );
        reply = await operation;
      } catch {
        reply = { ok: false, code: "operation_failed" };
      }
      if (done) return;
      let encoded = Buffer.from(JSON.stringify(reply));
      if (encoded.length > bytes.length)
        encoded = Buffer.from('{"ok":false,"code":"response_limit"}');
      bytes.set(encoded);
      Atomics.store(words, 1, encoded.length);
      Atomics.store(words, 0, 1);
      Atomics.notify(words, 0);
    });
  });
}
