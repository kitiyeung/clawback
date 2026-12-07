// src/main.ts end to end against a fake Bar (test/app.mjs): settings, pairing and the keys.
import { test } from "node:test";
import assert from "node:assert/strict";
import { backPrivateOf, pairingBack, PAIR_FILE } from "../src/lib/pairing.ts";
import { boot, deferred } from "./app.mjs";

const LISTENER = "http://agent.test:18790";
const SECRET = "SECRET question";
const DEBRIEF = {
  v: 1,
  state: "free",
  block: null,
  ledger: { blocks: 1, held: 0, focus_min: 25 },
  items: [{ id: "a1", kind: "ask", agent: "main", text: SECRET, choices: ["SECRET yes", "SECRET no"] }],
  next: null,
  poll_s: 30,
};

function clock(t) {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_700_000_000_000 });
}

/** Turns the wheel down to the last row: in the demo that is "Connect your agents". */
async function toLastRow(app) {
  for (let i = 0; i < 12; i++) await app.turn(-1);
}

const secretOnBack = (app) => app.texts("back").some((s) => s.includes("SECRET"));

test("backPrivateOf fails closed: no settings or an unknown value means a public back", () => {
  assert.equal(backPrivateOf(null), false);
  assert.equal(backPrivateOf({ screens: "both_public" }), false);
  assert.equal(backPrivateOf({ screens: "something_new" }), false);
  assert.equal(backPrivateOf({ screens: 1 }), false);
  assert.equal(backPrivateOf({ screens: "back_private" }), true);
  // Never saved with `screens`: the settings page's default, back private.
  assert.equal(backPrivateOf({}), true);
});

test("when the settings can't be read the back is public: pairing shows no code", async (t) => {
  clock(t);
  const app = await boot(t, {
    settings: () => {
      throw "busy";
    },
  });
  await toLastRow(app);
  await app.press("start");
  assert.ok(app.texts("back").some((s) => s.includes("set to public")), app.texts("back").join(" | "));
  assert.equal(app.requests.includes("POST storage/write"), false);
  assert.equal(app.files.has(PAIR_FILE), false);
});

test("a failed settings read is tried again, and a saved listener then takes over from the demo", async (t) => {
  clock(t);
  let reads = 0;
  const app = await boot(t, {
    settings: () => {
      reads++;
      if (reads < 3) throw "busy";
      return { values: { address: LISTENER, token: "t", screens: "back_private", demo: false } };
    },
    routes: { "GET /busybar/v1/debrief": () => DEBRIEF },
  });
  assert.equal(reads, 1);
  await app.tick(15_000);
  assert.equal(reads, 2);
  assert.equal(app.requests.includes("GET /busybar/v1/debrief"), false);
  // Backs off: 30 s after the second failure.
  await app.tick(15_000);
  assert.equal(reads, 2);
  await app.tick(15_000);
  assert.equal(reads, 3);
  assert.ok(app.requests.includes("GET /busybar/v1/debrief"));
  assert.ok(secretOnBack(app), "the private back shows the question once the settings say so");
  // No more retries once the read worked.
  await app.tick(300_000);
  assert.equal(reads, 3);
});

test("pairing re-reads `screens`: a back switched to public while pairing shows no private text", async (t) => {
  clock(t);
  let values = { address: "", token: "", screens: "back_private", demo: false, story: false };
  const app = await boot(t, { settings: () => ({ values }), routes: { "GET /busybar/v1/debrief": () => DEBRIEF } });
  await toLastRow(app);
  await app.press("start");
  assert.ok(app.files.has(PAIR_FILE), "a private back shows a code");
  values = { address: LISTENER, token: "t", screens: "both_public", demo: false };
  await app.tick(3000);
  assert.ok(app.requests.includes("GET /busybar/v1/debrief"));
  assert.equal(app.files.has(PAIR_FILE), false);
  assert.equal(secretOnBack(app), false, app.texts("back").join(" | "));
});

test("quit clears the settings retry", async (t) => {
  clock(t);
  let reads = 0;
  const app = await boot(t, {
    settings: () => {
      reads++;
      throw "busy";
    },
  });
  await app.press("back", "long");
  await app.tick(0);
  assert.ok(app.unbound);
  await app.tick(600_000);
  assert.equal(reads, 1);
});

test("pairing's hint names where Back goes", () => {
  const p = { code: "23456A", expiresMs: 600_000, barAddress: "" };
  const hint = (els) => els.find((e) => e.id === "p_hint").text;
  assert.match(hint(pairingBack(p, 0)), /Back: demo$/);
  assert.match(hint(pairingBack(p, 0, false, "quit")), /Back: quit$/);
  assert.match(hint(pairingBack(null, 0, false, "quit")), /Back: quit$/);
  assert.equal(hint(pairingBack(p, 0, true, "quit")), "Back: quit");
});

test("Offline: Back pairs, and a second Back quits as the hint says", async (t) => {
  clock(t);
  const app = await boot(t, { settings: { values: { address: LISTENER, token: "t", screens: "back_private" } } });
  assert.ok(app.texts("back").includes("Offline"));
  await app.press("back");
  assert.ok(app.files.has(PAIR_FILE));
  assert.ok(app.texts("back").some((s) => s.endsWith("Back: quit")), app.texts("back").join(" | "));
  await app.press("back");
  await app.tick(0);
  assert.ok(app.unbound, "the second Back quits");
  assert.equal(app.files.has(PAIR_FILE), false);
});

test("demo: Back on the pairing screen returns to the list, and the wheel can't move it meanwhile", async (t) => {
  clock(t);
  const app = await boot(t, { settings: DEMO });
  await toLastRow(app);
  await app.press("start");
  assert.ok(app.texts("back").some((s) => s.endsWith("Back: demo")));
  await app.turn(1);
  await app.turn(1);
  await app.press("back");
  assert.equal(app.unbound, false);
  assert.ok(app.texts("back").includes("GET A CODE"), "still on the Connect row: " + app.texts("back").join(" | "));
});

test("Start on a question a public back can't show does nothing; Back dismisses it", async (t) => {
  clock(t);
  const app = await boot(t, {
    settings: { values: { address: LISTENER, token: "t", screens: "both_public" } },
    routes: {
      "GET /busybar/v1/debrief": () => DEBRIEF,
      "POST /busybar/v1/dismiss": () => ({}),
      "POST /busybar/v1/answer": () => ({}),
    },
  });
  assert.ok(app.texts("back").includes("DISMISS"));
  await app.press("start");
  assert.equal(app.requests.some((r) => r.includes("/busybar/v1/dismiss") || r.includes("/busybar/v1/answer")), false);
  await app.press("back");
  assert.ok(app.requests.includes("POST /busybar/v1/dismiss"));
});

/** A storage write the test lets land when it chooses; `gates` holds one per write, in order. */
function heldWrites() {
  const gates = [];
  const route = async (body, query, files) => {
    const gate = deferred();
    gates.push(gate);
    await gate.promise;
    files.set(query.get("path"), body);
    return null;
  };
  return { gates, route };
}

const DEMO = { values: { address: "", token: "", screens: "back_private", story: false } };
const count = (app, key) => app.requests.filter((r) => r === key).length;

test("Back while the code is being written: the late code is taken down and nothing polls", async (t) => {
  clock(t);
  const writes = heldWrites();
  const app = await boot(t, { settings: DEMO, routes: { "POST storage/write": writes.route } });
  await toLastRow(app);
  await app.press("start");
  assert.equal(writes.gates.length, 1);
  await app.press("back");
  writes.gates[0].resolve();
  await app.tick(0);
  assert.equal(app.files.has(PAIR_FILE), false, "no code stays on the Bar after leaving the screen");
  const reads = count(app, "GET apps/settings");
  await app.tick(30_000);
  assert.equal(count(app, "GET apps/settings"), reads, "no pairing poll after leaving");
});

test("quit while the code is being written: the code is taken down and no timer is set after quit", async (t) => {
  clock(t);
  const writes = heldWrites();
  const app = await boot(t, { settings: DEMO, routes: { "POST storage/write": writes.route } });
  await toLastRow(app);
  await app.press("start");
  await app.press("back", "long");
  writes.gates[0].resolve();
  await app.tick(0);
  assert.ok(app.unbound);
  assert.equal(app.files.has(PAIR_FILE), false);
  const reads = count(app, "GET apps/settings");
  await app.tick(30_000);
  assert.equal(count(app, "GET apps/settings"), reads);
});

test("Start while a code is being made is ignored: one write, one poll loop", async (t) => {
  clock(t);
  const writes = heldWrites();
  const app = await boot(t, { settings: DEMO, routes: { "POST storage/write": writes.route } });
  await toLastRow(app);
  await app.press("start");
  await app.press("start");
  assert.equal(writes.gates.length, 1);
  writes.gates[0].resolve();
  await app.tick(0);
  assert.ok(app.files.has(PAIR_FILE));
  const reads = count(app, "GET apps/settings");
  await app.tick(3000);
  assert.equal(count(app, "GET apps/settings"), reads + 1, "the settings are polled once per tick");
  await app.tick(3000);
  assert.equal(count(app, "GET apps/settings"), reads + 2);
});

test("quit while an expired code is being renewed: the new code is taken down", async (t) => {
  clock(t);
  const writes = heldWrites();
  const app = await boot(t, { settings: DEMO, routes: { "POST storage/write": writes.route } });
  await toLastRow(app);
  await app.press("start");
  writes.gates[0].resolve();
  await app.tick(0);
  // Ten minutes of polling, then the renewal write starts and is held.
  for (let i = 0; i < 201 && writes.gates.length < 2; i++) await app.tick(3000);
  assert.equal(writes.gates.length, 2);
  await app.press("back", "long");
  writes.gates[1].resolve();
  await app.tick(0);
  assert.ok(app.unbound);
  assert.equal(app.files.has(PAIR_FILE), false);
  const reads = count(app, "GET apps/settings");
  await app.tick(30_000);
  assert.equal(count(app, "GET apps/settings"), reads);
});
