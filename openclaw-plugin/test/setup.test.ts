// First-run help (src/setup.ts, config checks, Bar error hints): candidate addresses from fake interfaces, the
// owner's paste block, and the warnings a misconfigured plugin logs once.
import { test } from "node:test";
import assert from "node:assert/strict";
import { candidateAddresses, isDirectChat, isLoopback, setupText } from "../src/setup.js";
import { checkConfig } from "../src/config.js";
import { barProblem } from "../src/bar.js";

const v4 = (address: string, internal = false) => ({ address, netmask: "255.255.255.0", family: "IPv4" as const, mac: "00:00:00:00:00:00", internal, cidr: null });
const v6 = (address: string) => ({ address, netmask: "ffff::", family: "IPv6" as const, mac: "00:00:00:00:00:00", internal: false, cidr: null, scopeid: 0 });

const IFACES = {
  lo: [v4("127.0.0.1", true)],
  wlan0: [v4("10.1.2.3"), v6("fe80::1")],
  vpn0: [v4("100.64.0.9")],
  down: undefined,
};

test("candidates: every non-internal IPv4 address, labelled with its interface, no guess which is right", () => {
  assert.deepEqual(candidateAddresses("0.0.0.0", 18790, IFACES), [
    { url: "http://10.1.2.3:18790", label: "wlan0" },
    { url: "http://100.64.0.9:18790", label: "vpn0" },
  ]);
  assert.deepEqual(candidateAddresses("::", 1, { eth: [v4("192.0.2.5")] }), [{ url: "http://192.0.2.5:1", label: "eth" }]);
  assert.deepEqual(candidateAddresses("0.0.0.0", 1, { lo: [v4("127.0.0.1", true)] }), []);
});

test("candidates: a configured host is the only address; loopback says so", () => {
  assert.deepEqual(candidateAddresses("192.0.2.7", 5000, IFACES), [{ url: "http://192.0.2.7:5000", label: "listen.host" }]);
  assert.deepEqual(candidateAddresses("127.0.0.1", 5000, IFACES), [{ url: "http://127.0.0.1:5000", label: "loopback: this computer only" }]);
  assert.ok(isLoopback("localhost") && isLoopback("::1") && !isLoopback("10.0.0.1"));
});

test("setup text: token, one or many addresses, the exact allow-local command", () => {
  const many = setupText("tok123", 18790, candidateAddresses("0.0.0.0", 18790, IFACES));
  assert.match(many, /Token: tok123/);
  assert.match(many, /use the one on the Bar's network/);
  assert.match(many, / {4}http:\/\/10\.1\.2\.3:18790 {2}\(wlan0\)\n {4}http:\/\/100\.64\.0\.9:18790 {2}\(vpn0\)/);
  assert.match(many, /`busy-emulator allow-local 18790`/);
  assert.match(setupText("t", 1, [{ url: "http://x:1", label: "listen.host" }]), /Listener address: http:\/\/x:1 {2}\(listen\.host\)/);
  assert.match(setupText("t", 1, []), /no network address besides loopback/);
  assert.doesNotMatch(setupText("t", 1, []), /Post token/);
  const withPost = setupText("bar-tok", 1, [], "post-tok");
  assert.match(withPost, /Token: bar-tok/);
  assert.match(withPost, /Post token: post-tok/);
  assert.match(withPost, /only post notes, ask questions and read the answers to its own questions/);
});

test("config checks: a Bar address without a scheme gets http://, a bad one is dropped, all with a warning", () => {
  let r = checkConfig({ bar: { address: "192.0.2.30" } });
  assert.equal(r.config.bar.address, "http://192.0.2.30");
  assert.match(r.warnings[0]!, /has no scheme; using http:\/\/192\.0\.2\.30/);
  assert.equal(checkConfig({ bar: { address: "192.0.2.30///" } }).config.bar.address, "http://192.0.2.30", "no trailing slash after adding the scheme");
  r = checkConfig({ bar: { address: "bar.local:8080/" } });
  assert.equal(r.config.bar.address, "http://bar.local:8080");
  r = checkConfig({ bar: { address: "ftp://bar" } });
  assert.equal(r.config.bar.address, "");
  assert.match(r.warnings[0]!, /is not an http\(s\) address/);
  r = checkConfig({ bar: { address: "http://exa mple" } });
  assert.equal(r.config.bar.address, "");
  r = checkConfig({ bar: { address: "https://bar.example" } });
  assert.deepEqual([r.config.bar.address, r.warnings], ["https://bar.example", []]);
  assert.deepEqual(checkConfig({}).warnings, [], "defaults are quiet");
});

test("config checks: a short listener token and a loopback listener are warned about", () => {
  assert.match(checkConfig({ listen: { token: "short" } }).warnings[0]!, /shorter than 16 characters/);
  assert.match(checkConfig({ listen: { postToken: "short" } }).warnings[0]!, /listen\.postToken is shorter than 16 characters/);
  const same = "the-same-token-0123456789";
  assert.match(checkConfig({ listen: { token: same, postToken: same } }).warnings.join("\n"), /postToken is the same as listen\.token/);
  assert.equal(checkConfig({ listen: { postToken: "a-long-post-token-0123" } }).config.listen.postToken, "a-long-post-token-0123");
  assert.match(checkConfig({ listen: { host: "127.0.0.1" } }).warnings[0]!, /only this computer can reach the listener/);
  assert.deepEqual(checkConfig({ timeZone: "Europe/Berlin" }).warnings, []);
  assert.equal(checkConfig({ timeZone: "Europe/Berlin" }).config.timeZone, "Europe/Berlin");
});

test("Bar errors: one line with the likely fix", () => {
  const a = "http://bar";
  assert.match(barProblem(a, new Error("/api/busy/snapshot: HTTP 401")), /locked: set bar\.token/);
  assert.match(barProblem(a, new Error("/api/busy/snapshot: HTTP 403")), /locked: set bar\.token/);
  assert.match(barProblem(a, new Error("/api/busy/snapshot: HTTP 404")), /not like a BUSY Bar/);
  const net = barProblem(a, new Error("fetch failed"));
  assert.match(net, /open http:\/\/bar\/api\/busy\/snapshot in a browser here/);
  assert.match(net, /nothing is held/);
  assert.match(barProblem(a, "timeout"), /\(timeout\)/);
});

test("direct chat (#146): only one-to-one session keys, and anything unknown is not direct", () => {
  const direct = (sessionKey: string | undefined, cfg?: unknown) => isDirectChat({ sessionKey }, cfg);
  // Every dmScope shape, and the main session (DMs with the default dmScope, the web UI, the CLI).
  assert.equal(direct("agent:main:main"), true);
  assert.equal(direct("agent:main:direct:42"), true);
  assert.equal(direct("agent:main:telegram:direct:42"), true);
  assert.equal(direct("agent:main:telegram:default:direct:42"), true);
  assert.equal(direct("agent:Main:Telegram:DM:42"), true, "case and the dm alias");
  assert.equal(direct("agent:main:telegram:direct:42:thread:9"), true, "a topic in a direct chat");
  // Groups and channels, including threads in them.
  assert.equal(direct("agent:main:discord:group:7"), false);
  assert.equal(direct("agent:main:slack:channel:c123"), false);
  assert.equal(direct("agent:main:slack:channel:c123:thread:1700000000.0001"), false);
  assert.equal(direct("agent:main:telegram:group:-100:direct:42"), false, "a group key never counts as direct");
  // Rooms merged into main make main shared.
  assert.equal(direct("agent:main:main", { session: { groupScope: "main" } }), false);
  assert.equal(direct("agent:main:main", { bindings: [{ session: { groupScope: "main" } }] }), false);
  assert.equal(direct("agent:main:main", { session: { groupScope: "per-group" }, bindings: [null, {}] }), true);
  // Unknown: fail closed.
  for (const key of [undefined, "", "main", "global", "agent:main", "agent::main", "agent:main:subagent:abc", "agent:main:cron:job", "agent:main:telegram:direct:", "agent:main:a:b:c:direct:42"]) {
    assert.equal(direct(key), false, String(key));
  }
  // OpenClaw's own verdict (owner + direct) wins over a key shape this doesn't know; any other audience doesn't.
  assert.equal(isDirectChat({ sessionKey: "agent:main:subagent:abc", memoryAudience: { kind: "owner-private" } }), true);
  assert.equal(isDirectChat({ sessionKey: "agent:main:discord:group:7", memoryAudience: { kind: "conversation" } }), false);
});
