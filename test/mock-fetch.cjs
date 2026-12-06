// Test-only transport adapter. Preserve the authorization header, hostname,
// TLS SNI and certificate verification while routing the socket to loopback.
const https = require("node:https");
const { Readable } = require("node:stream");
globalThis.fetch = async (input, init) => {
  const request = new Request(input, init),
    url = new URL(request.url);
  if (url.hostname !== "api.stripe.com")
    throw Error("unexpected network destination");
  return new Promise((resolve, reject) => {
    const req = https.request(
      {
        hostname: url.hostname,
        port: Number(process.env.TEST_TLS_PORT),
        path: url.pathname + url.search,
        method: request.method,
        headers: Object.fromEntries(request.headers),
        signal: request.signal,
        lookup: (_host, opts, done) =>
          opts.all
            ? done(null, [{ address: "127.0.0.1", family: 4 }])
            : done(null, "127.0.0.1", 4),
      },
      (res) => {
        resolve(
          new Response(Readable.toWeb(res), {
            status: res.statusCode,
            headers: res.headers,
          }),
        );
      },
    );
    req.on("error", reject);
    request.arrayBuffer().then((bytes) => req.end(Buffer.from(bytes)), reject);
  });
};
