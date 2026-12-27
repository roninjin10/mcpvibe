// Clients omit the default HTTP port from the Host header.
export function authorities(port) {
  return ["127.0.0.1", "localhost"].flatMap((host) =>
    port === 80 ? [host, host + ":80"] : [host + ":" + port],
  );
}
