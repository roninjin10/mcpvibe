import { lex, project } from "./lex.mjs";

const identifier = /^[a-zA-Z_$][\w$]*$/;
const dns =
  /^(?=.{1,253}$)(?![\d.]+$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const cap =
  /^(?:fs:(?:read|write)|net:(?:get|post)|proc:spawn|sql:read):[^\x00-\x1f]{1,2048}$/;
const gateway =
  'import type { Scope as MvScope } from "effect/Scope"; type MvGatewayFault = { readonly _tag: "GatewayError"; readonly code: string }; declare const gateway: { request(key: string | null, method: "GET" | "POST", url: string, form?: string): string!MvGatewayFault; read(path: string): string!MvGatewayFault; sales(limit: number): Array<{ id: number; amount_cents: number }>!MvGatewayFault };';
export function analyze({ source }) {
  const { tokens: t, starts, holes } = lex(source);
  const manifest = {
    server: null,
    policy: { allow: [], deny: [] },
    egress: [],
    secrets: [],
    tools: [],
    resources: [],
    prompts: [],
  };
  const diagnostics = [],
    edits = [],
    uses = [],
    declared = new Set(),
    resourceRoutes = new Set(),
    single = new Set();
  let i = 0,
    depth = 0;
  const at = (n = 0) => t[i + n]?.v,
    loc = () => t[i] ?? t.at(-1) ?? { line: 1, column: 1 };
  function report(token, code, message) {
    diagnostics.push({ line: token.line, column: token.column, code, message });
  }
  function fail(message, code = "MV1000") {
    report(loc(), code, message);
    throw STOP;
  }
  const STOP = Symbol();
  function expect(v) {
    if (at() !== v) fail("Expected " + v);
    return t[i++];
  }
  function id() {
    if (!identifier.test(at() ?? "")) fail("Expected identifier");
    return t[i++].v;
  }
  function str() {
    const tok = loc();
    if (!at()?.startsWith('"')) fail("Expected double-quoted string");
    i++;
    try {
      return JSON.parse(tok.v);
    } catch {
      report(tok, "MV1000", "Invalid string");
      throw STOP;
    }
  }
  function list(ident = false) {
    const xs = [];
    expect("[");
    while (at() !== "]") {
      xs.push(ident && at()?.[0] !== '"' ? id() : str());
      if (at() !== ",") break;
      i++;
    }
    expect("]");
    return xs;
  }
  function group(open, close) {
    const start = i;
    expect(open);
    let n = 1;
    while (i < t.length && n) {
      if (at() === open) n++;
      if (at() === close) n--;
      i++;
    }
    if (n) fail("Unclosed " + open);
    return [start, i - 1];
  }
  function edit(a, b, value = "") {
    edits.push({ start: t[a].start, end: t[b].end, value });
  }
  function once(seen, k, token) {
    if (seen.has(k)) {
      report(token, "MV1000", "Duplicate " + k);
      throw STOP;
    }
    seen.add(k);
  }
  function hosts(xs, token) {
    if (!xs.length || xs.length > 16 || xs.some((s) => !dns.test(s)))
      report(token, "MV1001", "Expected 1–16 exact lowercase HTTPS DNS hosts");
    return xs;
  }
  function caps(xs, token) {
    if (xs.length > 32 || xs.some((s) => !cap.test(s)))
      report(
        token,
        "MV1003",
        "Invalid capability pattern or more than 32 entries",
      );
    return xs;
  }
  function metadata(kind, start) {
    once(single, kind === "secret" ? "secret " + at() : kind, t[start]);
    if (kind === "capability") {
      expect("allow");
      const allow = loc();
      manifest.policy.allow = caps(list(), allow);
      expect("deny");
      const deny = loc();
      manifest.policy.deny = caps(list(), deny);
    } else if (kind === "egress") {
      expect("allow");
      const token = loc();
      manifest.egress = hosts(list(), token);
    } else {
      const name = id(),
        data = { name },
        seen = new Set();
      expect("{");
      while (at() !== "}") {
        const token = loc(),
          k = id();
        once(seen, k, token);
        if (kind === "server" && k === "version") data.version = str();
        else if (kind === "server" && k === "transport") {
          data.transport = id();
          if (data.transport === "http") data.path = str();
          else if (data.transport !== "stdio") fail("Unknown transport");
        } else if (kind === "server" && k === "defaultPolicy") {
          expect("deny");
          data.defaultPolicy = "deny";
        } else if (kind === "secret" && k === "hosts")
          data.hosts = hosts(list(), token);
        else if (kind === "secret" && k === "methods") {
          data.methods = list(true);
          if (
            !data.methods.length ||
            data.methods.some((x) => !["GET", "POST"].includes(x))
          )
            report(token, "MV1002", "Expected GET or POST methods");
        } else if (kind === "secret" && (k === "header" || k === "prefix"))
          data[k] = str();
        else fail("Unexpected " + kind + " field " + k);
        if (at() === ";") i++;
      }
      expect("}");
      if (kind === "server") {
        if (
          !data.version ||
          !data.defaultPolicy ||
          !data.transport ||
          (data.path !== undefined && !/^\/[A-Za-z0-9/_-]*$/.test(data.path))
        )
          fail("Expected version, transport and defaultPolicy deny");
        manifest.server = data;
      } else {
        if (
          !/^[A-Z_][A-Z0-9_]{0,63}$/.test(name) ||
          !data.hosts ||
          !data.methods ||
          !data.header
        )
          fail("Incomplete or invalid secret binding");
        if (
          !/^[a-z][a-z0-9-]*$/.test(data.header) ||
          /^(host|content-length|connection|transfer-encoding|proxy-.*|forwarded|x-forwarded-.*)$/.test(
            data.header,
          ) ||
          /[^\x20-\x7e]/.test(data.prefix ?? "")
        )
          fail("Invalid secret header");
        data.prefix ??= "";
        manifest.secrets.push(data);
      }
    }
    edit(start, i - 1, kind === "server" ? gateway : "");
  }
  function handler(kind, start) {
    let uri, description;
    if (kind === "resource") {
      const uriToken = loc();
      uri = str();
      expect("as");
      const pieces = uri.split("/"),
        vars = pieces.filter((p) => /[{}]/.test(p));
      if (
        uri.length > 2048 ||
        !/^([a-z][a-z0-9+.-]*):/i.test(uri) ||
        vars.length > 16 ||
        new Set(vars).size !== vars.length ||
        vars.some((p) => !/^\{[A-Za-z_]\w*\}$/.test(p))
      )
        fail(
          "Resource templates require distinct variables occupying whole URI components",
        );
      // A variable name affects argument binding, never route selection.
      const route = uri.replace(/\{[A-Za-z_]\w*\}/g, "{}");
      if (resourceRoutes.has(route)) {
        report(uriToken, "MV1000", "Duplicate resource URI " + uri);
        throw STOP;
      }
      resourceRoutes.add(route);
    }
    const name = id();
    if (kind !== "resource") description = str();
    const symbol = "Mv_" + kind + "_" + name,
      data = {
        name,
        symbol,
        description,
        uri,
        capabilities: [],
        secrets: [],
        timeoutMs: 5000,
      };
    once(declared, symbol, t[start]);
    expect("{");
    edit(start, i - 1);
    const seen = new Set();
    let runSpan, runParam;
    while (at() !== "}") {
      const field = i,
        token = loc(),
        k = id();
      once(seen, k, token);
      if (["input", "output", "errors"].includes(k)) {
        const suffix = { input: "Input", output: "Output", errors: "Error" }[k];
        let errorName;
        if (k === "errors" && identifier.test(at() ?? "") && at(1) === "{")
          errorName = id();
        const struct = at() === "{";
        if (struct) group("{", "}");
        else {
          if (!at() || at() === "}") fail("Expected schema");
          const first = loc();
          while (
            i < t.length &&
            at() !== ";" &&
            at() !== "}" &&
            loc().line === first.line &&
            !(
              i > field + 1 &&
              /^(run|errors|input|output|tier|capabilities|secrets|timeout)$/.test(
                at(),
              )
            )
          )
            i++;
        }
        const binding = errorName ?? symbol + suffix;
        edit(
          field,
          errorName ? field + 1 : field,
          "export schema " +
            (k === "errors" && struct ? "error " : "") +
            binding +
            (struct ? "" : " ="),
        );
        data[k] = binding;
      } else if (k === "run") {
        expect("(");
        runParam = id();
        expect(")");
        const [begin, end] = group("{", "}");
        runSpan = { field, begin, end };
      } else {
        if (k === "tier") {
          data.tier = str();
          if (!["read", "write", "irreversible"].includes(data.tier))
            fail("Unknown tier", "MV1003");
        } else if (k === "readonly") {
          data.tier = "read";
        } else if (k === "capabilities")
          data.capabilities = caps(list(), token);
        else if (k === "secrets") data.secrets = list(true);
        else if (k === "timeout") {
          const m = /^([1-9]\d*) (ms|millisecond[s]?|second[s]?)$/.exec(str());
          data.timeoutMs = m
            ? Number(m[1]) * (m[2].startsWith("s") ? 1000 : 1)
            : 0;
          if (data.timeoutMs < 1 || data.timeoutMs > 30000)
            fail("Timeout must be between 1 ms and 30 seconds");
        } else fail("Unknown " + kind + " field " + k);
        edit(field, i - 1);
      }
      if (at() === ";") {
        edit(i, i);
        i++;
      }
    }
    expect("}");
    edit(i - 1, i - 1);
    if (
      kind === "tool" &&
      !seen.has("readonly") &&
      (!seen.has("tier") || !seen.has("capabilities"))
    )
      report(t[start], "MV1003", "Declare tier and capabilities, or readonly");
    if (seen.has("readonly") && seen.has("tier"))
      report(t[start], "MV1003", "Choose one tier declaration");
    data.tier ??= "read";
    if (
      data.tier === "read" &&
      data.capabilities.some((x) => !/^(fs:read:|net:get:|sql:read:)/.test(x))
    )
      report(
        t[start],
        "MV1003",
        "A read handler cannot declare write capabilities",
      );
    if (!data.input || !data.output || !runSpan)
      fail("Handlers require input, output and run");
    const { field, begin, end } = runSpan;
    uses.push(...data.secrets.map((name) => ({ name, token: t[start], data })));
    const body = [
      ...t.slice(begin + 1, end),
      ...holes.filter(
        (tok) => tok.start > t[begin].start && tok.end < t[end].end,
      ),
    ].sort((a, b) => a.start - b.start);
    for (let j = 0; j < body.length; j++)
      if (
        body[j].v === "secrets" &&
        body[j - 1]?.v !== "." &&
        body[j + 1]?.v !== ":"
      ) {
        const key = body[j + 1]?.v === "." ? body[j + 2]?.v : undefined;
        if (!key)
          report(body[j], "MV1004", "Use a literal secrets.NAME reference");
        else uses.push({ name: key, token: body[j], data });
      }
    const shape = data.secrets
      .map((k) => JSON.stringify(k) + ": string")
      .join("; ");
    edit(
      field,
      begin - 1,
      "export effect function " +
        symbol +
        "(" +
        runParam +
        ": " +
        data.input +
        ", secrets: {" +
        shape +
        "}): " +
        data.output +
        "!" +
        (data.errors
          ? "(MvGatewayFault | " + data.errors + ")"
          : "MvGatewayFault") +
        "!MvScope ",
    );
    manifest[kind + "s"].push(data);
  }
  try {
    while (i < t.length) {
      const start = i,
        k = at(),
        prev = t[i - 1];
      const boundary =
        !prev || prev.line < loc().line || [";", "}"].includes(prev.v);
      const domain =
        depth === 0 &&
        boundary &&
        ((["server", "secret"].includes(k) &&
          identifier.test(at(1) ?? "") &&
          at(2) === "{") ||
          (["capability", "egress"].includes(k) && at(1) === "allow") ||
          (["tool", "prompt"].includes(k) &&
            identifier.test(at(1) ?? "") &&
            at(2)?.startsWith('"')) ||
          (k === "resource" && at(1)?.startsWith('"') && at(2) === "as"));
      i++;
      if (domain) {
        if (["tool", "resource", "prompt"].includes(k)) handler(k, start);
        else metadata(k, start);
      } else if (["{", "(", "["].includes(k)) depth++;
      else if (["}", ")", "]"].includes(k)) depth = Math.max(0, depth - 1);
    }
  } catch (e) {
    if (e !== STOP) throw e;
  }
  if (!diagnostics.length && !manifest.server && edits.length)
    report(t[0], "MV1000", "Expected one server declaration");
  for (const { name, token, data } of uses)
    if (
      !data.secrets.includes(name) ||
      !manifest.secrets.some((s) => s.name === name)
    )
      report(
        token,
        "MV1004",
        "Secret " + name + " must be bound and listed on this handler",
      );
  return { ...project(source, starts, edits), diagnostics, manifest };
}
export function lower(input) {
  const { code, segments, diagnostics } = analyze(input);
  return { code, segments, diagnostics };
}
