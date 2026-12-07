// Bar watcher (src/bar.ts): the snapshot maths, counted from snapshot_timestamp_ms on the Bar's clock, and the
// client that reads the Bar's LAN API.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type IncomingHttpHeaders } from "node:http";
import { barClient, interpret } from "../src/bar.js";

const busy = { id: "11111111-1111-1111-1111-111111111111", title: "Deep work" };
const custom = { id: "22222222-2222-2222-2222-222222222222", title: "Urgent only" };
const T = 1_794_811_602_598;
const doc = (s: Record<string, unknown>, ts = T) => ({ snapshot: s, snapshot_timestamp_ms: ts });
const simple = (extra: Record<string, unknown> = {}) => ({
  type: "SIMPLE", card_id: busy.id, time_left_ms: 600_000, is_paused: false, busy_bar_settings: { theme: "busy" }, ...extra,
});
const interval = (extra: Record<string, unknown> = {}, settings: Record<string, unknown> = {}) => ({
  type: "INTERVAL", card_id: busy.id, is_paused: false, current_interval: 0, current_interval_time_left_ms: 1_200_000,
  interval_settings: { interval_work_ms: 1_200_000, interval_rest_ms: 300_000, interval_work_cycles_count: 3, is_autostart_enabled: true, ...settings },
  busy_bar_settings: { theme: "busy" }, ...extra,
});

// --- interpret: what the snapshot means ---

test("snapshot: missing or malformed documents read as free", () => {
  for (const bad of [null, undefined, 42, "x", [], {}, { snapshot: null }, { snapshot: { type: 7 } }]) {
    assert.deepEqual(interpret(bad, busy, custom, T), { state: "free", title: "", secondsLeft: null }, JSON.stringify(bad));
  }
});

test("SIMPLE: time left is counted down from the snapshot timestamp", () => {
  const s = doc(simple());
  assert.equal(interpret(s, busy, custom, T).secondsLeft, 600);
  assert.equal(interpret(s, busy, custom, T + 1_499).secondsLeft, 599);
  assert.equal(interpret(s, busy, custom, T + 59_400).secondsLeft, 541, "rounds to the nearest second");
  assert.equal(interpret(s, busy, custom, T + 599_000).secondsLeft, 1);
});

test("SIMPLE: the block is over at exactly zero, and stays over", () => {
  const s = doc(simple());
  assert.equal(interpret(s, busy, custom, T + 599_999).state, "busy");
  assert.equal(interpret(s, busy, custom, T + 600_000).state, "free");
  assert.equal(interpret(s, busy, custom, T + 86_400_000).state, "free");
  assert.equal(interpret(doc(simple({ time_left_ms: 0 })), busy, custom, T).state, "free");
});

test("SIMPLE: a timestamp ahead of the clock never adds time", () => {
  assert.equal(interpret(doc(simple()), busy, custom, T - 60_000).secondsLeft, 600);
});

test("SIMPLE: without a timestamp the snapshot is taken as of now", () => {
  assert.equal(interpret({ snapshot: simple() }, busy, custom, T + 9e9).secondsLeft, 600);
});

test("SIMPLE: missing time_left_ms counts as zero, so free", () => {
  const { time_left_ms: _drop, ...rest } = simple();
  assert.equal(interpret(doc(rest), busy, custom, T).state, "free");
});

test("paused: time stands still, the user is still focused", () => {
  const s = doc(simple({ is_paused: true }));
  const r = interpret(s, busy, custom, T + 3_600_000);
  assert.deepEqual(r, { state: "busy", title: "Deep work", secondsLeft: 600 });
  const i = interpret(doc(interval({ is_paused: true })), busy, custom, T + 3_600_000);
  assert.equal(i.secondsLeft, 3 * 1200 + 2 * 300);
});

test("INFINITE: focused with no end, paused or not", () => {
  for (const is_paused of [false, true]) {
    const r = interpret(doc({ type: "INFINITE", is_paused, card_id: busy.id, busy_bar_settings: { theme: "busy" } }), busy, custom, T + 9e9);
    assert.deepEqual(r, { state: "busy", title: "Deep work", secondsLeft: null });
  }
});

test("INTERVAL with autostart counts the whole remaining run", () => {
  // 3 work cycles = work, rest, work, rest, work (5 intervals).
  assert.equal(interpret(doc(interval()), busy, custom, T).secondsLeft, 3 * 1200 + 2 * 300);
  // In the first rest, 100 s left of it: + work + rest + work.
  const inRest = doc(interval({ current_interval: 1, current_interval_time_left_ms: 100_000 }));
  assert.equal(interpret(inRest, busy, custom, T).secondsLeft, 100 + 1200 + 300 + 1200);
  // Last work interval: only what is left of it.
  const last = doc(interval({ current_interval: 4, current_interval_time_left_ms: 60_000 }));
  assert.equal(interpret(last, busy, custom, T + 30_000).secondsLeft, 30);
  assert.equal(interpret(last, busy, custom, T + 60_000).state, "free");
});

test("INTERVAL without autostart counts only the current interval", () => {
  const s = doc(interval({ current_interval: 0, current_interval_time_left_ms: 1_200_000 }, { is_autostart_enabled: false }));
  assert.equal(interpret(s, busy, custom, T + 200_000).secondsLeft, 1000);
  assert.equal(interpret(s, busy, custom, T + 1_200_000).state, "free", "waiting for a press is free");
});

test("INTERVAL: odd or missing settings stay safe", () => {
  // One cycle is a single work interval.
  assert.equal(interpret(doc(interval({}, { interval_work_cycles_count: 1 })), busy, custom, T).secondsLeft, 1200);
  // Zero or missing cycles still count the current interval.
  assert.equal(interpret(doc(interval({}, { interval_work_cycles_count: 0 })), busy, custom, T).secondsLeft, 1200);
  assert.equal(interpret(doc(interval({ interval_settings: null })), busy, custom, T).secondsLeft, 1200);
  // A bad current interval counts as zero; the intervals after it still run with autostart.
  assert.equal(interpret(doc(interval({ current_interval_time_left_ms: "x" })), busy, custom, T).secondsLeft, 300 + 1200 + 300 + 1200);
  assert.equal(interpret(doc(interval({ current_interval_time_left_ms: "x" }, { is_autostart_enabled: false })), busy, custom, T).state, "free");
});

test("slot: card id tells BUSY from CUSTOM, with the profile's title", () => {
  assert.deepEqual(interpret(doc(simple()), busy, custom, T), { state: "busy", title: "Deep work", secondsLeft: 600 });
  assert.deepEqual(interpret(doc(simple({ card_id: custom.id })), busy, custom, T), { state: "custom", title: "Urgent only", secondsLeft: 600 });
});

test("slot: unknown card ids and missing profiles count as BUSY", () => {
  assert.equal(interpret(doc(simple({ card_id: "other" })), busy, custom, T).state, "busy");
  assert.equal(interpret(doc(simple({ card_id: 42 })), busy, custom, T).state, "busy");
  assert.deepEqual(interpret(doc(simple({ card_id: custom.id })), null, null, T), { state: "busy", title: "", secondsLeft: 600 });
  assert.deepEqual(interpret(doc(simple({ card_id: custom.id })), null, custom, T), { state: "custom", title: "Urgent only", secondsLeft: 600 });
  // Both slots on the same profile: BUSY, the stricter default.
  assert.equal(interpret(doc(simple({ card_id: busy.id })), busy, { ...custom, id: busy.id }, T).state, "busy");
});

test("ON CALL: the on_call theme wins over the slot, and keeps the slot's title", () => {
  const a = interpret(doc(simple({ busy_bar_settings: { theme: "on_call" } })), busy, custom, T);
  assert.deepEqual(a, { state: "on_call", title: "Deep work", secondsLeft: 600 });
  const b = interpret(doc(simple({ card_id: custom.id, busy_bar_settings: { theme: "on_call" } })), busy, custom, T);
  assert.equal(b.state, "on_call");
  for (const theme of ["on_air", "meeting", "dnd", "keep_out"]) {
    assert.equal(interpret(doc(simple({ busy_bar_settings: { theme } })), busy, custom, T).state, "busy", theme);
  }
});

test("ON CALL ends with the block", () => {
  assert.equal(interpret(doc(simple({ busy_bar_settings: { theme: "on_call" } })), busy, custom, T + 600_000).state, "free");
});

// --- barClient: talking to the Bar ---

interface FakeBar {
  url: string;
  requests: { path: string; headers: IncomingHttpHeaders }[];
  set(path: string, status: number, body: unknown): void;
  close(): Promise<void>;
}

async function fakeBar(routes: Record<string, [number, unknown]>): Promise<FakeBar> {
  const requests: FakeBar["requests"] = [];
  const server = createServer((req, res) => {
    requests.push({ path: req.url ?? "", headers: req.headers });
    const [status, body] = routes[req.url ?? ""] ?? [404, {}];
    res.writeHead(status, { "content-type": "application/json" });
    res.end(typeof body === "string" ? body : JSON.stringify(body));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const a = server.address();
  return {
    url: `http://127.0.0.1:${typeof a === "object" && a ? a.port : 0}`,
    requests,
    set: (path, status, body) => (routes[path] = [status, body]),
    close: () => new Promise((r) => server.close(() => r())),
  };
}

test("client: reads snapshot and profiles, sends the Bar token", async () => {
  const bar = await fakeBar({
    "/api/busy/snapshot": [200, doc(simple({ card_id: custom.id }), Date.now())],
    "/api/busy/profiles/busy": [200, busy],
    "/api/busy/profiles/custom": [200, custom],
    "/api/time": [200, { timestamp: new Date().toISOString() }],
  });
  try {
    const r = await barClient(bar.url, "bar-secret").read();
    assert.equal(r.state, "custom");
    assert.equal(r.title, "Urgent only");
    assert.ok(r.secondsLeft !== null && r.secondsLeft >= 599 && r.secondsLeft <= 600);
    assert.ok(bar.requests.every((q) => q.headers["x-api-token"] === "bar-secret"));
    assert.deepEqual(bar.requests.map((q) => q.path).sort(), ["/api/busy/profiles/busy", "/api/busy/profiles/custom", "/api/busy/snapshot", "/api/time"]);
  } finally {
    await bar.close();
  }
});

test("client: a redirect is a failure, and the token never follows it (#151)", async () => {
  const elsewhere = await fakeBar({ "/api/busy/snapshot": [200, doc({ type: "NOT_STARTED" })] });
  const server = createServer((req, res) => {
    res.writeHead(302, { location: `${elsewhere.url}${req.url}` });
    res.end();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const a = server.address();
  try {
    await assert.rejects(barClient(`http://127.0.0.1:${typeof a === "object" && a ? a.port : 0}`, "bar-secret").read(), /HTTP 302/);
    assert.equal(elsewhere.requests.length, 0);
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
    await elsewhere.close();
  }
});

test("client: no token, no token header", async () => {
  const bar = await fakeBar({ "/api/busy/snapshot": [200, doc({ type: "NOT_STARTED" })] });
  try {
    await barClient(bar.url, "").read();
    assert.equal(bar.requests[0]!.headers["x-api-token"], undefined);
  } finally {
    await bar.close();
  }
});

test("client: profiles are cached between reads", async () => {
  const bar = await fakeBar({
    "/api/busy/snapshot": [200, doc(simple(), Date.now())],
    "/api/busy/profiles/busy": [200, busy],
    "/api/busy/profiles/custom": [200, custom],
  });
  try {
    const client = barClient(bar.url, "");
    await client.read();
    await client.read();
    await client.read();
    assert.equal(bar.requests.filter((q) => q.path === "/api/busy/profiles/busy").length, 1);
    assert.equal(bar.requests.filter((q) => q.path === "/api/busy/snapshot").length, 3);
  } finally {
    await bar.close();
  }
});

test("client: time left is counted on the Bar's clock, not ours", async () => {
  // The Bar's clock is 5 minutes ahead; its snapshot was taken 1 minute ago by its own clock.
  const ahead = 5 * 60_000;
  const barNow = Date.now() + ahead;
  const bar = await fakeBar({
    "/api/busy/snapshot": [200, doc(simple(), barNow - 60_000)],
    "/api/busy/profiles/busy": [200, busy],
    "/api/busy/profiles/custom": [200, custom],
    "/api/time": [200, { timestamp: new Date(barNow).toISOString() }],
  });
  try {
    const r = await barClient(bar.url, "").read();
    assert.ok(r.secondsLeft !== null && Math.abs(r.secondsLeft - 540) <= 2, `got ${r.secondsLeft}`);
  } finally {
    await bar.close();
  }
});

test("client: a broken /api/time falls back to our clock", async () => {
  const bar = await fakeBar({
    "/api/busy/snapshot": [200, doc(simple(), Date.now())],
    "/api/busy/profiles/busy": [200, busy],
    "/api/busy/profiles/custom": [200, custom],
    "/api/time": [200, { timestamp: "not a date" }],
  });
  try {
    const r = await barClient(bar.url, "").read();
    assert.ok(r.secondsLeft !== null && r.secondsLeft >= 599);
  } finally {
    await bar.close();
  }
});

test("client: profiles the Bar can't give are skipped, not fatal", async () => {
  const bar = await fakeBar({
    "/api/busy/snapshot": [200, doc(simple({ card_id: custom.id }), Date.now())],
    "/api/busy/profiles/busy": [500, {}],
    "/api/busy/profiles/custom": [200, { title: "no id" }],
  });
  try {
    const r = await barClient(bar.url, "").read();
    assert.deepEqual([r.state, r.title], ["busy", ""]);
  } finally {
    await bar.close();
  }
});

test("client: a snapshot error throws so the watcher can go unknown", async () => {
  const bar = await fakeBar({ "/api/busy/snapshot": [401, { error: "unauthorized" }] });
  try {
    await assert.rejects(barClient(bar.url, "wrong").read(), /\/api\/busy\/snapshot: HTTP 401/);
    bar.set("/api/busy/snapshot", 200, "not json");
    await assert.rejects(barClient(bar.url, "").read());
  } finally {
    await bar.close();
  }
  await assert.rejects(barClient(bar.url, "").read(), "Bar gone");
});
