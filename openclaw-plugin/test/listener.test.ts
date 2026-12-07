// The Bar app's HTTP contract (docs/contract.md, src/listener.ts): auth, every endpoint, every error code.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { request } from "node:http";
import type { Server } from "node:http";
import { createListener, listenerAddresses, type ListenerHandlers } from "../src/listener.js";

const TOKEN = "listener-token-0123456789";
const auth = { authorization: `Bearer ${TOKEN}` };
const POST_TOKEN = "post-only-token-9876543210";
const postAuth = { authorization: `Bearer ${POST_TOKEN}` };
const calls: { fn: string; args: unknown[] }[] = [];
const logs: string[] = [];
const KNOWN = new Set(["a1", "h3", "n1"]);
let failNext = false;

const handlers: ListenerHandlers = {
  debrief() {
    calls.push({ fn: "debrief", args: [] });
    if (failNext) {
      failNext = false;
      throw new Error("boom");
    }
    return { v: 1, state: "free", items: [] };
  },
  async answer(id, choice) {
    calls.push({ fn: "answer", args: [id, choice] });
    return id === "a1" && choice === 0;
  },
  dismiss(id) {
    calls.push({ fn: "dismiss", args: [id] });
    return KNOWN.has(id);
  },
  acceptNext(id) {
    calls.push({ fn: "acceptNext", args: [id] });
    return id === "n1";
  },
  post(from, text) {
    calls.push({ fn: "post", args: [from, text] });
    return { id: "h9", state: "busy" };
  },
  ask(from, text, choices) {
    calls.push({ fn: "ask", args: [from, text, choices] });
    if (text === "Full?") return null;
    return { id: from === "postie" ? "a7" : "a9", state: "free" };
  },
  outcome(id) {
    calls.push({ fn: "outcome", args: [id] });
    return id === "a9" || id === "a7" ? { status: "answered", choice: 1, answer: "Wait" } : null;
  },
};

let server: Server;
let base = "";

before(async () => {
  server = createListener(TOKEN, handlers, (m) => logs.push(m), POST_TOKEN);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const a = server.address();
  base = `http://127.0.0.1:${typeof a === "object" && a ? a.port : 0}`;
});

after(() => new Promise<void>((r) => server.close(() => r())));

async function call(method: string, path: string, body?: unknown, headers: Record<string, string> = auth) {
  calls.length = 0;
  const res = await fetch(`${base}${path}`, {
    method,
    headers: body === undefined ? headers : { ...headers, "content-type": "application/json" },
    body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
  });
  return { status: res.status, headers: res.headers, json: (await res.json()) as Record<string, unknown> };
}

test("health needs no token", async () => {
  const r = await call("GET", "/busybar/v1/health", undefined, {});
  assert.equal(r.status, 200);
  assert.deepEqual(r.json, { ok: true, v: 1 });
});

test("answers are JSON, not cached, and close the connection for the Bar's HTTP/1.0", async () => {
  const r = await call("GET", "/busybar/v1/health");
  assert.equal(r.headers.get("content-type"), "application/json");
  assert.equal(r.headers.get("cache-control"), "no-store");
  assert.equal(r.headers.get("connection"), "close");
  assert.equal(Number(r.headers.get("content-length")), JSON.stringify({ ok: true, v: 1 }).length);
});

test("paths outside /busybar/v1/ are 404 without a token", async () => {
  for (const path of ["/index.html", "/busybar/health", "/busybar/v2/debrief", "/api/busy/snapshot"]) {
    const r = await call("GET", path, undefined, {});
    assert.equal(r.status, 404, path);
    assert.deepEqual(r.json, { error: "not_found" });
  }
});

test("GET / is a small page for humans: no token needed, the token never shown, the Host header escaped", async () => {
  calls.length = 0;
  const res = await fetch(`${base}/?x=1`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type"), "text/html; charset=utf-8");
  assert.match(res.headers.get("content-security-policy") ?? "", /default-src 'none'/);
  const html = await res.text();
  assert.match(html, /is running/);
  assert.match(html, new RegExp(`<code>${base.replace(/\./g, "\\.")}</code>`), "shows the address the browser used");
  assert.ok(!html.includes(TOKEN));
  assert.equal(calls.length, 0, "no handler runs: nothing from the debrief");
  // A forged Host header can't inject markup.
  const forged = await new Promise<string>((resolve) => {
    request(`${base}/`, { headers: { host: "<script>x</script>" } }, (r) => {
      let body = "";
      r.on("data", (c) => (body += c));
      r.on("end", () => resolve(body));
    }).end();
  });
  assert.ok(!forged.includes("<script>"));
  assert.match(forged, /&#60;script&#62;/);
  assert.equal((await call("POST", "/", { id: "h3" }, {})).status, 404, "only GET");
});

test("everything else needs the bearer token", async () => {
  const bad: Record<string, string>[] = [
    {},
    { authorization: TOKEN },
    { authorization: `Bearer ${TOKEN}x` },
    { authorization: `Bearer ${TOKEN.slice(0, -1)}` },
    { authorization: `Bearer ${TOKEN.replace("0", "1")}` },
    { authorization: `Basic ${TOKEN}` },
    { authorization: "Bearer " },
    { authorization: `Bearer ${TOKEN}${"x".repeat(200)}` },
    { authorization: `Bearer ${"é".repeat(TOKEN.length)}` },
  ];
  for (const headers of bad) {
    for (const [method, path] of [["GET", "/busybar/v1/debrief"], ["POST", "/busybar/v1/dismiss"], ["GET", "/busybar/v1/nope"]] as const) {
      const r = await call(method, path, method === "POST" ? { id: "h3" } : undefined, headers);
      assert.equal(r.status, 401, `${method} ${path} ${JSON.stringify(headers)}`);
      assert.deepEqual(r.json, { error: "unauthorized" });
      assert.equal(calls.length, 0, "no handler runs without the token");
    }
  }
});

test("the post token reaches only post, ask and GET ask; every other route is 403 and runs no handler", async () => {
  const p = await call("POST", "/busybar/v1/post", { text: "Build failed", from: "ci" }, postAuth);
  assert.equal(p.status, 200);
  assert.deepEqual(p.json, { ok: true, id: "h9", state: "busy" });
  assert.deepEqual(calls, [{ fn: "post", args: ["ci", "Build failed"] }]);

  const a = await call("POST", "/busybar/v1/ask", { text: "Deploy?", choices: ["Go", "Hold"], from: "postie" }, postAuth);
  assert.deepEqual(a.json, { ok: true, id: "a7", state: "free" });
  const got = await call("GET", "/busybar/v1/ask?id=a7", undefined, postAuth);
  assert.equal(got.status, 200);
  assert.deepEqual(got.json, { id: "a7", status: "answered", choice: 1, answer: "Wait" });

  const forbidden = [
    ["GET", "/busybar/v1/debrief", undefined],
    ["POST", "/busybar/v1/answer", { id: "a1", choice: 0 }],
    ["POST", "/busybar/v1/dismiss", { id: "h3" }],
    ["POST", "/busybar/v1/next", { id: "n1" }],
    ["POST", "/busybar/v1/debrief", { id: "h3" }],
    ["GET", "/busybar/v1/post", undefined],
    ["GET", "/busybar/v1/answer", undefined],
    ["DELETE", "/busybar/v1/ask", undefined],
    ["PUT", "/busybar/v1/post", { text: "x" }],
    ["GET", "/busybar/v1/nope", undefined],
    ["POST", "/busybar/v1/unknown", { id: "h3" }],
  ] as const;
  for (const [method, path, body] of forbidden) {
    const r = await call(method, path, body, postAuth);
    assert.equal(r.status, 403, `${method} ${path}`);
    assert.deepEqual(r.json, { error: "forbidden" });
    assert.equal(calls.length, 0, `no handler runs for ${method} ${path}`);
  }
});

test("the post token reads back only the asks it made; the Bar token reads any", async () => {
  // a9 exists, but was asked with the Bar token: to the post token it is not found, and the handler never runs.
  await call("POST", "/busybar/v1/ask", { text: "Ship?", choices: ["Yes", "No"], from: "bar-side" });
  const theirs = await call("GET", "/busybar/v1/ask?id=a9", undefined, postAuth);
  assert.equal(theirs.status, 404);
  assert.deepEqual(theirs.json, { error: "not_found" });
  assert.equal(calls.length, 0);
  assert.equal((await call("GET", "/busybar/v1/ask?id=a1", undefined, postAuth)).status, 404);
  assert.equal((await call("GET", "/busybar/v1/ask", undefined, postAuth)).status, 400);
  // The Bar token keeps working on every route, scripts' asks included.
  await call("POST", "/busybar/v1/ask", { text: "Deploy?", choices: ["Go", "Hold"], from: "postie" }, postAuth);
  assert.equal((await call("GET", "/busybar/v1/ask?id=a7")).status, 200);
  assert.equal((await call("GET", "/busybar/v1/ask?id=a9")).status, 200);
  assert.equal((await call("GET", "/busybar/v1/debrief")).status, 200);
});

test("a wrong post token is 401 like any wrong token", async () => {
  for (const authorization of [`Bearer ${POST_TOKEN}x`, `Bearer ${POST_TOKEN.slice(0, -1)}`, POST_TOKEN]) {
    const r = await call("POST", "/busybar/v1/post", { text: "hi" }, { authorization });
    assert.equal(r.status, 401, authorization);
    assert.equal(calls.length, 0);
  }
});

test("without a post token configured, nothing but the Bar token gets in", async () => {
  const bare = createListener(TOKEN, handlers, () => {});
  await new Promise<void>((r) => bare.listen(0, "127.0.0.1", r));
  const a = bare.address();
  const url = `http://127.0.0.1:${typeof a === "object" && a ? a.port : 0}/busybar/v1/post`;
  try {
    const send = (authorization: string) =>
      fetch(url, { method: "POST", headers: { authorization, "content-type": "application/json" }, body: '{"text":"hi"}' }).then((r) => r.status);
    assert.equal(await send("Bearer "), 401, "an empty post token never matches");
    assert.equal(await send(`Bearer ${POST_TOKEN}`), 401);
    assert.equal(await send(`Bearer ${TOKEN}`), 200);
  } finally {
    await new Promise<void>((r) => bare.close(() => r()));
  }
});

test("the token survives stray spaces after Bearer", async () => {
  assert.equal((await call("GET", "/busybar/v1/debrief", undefined, { authorization: `Bearer   ${TOKEN}  ` })).status, 200);
});

test("GET debrief returns the handler's document; query strings are ignored", async () => {
  const r = await call("GET", "/busybar/v1/debrief?since=1");
  assert.equal(r.status, 200);
  assert.deepEqual(r.json, { v: 1, state: "free", items: [] });
  assert.deepEqual(calls, [{ fn: "debrief", args: [] }]);
});

test("POST answer passes id and choice; unknown id or choice is 404", async () => {
  assert.deepEqual((await call("POST", "/busybar/v1/answer", { id: "a1", choice: 0 })).json, { ok: true });
  assert.deepEqual(calls, [{ fn: "answer", args: ["a1", 0] }]);
  const wrong = await call("POST", "/busybar/v1/answer", { id: "a1", choice: 3 });
  assert.equal(wrong.status, 404);
  assert.deepEqual(wrong.json, { error: "not_found" });
  assert.equal((await call("POST", "/busybar/v1/answer", { id: "a9", choice: 0 })).status, 404);
});

test("POST answer without a numeric choice is 400 and never reaches the handler", async () => {
  for (const body of [{ id: "a1" }, { id: "a1", choice: "0" }, { id: "a1", choice: null }]) {
    const r = await call("POST", "/busybar/v1/answer", body);
    assert.equal(r.status, 400, JSON.stringify(body));
    assert.deepEqual(r.json, { error: "bad_request" });
    assert.equal(calls.length, 0);
  }
});

test("POST dismiss and next pass the id", async () => {
  assert.equal((await call("POST", "/busybar/v1/dismiss", { id: "h3" })).status, 200);
  assert.deepEqual(calls, [{ fn: "dismiss", args: ["h3"] }]);
  assert.equal((await call("POST", "/busybar/v1/dismiss", { id: "h99" })).status, 404);
  assert.equal((await call("POST", "/busybar/v1/next", { id: "n1" })).status, 200);
  assert.deepEqual(calls, [{ fn: "acceptNext", args: ["n1"] }]);
  assert.equal((await call("POST", "/busybar/v1/next", { id: "n2" })).status, 404);
});

test("POST bodies that aren't an object with a string id are 400", async () => {
  for (const body of ["", "not json", "[]", "null", "\"h3\"", JSON.stringify({ id: 3 }), JSON.stringify({ id: "" }), JSON.stringify({})]) {
    for (const path of ["/busybar/v1/answer", "/busybar/v1/dismiss", "/busybar/v1/next"]) {
      const r = await call("POST", path, body);
      assert.equal(r.status, 400, `${path} ${body}`);
      assert.equal(calls.length, 0);
    }
  }
});

test("POST post: text and an optional sender; answers with the id and the Bar's state", async () => {
  const r = await call("POST", "/busybar/v1/post", { text: "Nightly build failed", from: "ci" });
  assert.equal(r.status, 200);
  assert.deepEqual(r.json, { ok: true, id: "h9", state: "busy" });
  assert.deepEqual(calls, [{ fn: "post", args: ["ci", "Nightly build failed"] }]);
  await call("POST", "/busybar/v1/post", { text: "no sender" });
  assert.deepEqual(calls, [{ fn: "post", args: ["script", "no sender"] }], "a missing sender is 'script'");
});

test("POST post and ask refuse bad text, senders and choices before any handler runs", async () => {
  const bad: [string, unknown][] = [
    ["/busybar/v1/post", {}],
    ["/busybar/v1/post", { text: "" }],
    ["/busybar/v1/post", { text: "   " }],
    ["/busybar/v1/post", { text: 5 }],
    ["/busybar/v1/post", { text: "x".repeat(301) }],
    ["/busybar/v1/post", { text: "ok", from: "" }],
    ["/busybar/v1/post", { text: "ok", from: 3 }],
    ["/busybar/v1/post", { text: "ok", from: "x".repeat(17) }],
    ["/busybar/v1/post", "not json"],
    ["/busybar/v1/ask", { text: "Merge?" }],
    ["/busybar/v1/ask", { text: "Merge?", choices: ["Only one"] }],
    ["/busybar/v1/ask", { text: "Merge?", choices: ["a", "b", "c", "d", "e"] }],
    ["/busybar/v1/ask", { text: "Merge?", choices: ["ok", ""] }],
    ["/busybar/v1/ask", { text: "Merge?", choices: ["ok", 2] }],
    ["/busybar/v1/ask", { text: "Merge?", choices: ["ok", "x".repeat(17)] }],
    ["/busybar/v1/ask", { choices: ["a", "b"] }],
  ];
  for (const [path, body] of bad) {
    const r = await call("POST", path, body);
    assert.equal(r.status, 400, `${path} ${JSON.stringify(body)}`);
    assert.deepEqual(r.json, { error: "bad_request" });
    assert.equal(calls.length, 0);
  }
});

test("POST ask refuses choices that look the same or empty on the Bar, and says why (#149)", async () => {
  for (const choices of [["是", "否"], ["Café", "Cafe"]]) {
    const r = await call("POST", "/busybar/v1/ask", { text: "Pick?", choices });
    assert.equal(r.status, 400);
    assert.equal(r.json.error, "bad_request");
    assert.match(String(r.json.message), /on the Bar/);
  }
  assert.equal(calls.length, 0);
  assert.equal((await call("POST", "/busybar/v1/ask", { text: "Pick?", choices: ["Später", "Jetzt"] })).status, 200);
});

test("POST ask passes trimmed choices; GET ask?id= returns the outcome", async () => {
  const r = await call("POST", "/busybar/v1/ask", { text: "Deploy now?", choices: [" Deploy ", "Wait"], from: "deploy" });
  assert.deepEqual(r.json, { ok: true, id: "a9", state: "free" });
  assert.deepEqual(calls, [{ fn: "ask", args: ["deploy", "Deploy now?", ["Deploy", "Wait"]] }]);
  const got = await call("GET", "/busybar/v1/ask?id=a9");
  assert.deepEqual(got.json, { id: "a9", status: "answered", choice: 1, answer: "Wait" });
  assert.equal((await call("GET", "/busybar/v1/ask?id=a1")).status, 404);
  assert.equal((await call("GET", "/busybar/v1/ask")).status, 400);
  assert.equal((await call("GET", "/busybar/v1/ask?id=a9", undefined, {})).status, 401, "needs the token");
});

test("POST ask answers 429 too_many_asks when the store refuses it", async () => {
  const r = await call("POST", "/busybar/v1/ask", { text: "Full?", choices: ["a", "b"], from: "ci" });
  assert.equal(r.status, 429);
  assert.deepEqual(r.json, { error: "too_many_asks" });
});

function post(body: string, declareLength: boolean) {
  calls.length = 0;
  return new Promise<{ status: number | "reset"; json: string }>((resolve) => {
    const headers: Record<string, string | number> = { ...auth, "content-type": "application/json" };
    if (declareLength) headers["content-length"] = Buffer.byteLength(body);
    const req = request(`${base}/busybar/v1/dismiss`, { method: "POST", headers }, (res) => {
      let json = "";
      res.on("data", (c) => (json += c));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, json }));
    });
    req.on("error", () => resolve({ status: "reset", json: "" }));
    if (declareLength) return req.end(body);
    // Chunked, with no length up front: the listener has to count as it reads.
    for (let i = 0; i < body.length; i += 512) req.write(body.slice(i, i + 512));
    req.end();
  });
}

test("a body over 2 KB is a 400 bad_request, declared or not, and the handler never runs", async () => {
  const big = JSON.stringify({ id: "h3", pad: "x".repeat(4096) });
  for (const declared of [true, false]) {
    const r = await post(big, declared);
    assert.equal(r.status, 400, `declared ${declared}`);
    assert.deepEqual(JSON.parse(r.json), { error: "bad_request" });
    assert.ok(!calls.some((c) => c.fn === "dismiss"), "dismiss never ran");
  }
  // A chunked body under the limit still works.
  assert.equal((await post(JSON.stringify({ id: "h3" }), false)).status, 200);
});

test("slow clients are cut off", () => {
  assert.equal(server.requestTimeout, 10_000);
  assert.equal(server.headersTimeout, 10_000);
});

test("wrong methods and unknown paths under /busybar/v1/ are 404", async () => {
  assert.equal((await call("POST", "/busybar/v1/debrief", { id: "h3" })).status, 404);
  assert.equal((await call("GET", "/busybar/v1/answer")).status, 404);
  assert.equal((await call("DELETE", "/busybar/v1/dismiss")).status, 404);
  assert.equal((await call("POST", "/busybar/v1/unknown", { id: "h3" })).status, 404);
  assert.equal((await call("PUT", "/busybar/v1/next", { id: "n1" })).status, 404);
});

test("a handler that throws gives 500 and is logged", async () => {
  failNext = true;
  const r = await call("GET", "/busybar/v1/debrief");
  assert.equal(r.status, 500);
  assert.deepEqual(r.json, { error: "internal" });
  assert.ok(logs.some((l) => /listener error: boom/.test(l)));
});

test("listener addresses: a wildcard bind lists this machine's real IPv4 addresses, never 0.0.0.0", () => {
  const nets = {
    lo: [{ address: "127.0.0.1", family: "IPv4", internal: true }],
    eth0: [
      { address: "192.168.1.20", family: "IPv4", internal: false },
      { address: "fe80::1", family: "IPv6", internal: false },
    ],
    wg0: [{ address: "10.8.0.2", family: "IPv4", internal: false }],
  } as unknown as Parameters<typeof listenerAddresses>[2];
  assert.deepEqual(listenerAddresses("0.0.0.0", 18790, nets), ["http://192.168.1.20:18790", "http://10.8.0.2:18790"]);
  assert.deepEqual(listenerAddresses("::", 1, nets), ["http://192.168.1.20:1", "http://10.8.0.2:1"]);
  assert.deepEqual(listenerAddresses("0.0.0.0", 5, {}), ["http://127.0.0.1:5"], "no network: loopback");
  assert.deepEqual(listenerAddresses("bar-host.local", 5, nets), ["http://bar-host.local:5"]);
  assert.deepEqual(listenerAddresses("fd00::2", 5, nets), ["http://[fd00::2]:5"]);
});
