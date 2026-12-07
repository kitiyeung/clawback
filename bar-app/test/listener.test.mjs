// A listener that accepts but never answers (#150): requests time out, keys and polling keep working, focus starts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { LISTENER_TIMEOUT_MS, remoteSource, withTimeout } from "../src/lib/source.ts";
import { boot } from "./app.mjs";

const LISTENER = "http://agent.test:18790";
const NEXT = { id: "n1", title: "Review PR", minutes: 30, agent: "main" };
const DEBRIEF = { v: 1, state: "free", block: null, ledger: { blocks: 0, held: 0, focus_min: 0 }, items: [], next: NEXT, poll_s: 30 };
const never = () => new Promise(() => undefined);

function clock(t) {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_700_000_000_000 });
}

test("withTimeout rejects after the limit and passes an answer through", async (t) => {
  clock(t);
  assert.equal(await withTimeout(Promise.resolve(7)), 7);
  let failed = null;
  withTimeout(never()).catch((err) => (failed = err));
  t.mock.timers.tick(LISTENER_TIMEOUT_MS - 1);
  await new Promise((r) => setImmediate(r));
  assert.equal(failed, null);
  t.mock.timers.tick(1);
  await new Promise((r) => setImmediate(r));
  assert.ok(failed instanceof Error);
});

test("a listener that never answers is offline after the timeout, and a post is a failure", async (t) => {
  clock(t);
  t.mock.method(globalThis, "fetch", never);
  t.mock.method(console, "error", () => undefined);
  const source = remoteSource(LISTENER, "t");
  const load = source.load();
  const post = source.dismiss("x");
  t.mock.timers.tick(LISTENER_TIMEOUT_MS);
  const loaded = await load;
  assert.equal(loaded.ok, false);
  assert.equal(loaded.failure, "offline");
  assert.equal(await post, false);
});

test("a body that never finishes counts as a bad answer, not a hang", async (t) => {
  clock(t);
  t.mock.method(globalThis, "fetch", async () => ({ ok: true, status: 200, headers: new Headers(), text: never }));
  const load = remoteSource(LISTENER, "t").load();
  await new Promise((r) => setImmediate(r));
  t.mock.timers.tick(LISTENER_TIMEOUT_MS);
  const loaded = await load;
  assert.equal(loaded.ok, false);
});

test("Start on the suggested block starts it even when the listener never answers /next", async (t) => {
  clock(t);
  const app = await boot(t, {
    settings: { values: { address: LISTENER, token: "t", screens: "back_private" } },
    routes: {
      "GET /busybar/v1/debrief": () => DEBRIEF,
      "POST /busybar/v1/next": never,
      "GET busy/profiles/busy": () => ({ id: "p", busy_bar_settings: {} }),
      "PUT busy/snapshot": () => ({}),
    },
  });
  await app.press("start");
  assert.ok(app.requests.includes("POST /busybar/v1/next"), "the plugin is told first");
  assert.ok(!app.requests.includes("PUT busy/snapshot"), "a working listener gets the time to hear it before the app closes");
  await app.tick(LISTENER_TIMEOUT_MS);
  assert.ok(app.requests.includes("PUT busy/snapshot"), "the block starts once the request times out");
});

test("a stalled debrief request doesn't stop polling or the keys", async (t) => {
  clock(t);
  let loads = 0;
  const app = await boot(t, {
    settings: { values: { address: LISTENER, token: "t", screens: "back_private" } },
    routes: {
      "GET /busybar/v1/debrief": () => {
        loads++;
        return never();
      },
    },
  });
  assert.equal(loads, 1);
  await app.tick(LISTENER_TIMEOUT_MS);
  assert.ok(app.texts("back").includes("Offline"), app.texts("back").join(" | "));
  // Polling goes on with the backoff (15 s after the first failure).
  await app.tick(15_000);
  assert.equal(loads, 2);
  // OK retries now, since nothing is left in flight once the second load times out.
  await app.tick(LISTENER_TIMEOUT_MS);
  await app.press("ok");
  assert.equal(loads, 3);
});
