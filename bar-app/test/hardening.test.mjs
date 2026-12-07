// Smaller hardening from the security pass (#151): a stale pair.json, a back made public while it shows a code,
// prototype-named ids, and a known token pointed at a new address.
import { test } from "node:test";
import assert from "node:assert/strict";
import { hostOf, linkBinding, movedLink, PAIR_FILE } from "../src/lib/pairing.ts";
import { back, front } from "../src/lib/views.ts";
import { boot } from "./app.mjs";
import { model } from "./helpers.mjs";

const A = "http://agent-a.test:18790";
const B = "http://agent-b.test:18790";

function clock(t) {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_700_000_000_000 });
}

/** A localStorage holding `initial`, for this test only. */
function storage(t, initial = {}) {
  const map = new Map(Object.entries(initial));
  const saved = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: { getItem: (k) => (map.has(k) ? map.get(k) : null), setItem: (k, v) => map.set(k, String(v)) },
  });
  t.after(() => {
    if (saved) Object.defineProperty(globalThis, "localStorage", saved);
    else delete globalThis.localStorage;
  });
  return map;
}

test("movedLink: a known token at a new address is held back; a new token is trusted on first use", () => {
  const stored = linkBinding({ address: A, token: "t" });
  assert.equal(movedLink(null, { address: B, token: "t" }), false);
  assert.equal(movedLink(stored, { address: A, token: "t" }), false);
  assert.equal(movedLink(stored, { address: `${A.toUpperCase()}/`, token: "t" }), false, "case and a trailing slash don't count");
  assert.equal(movedLink(stored, { address: B, token: "t" }), true);
  assert.equal(movedLink(stored, { address: B, token: "other" }), false);
  assert.equal(linkBinding({ address: A, token: "secret-token" }).includes("secret-token"), false, "the token is never kept");
  assert.equal(hostOf("http://user:pw@192.168.1.20:18790/x"), "192.168.1.20:18790");
});

test("the moved screen names the new host and offers OK to trust it", () => {
  const m = model(null, { failure: "moved", host: "agent-b.test:18790", entries: [] });
  const texts = back(m).map((e) => e.text);
  assert.ok(texts.includes("New address"));
  assert.ok(texts.includes("agent-b.test:18790"));
  assert.ok(texts.includes("TRUST"));
  assert.ok(front(m).some((e) => e.text === "Pair?"));
});

test("a stale pair.json is taken down when the app starts", async (t) => {
  clock(t);
  storage(t);
  const app = await boot(t);
  const removed = app.requests.indexOf("DELETE storage/remove");
  assert.ok(removed >= 0 && removed < app.requests.indexOf("GET apps/settings"), app.requests.join(", "));
});

test("a back switched to public while it shows the code takes the code down", async (t) => {
  clock(t);
  storage(t);
  let values = { address: "", token: "", screens: "back_private", story: false };
  const app = await boot(t, { settings: () => ({ values }) });
  for (let i = 0; i < 12; i++) await app.turn(-1);
  await app.press("start");
  assert.ok(app.files.has(PAIR_FILE));
  values = { ...values, screens: "both_public" };
  await app.tick(3000);
  assert.equal(app.files.has(PAIR_FILE), false);
  assert.ok(app.texts("back").some((s) => s.includes("set to public")), app.texts("back").join(" | "));
  assert.equal(app.texts("back").some((s) => s.startsWith("pair ")), false);
});

test("an ask id like `constructor` still sends a real choice", async (t) => {
  clock(t);
  storage(t);
  const sent = [];
  const debrief = {
    v: 1,
    state: "free",
    block: null,
    ledger: { blocks: 0, held: 0, focus_min: 0 },
    items: [{ id: "constructor", kind: "ask", agent: "main", text: "Ship it?", choices: ["Yes", "No"] }],
    next: null,
    poll_s: 30,
  };
  const app = await boot(t, {
    settings: { values: { address: A, token: "t", screens: "back_private" } },
    routes: {
      "GET /busybar/v1/debrief": () => debrief,
      "POST /busybar/v1/answer": (body) => {
        sent.push(body);
        return {};
      },
    },
  });
  await app.press("ok");
  await app.press("start");
  assert.deepEqual(sent, [{ id: "constructor", choice: 1 }]);
});

test("a known token pointed at a new address is not sent until the user trusts it", async (t) => {
  clock(t);
  storage(t, { link: linkBinding({ address: A, token: "t" }) });
  const app = await boot(t, {
    settings: { values: { address: B, token: "t", screens: "back_private" } },
    routes: { "GET /busybar/v1/debrief": () => ({ v: 1, state: "free", block: null, ledger: {}, items: [], next: null, poll_s: 30 }) },
  });
  assert.equal(app.requests.includes("GET /busybar/v1/debrief"), false, "nothing went to the new address");
  assert.ok(app.texts("back").includes("New address"));
  await app.tick(60_000);
  assert.equal(app.requests.includes("GET /busybar/v1/debrief"), false);
  await app.press("ok");
  assert.ok(app.requests.includes("GET /busybar/v1/debrief"));
});
