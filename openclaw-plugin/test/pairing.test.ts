// Pairing with a code (src/pairing.ts): code rules, the listener address the Bar is given, and the whole exchange
// against a fake Bar API.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:net";
import {
  APP_ID, PAIR_FILE, isLocalAddress, listenerUrlFor, localAddressTo, normalizeBarAddress, normalizeCode, pair, type PairDeps, type PairRequest,
} from "../src/pairing.js";

test("codes: case, spaces and dashes don't matter; look-alike characters are refused", () => {
  assert.equal(normalizeCode("4k7 q9m"), "4K7Q9M");
  assert.equal(normalizeCode(" 4K7-Q9M "), "4K7Q9M");
  for (const bad of ["", "4K7Q9", "4K7Q9MM", "4K7Q0M", "4K7QOM", "4K7Q1M", "4K7QIM", "4K7QLM", "4K7Q!M"]) {
    assert.equal(normalizeCode(bad), null, bad);
  }
});

test("Bar addresses become base URLs", () => {
  assert.equal(normalizeBarAddress("192.168.1.30"), "http://192.168.1.30");
  assert.equal(normalizeBarAddress(" http://bar.local:8080/ "), "http://bar.local:8080");
  assert.equal(normalizeBarAddress("HTTPS://relay.example"), "HTTPS://relay.example");
  assert.equal(normalizeBarAddress("  "), "");
  assert.equal(normalizeBarAddress("http://admin:pw@10.0.0.5/"), "http://10.0.0.5", "no user:pass@ to log (#151)");
  assert.equal(normalizeBarAddress("admin:pw@bar.local"), "http://bar.local");
});

test("pair: never follows a redirect, so neither token is re-sent elsewhere (#151)", async () => {
  const d = deps({ "http://10.1.2.3": bar() });
  const inner = d.fetch;
  const redirects: (string | undefined)[] = [];
  d.fetch = ((input: string, init?: RequestInit) => {
    redirects.push(init?.redirect);
    return inner(input, init);
  }) as typeof fetch;
  assert.equal((await pair(req({ bar: "10.1.2.3" }), d)).ok, true);
  assert.ok(redirects.length >= 4);
  assert.ok(redirects.every((r) => r === "manual"), String(redirects));
});

test("listener URL: public URL wins, then a fixed host, then the address that reached the Bar", () => {
  assert.equal(listenerUrlFor(" https://relay.example/x/ ", "0.0.0.0", "10.0.0.2", 18790), "https://relay.example/x");
  assert.equal(listenerUrlFor("", "192.168.1.5", "10.0.0.2", 18790), "http://192.168.1.5:18790");
  assert.equal(listenerUrlFor("", "0.0.0.0", "10.0.0.2", 18790), "http://10.0.0.2:18790");
  assert.equal(listenerUrlFor("", "::", "::ffff:10.0.0.2", 1), "http://10.0.0.2:1");
  assert.equal(listenerUrlFor("", "", "fe80::1", 2), "http://[fe80::1]:2");
});

test("localAddressTo: the address of this end of a connection, or an error", async () => {
  const server = createServer((s) => s.end());
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;
  try {
    assert.equal(await localAddressTo(`http://127.0.0.1:${port}`), "127.0.0.1");
    await assert.rejects(localAddressTo("http://127.0.0.1:1"));
    await assert.rejects(localAddressTo("http://10.255.255.1:9", 50), /timed out|ENETUNREACH|EHOSTUNREACH|ECONNREFUSED/);
  } finally {
    server.close();
  }
});

// --- The exchange, against fake Bars ---

const NOW = 1_794_811_602_598;

interface FakeBar {
  file?: unknown;
  fileStatus?: number;
  time?: unknown;
  settings?: { version: number; values: Record<string, unknown> };
  settingsStatus?: number;
  putStatus?: number;
  /** Fields the schema has: a PUT missing one is refused, as the firmware does; DELETE resets to these. */
  schema?: Record<string, unknown>;
  locked?: boolean;
  down?: boolean;
  puts: unknown[];
  token?: string;
}

function bar(over: Partial<FakeBar> = {}): FakeBar {
  return {
    file: { v: 1, code: "4K7Q9M", expires_ms: NOW + 60_000 },
    time: { timestamp: new Date(NOW).toISOString() },
    settings: { version: 3, values: { address: "", token: "", screens: "back_private", demo: true } },
    puts: [],
    ...over,
  };
}

function deps(bars: Record<string, FakeBar>, discovered: string[] = [], local = "192.168.1.5"): PairDeps & { calls: string[] } {
  const calls: string[] = [];
  const json = (status: number, body: unknown) => new Response(typeof body === "string" ? body : JSON.stringify(body), { status });
  return {
    calls,
    discover: async () => discovered,
    localAddressTo: async () => local,
    fetch: (async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input));
      calls.push(`${init?.method ?? "GET"} ${url.origin}${url.pathname}`);
      const b = bars[url.origin];
      if (!b || b.down) throw new TypeError("fetch failed");
      const h = new Headers(init?.headers);
      if (b.locked && h.get("X-API-Token") !== b.token) return json(401, { error: "unauthorized" });
      if (url.pathname === "/api/storage/read") {
        assert.equal(url.searchParams.get("path"), PAIR_FILE);
        if (b.fileStatus) return json(b.fileStatus, { error: "x" });
        return json(200, b.file);
      }
      if (url.pathname === "/api/time") return json(200, b.time);
      if (url.pathname === "/api/apps/settings") {
        assert.equal(url.searchParams.get("app_id"), APP_ID);
        if (init?.method === "PUT") {
          const doc = JSON.parse(String(init.body));
          b.puts.push(doc);
          if (b.schema && Object.keys(b.schema).some((k) => !(k in doc.values))) return json(400, { error: "Bad Request" });
          return json(b.putStatus ?? 200, { result: "OK" });
        }
        if (init?.method === "DELETE") {
          if (!b.schema) return json(404, { error: "x" });
          b.settings = { version: b.settings!.version, values: { ...b.schema } };
          return json(200, { result: "OK" });
        }
        return json(b.settingsStatus ?? 200, b.settings);
      }
      return json(404, { error: "not_found" });
    }) as typeof fetch,
  };
}

const req = (over: Partial<PairRequest> = {}): PairRequest => ({
  code: "4k7 q9m", configuredBar: "", barToken: "", listenerToken: "tok", listenerPort: 18790, listenHost: "0.0.0.0", publicUrl: "", ...over,
});

test("pair: finds the Bar showing the code on the network and writes the listener into the app's settings", async () => {
  const other = bar({ file: { v: 1, code: "ZZZZZZ", expires_ms: NOW + 60_000 } });
  const mine = bar();
  const d = deps({ "http://192.168.1.31": other, "http://192.168.1.30": mine }, ["http://192.168.1.31", "http://192.168.1.30"]);
  const result = await pair(req(), d);
  assert.deepEqual(result, { ok: true, bar: "http://192.168.1.30", listener: "http://192.168.1.5:18790" });
  assert.equal(other.puts.length, 0, "a Bar showing another code is left alone");
  assert.deepEqual(mine.puts, [{ version: 3, values: { address: "http://192.168.1.5:18790", token: "tok", screens: "back_private", demo: false } }]);
});

test("pair: an address the user gives is tried before discovery, and discovery isn't needed then", async () => {
  const d = deps({ "http://10.1.2.3": bar() });
  let discovered = false;
  d.discover = async () => {
    discovered = true;
    return [];
  };
  const result = await pair(req({ bar: "10.1.2.3/" }), d);
  assert.equal(result.ok, true);
  assert.equal(discovered, false);
});

test("pair: the configured Bar is tried too, with its API token", async () => {
  const b = bar({ locked: true, token: "secret" });
  const result = await pair(req({ configuredBar: "http://bar", barToken: "secret" }), deps({ "http://bar": b }));
  assert.equal(result.ok, true);
  assert.equal(b.puts.length, 1);
});

test("pair: a bad code is refused before any request", async () => {
  const d = deps({});
  const result = await pair(req({ code: "hello" }), d);
  assert.equal(result.ok, false);
  assert.equal(!result.ok && result.reason, "bad_code");
  assert.equal(d.calls.length, 0);
});

test("pair: expiry is judged on the Bar's clock", async () => {
  const late = bar({ time: { timestamp: new Date(NOW + 120_000).toISOString() } });
  const result = await pair(req({ bar: "http://bar" }), deps({ "http://bar": late }));
  assert.equal(!result.ok && result.reason, "expired");
  assert.equal(late.puts.length, 0);
});

test("pair: without the Bar's clock, this machine's clock decides", async () => {
  const noClock = bar({ time: "not json", file: { v: 1, code: "4K7Q9M", expires_ms: Date.now() + 60_000 } });
  assert.equal((await pair(req({ bar: "http://bar" }), deps({ "http://bar": noClock }))).ok, true);
  const stale = bar({ time: "not json", file: { v: 1, code: "4K7Q9M" } });
  assert.equal((await pair(req({ bar: "http://bar" }), deps({ "http://bar": stale }))).ok, false);
});

test("pair: the Bar API token is never sent to a Bar that only discovery found", async () => {
  const b = bar({ locked: true, token: "secret" });
  const result = await pair(req({ barToken: "secret" }), deps({ "http://found": b }, ["http://found"]));
  assert.equal(!result.ok && result.reason, "locked");
});

test("pair: a locked Bar without the token says how to fix it", async () => {
  const result = await pair(req(), deps({ "http://bar": bar({ locked: true, token: "s" }) }, ["http://bar"]));
  assert.equal(!result.ok && result.reason, "locked");
});

test("pair: nothing found, nothing reachable, unreadable files", async () => {
  const none = await pair(req(), deps({}, []));
  assert.equal(!none.ok && none.reason, "not_found");
  assert.match(!none.ok ? none.message : "", /No Bar found/);

  const unreachable = await pair(req({ bar: "http://gone" }), deps({ "http://gone": bar({ down: true }) }));
  assert.equal(!unreachable.ok && unreachable.reason, "unreachable");

  const noFile = await pair(req(), deps({ "http://a": bar({ fileStatus: 404 }), "http://b": bar({ file: "{" }) }, ["http://a", "http://b"]));
  assert.equal(!noFile.ok && noFile.reason, "not_found");
  assert.match(!noFile.ok ? noFile.message : "", /No Bar is showing that code/);

  const failing = deps({}, []);
  failing.discover = async () => {
    throw new Error("no multicast");
  };
  assert.equal((await pair(req(), failing)).ok, false);
});

test("pair: the Bar is found but the settings can't be written", async () => {
  const noRead = await pair(req({ bar: "http://bar" }), deps({ "http://bar": bar({ settingsStatus: 403 }) }));
  assert.equal(!noRead.ok && noRead.reason, "refused");
  const noWrite = await pair(req({ bar: "http://bar" }), deps({ "http://bar": bar({ putStatus: 400 }) }));
  assert.equal(!noWrite.ok && noWrite.reason, "refused");

  const d = deps({ "http://bar": bar() });
  d.localAddressTo = async () => {
    throw new Error("EHOSTUNREACH");
  };
  const noRoute = await pair(req({ bar: "http://bar" }), d);
  assert.equal(!noRoute.ok && noRoute.reason, "unreachable");
});

test("pair: a public URL is what the Bar is told to call", async () => {
  const b = bar();
  const result = await pair(req({ bar: "http://bar", publicUrl: "https://relay.example" }), deps({ "http://bar": b }));
  assert.deepEqual(result, { ok: true, bar: "http://bar", listener: "https://relay.example" });
});

test("local addresses: private, link-local, loopback, CGNAT, ULA and local names only", () => {
  for (const ok of ["http://10.0.0.5", "http://172.16.1.1", "http://172.31.9.9", "http://192.168.1.30:8080", "http://169.254.3.4",
    "http://127.0.0.1", "http://100.101.102.103", "http://[fd12::1]", "http://[fe80::1]", "http://[::1]", "http://busybar.local",
    "http://bar", "http://localhost", "http://bar.home.arpa", "http://bar.lan"]) {
    assert.equal(isLocalAddress(ok), true, ok);
  }
  for (const bad of ["http://8.8.8.8", "http://172.32.0.1", "http://100.128.0.1", "http://evil.example.com", "http://[2001:db8::1]", "nope"]) {
    assert.equal(isLocalAddress(bad), false, bad);
  }
});

test("pair: an address on the internet is refused unless it is the configured Bar", async () => {
  const d = deps({ "http://203.0.113.9": bar() });
  const refused = await pair(req({ bar: "203.0.113.9" }), d);
  assert.equal(!refused.ok && refused.reason, "not_local");
  assert.equal(d.calls.length, 0);
  assert.equal((await pair(req({ bar: "203.0.113.9", configuredBar: "http://203.0.113.9" }), d)).ok, true);
});

test("pair: the Bar API token goes only to the configured Bar, not to an address from the chat", async () => {
  const b = bar({ locked: true, token: "secret" });
  const result = await pair(req({ bar: "http://other", barToken: "secret" }), deps({ "http://other": b }));
  assert.equal(!result.ok && result.reason, "locked");
});

test("pair: two discovered devices showing the same code is refused", async () => {
  const one = bar();
  const two = bar();
  const result = await pair(req(), deps({ "http://a": one, "http://b": two }, ["http://a", "http://b"]));
  assert.equal(!result.ok && result.reason, "ambiguous");
  assert.equal(one.puts.length + two.puts.length, 0);
});

test("pair: a named Bar wins without asking discovery", async () => {
  const named = bar();
  const d = deps({ "http://named": named, "http://fake": bar() }, ["http://fake"]);
  const result = await pair(req({ bar: "named" }), d);
  assert.equal(result.ok && result.bar, "http://named");
  assert.equal(d.calls.some((c) => c.includes("fake")), false);
});

test("pair: settings saved by an older app version are reset to the schema, keeping the user's values", async () => {
  const old = bar({
    settings: { version: 1, values: { address: "", token: "", screens: "both_public", demo: true } },
    schema: { address: "", token: "", screens: "back_private", demo: false, sound: true, character: "crab" },
  });
  const result = await pair(req({ bar: "http://bar" }), deps({ "http://bar": old }));
  assert.equal(result.ok, true);
  assert.equal(old.puts.length, 2);
  assert.deepEqual(old.puts[1], {
    version: 1,
    values: { address: "http://192.168.1.5:18790", token: "tok", screens: "both_public", demo: false, sound: true, character: "crab" },
  });
  const noReset = bar({ settings: { version: 1, values: { address: "" } }, schema: undefined, putStatus: 400 });
  const refused = await pair(req({ bar: "http://bar" }), deps({ "http://bar": noReset }));
  assert.equal(!refused.ok && refused.reason, "refused");
});
