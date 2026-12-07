// End-to-end tests: the BUILT Bar app (bar-app/dist) runs headless against a fake BUSY Bar, and the BUILT plugin
// (openclaw-plugin/dist) runs in-process with a fake OpenClaw api, its real listener and its real Bar watcher.
//
// Build first: (cd bar-app && npm ci && npm run build) and (cd openclaw-plugin && npm ci --ignore-scripts && npm run build)
// Run: node --test tools/e2e.test.mjs        (Node 24; see docs/e2e.md)
// E2E_FRAMES=docs/e2e-frames also writes approximate PNGs of the main screens there.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:net";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { startFakeBar } from "./fake-bar.mjs";
import { startHeadlessApp, unpackApp, REPO } from "./headless-bar.mjs";
import { loadPlugin } from "./plugin-harness.mjs";
import { renderBothPng, describe } from "./render-frame.mjs";

const APP = unpackApp();
const APP_ID = APP.manifest.id;
const FAST = 50; // app timers run 50 times faster where waiting is the point (backoff, polls, the demo's late ask)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function until(check, timeoutMs = 6000, what = "condition") {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const v = await check();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(25);
  }
}

async function freePort() {
  const s = createServer();
  await new Promise((r) => s.listen(0, "127.0.0.1", r));
  const port = s.address().port;
  await new Promise((r) => s.close(r));
  return port;
}

const framesDir = process.env.E2E_FRAMES ? join(REPO, process.env.E2E_FRAMES) : null;
function frame(app, name) {
  if (!framesDir) return;
  mkdirSync(framesDir, { recursive: true });
  writeFileSync(join(framesDir, `${name}.png`), renderBothPng(app.screen(), 4));
  writeFileSync(join(framesDir, `${name}.txt`), `${describe(app.screen())}\n`);
}

const allTexts = (bar, display) => bar.drawn.filter((d) => (!display || d.display === display) && d.element.type === "text").map((d) => d.element.text);

/** Every text the app ever drew that contains one of `secrets`. */
function leaks(bar, secrets, display) {
  return allTexts(bar, display).filter((t) => secrets.some((s) => t.toLowerCase().includes(s.toLowerCase())));
}

/**
 * The front faces the room: every text it ever showed must be one of these counts or states, in every mode. A new
 * front string has to be added here on purpose.
 */
const FRONT_ALLOWED = [
  // The demo's opening story: a pretend countdown and counts, each labelled DEMO.
  /^Focus$/, /^DEMO (25 min|\d+ held|to phone)$/, /^\d+:\d\d$/, /^block done$/,
  /^-- (held|blocks)$/, /^Token\?$/, /^Offline$/, /^see back$/, /^All clear$/, /^Pairing$/,
  /^\d+ asks?$/, /^\d+k? held(, \d+ blocks?| today)?$/,
  /^\d+ blocks?(, \d+ min|, \d+h( \d+m)?| today)?$/, /^(\d+ min|\d+h( \d+m)?)( today)?$/,
  // The demo's public "now working on" label (busybar_label marks a label public; the live tests set none).
  /^Shipping Clawback v1$/,
];
function assertFrontCountsOnly(bar) {
  const odd = [...new Set(allTexts(bar, "front"))].filter((t) => !FRONT_ALLOWED.some((re) => re.test(t)));
  assert.deepEqual(odd, [], "the front only ever shows counts");
}

/** Rules every run must keep: no app errors, no lint, priority 50 only, no sound during focus, a counts-only front. */
function assertInvariants(bar, app) {
  assert.deepEqual(app.errors, [], "no unhandled errors in the app");
  assert.deepEqual(bar.lint, [], "no lint on the fake Bar");
  for (const r of bar.requests) if (r.path === "/api/display/draw" && r.method === "POST") assert.equal(r.body.priority, 50, "draws at priority 50");
  assert.ok(bar.sounds.every((s) => !s.focused), "never a sound during focus");
  assertFrontCountsOnly(bar);
}

/** Waits until the front's two lines are `one` and `two` (a string or a regex). */
function waitFront(app, one, two, timeoutMs = 8000) {
  const ok = (want, got) => (want instanceof RegExp ? want.test(got ?? "") : want === got);
  return app.waitFor(() => {
    const f = app.texts("front");
    return ok(one, f[0]) && ok(two, f[1]);
  }, timeoutMs, `front ${one} / ${two}`);
}
const puts = (bar) => bar.requests.filter((r) => r.method === "PUT" && r.path === "/api/busy/snapshot");
const byId = (app, id, display = "back") => app.screen()[display].find((e) => e.id === id);
/** The card's body: its large lines joined. */
const bodyOf = (app) => app.screen().back.filter((e) => /^b_t\d$/.test(e.id)).sort((a, b) => a.y - b.y).map((e) => e.text).join(" ");
/** The key hints along the bottom, as "KEY ACTION KEY ACTION". */
const hintsOf = (app) => app.screen().back.filter((e) => /^b_h\d+$/.test(e.id)).sort((a, b) => a.x - b.x).map((e) => e.text).join(" ");
/** The outlined label under the body: the chosen answer, or a block's length. */
function pilled(app) {
  const pill = byId(app, "b_pill");
  return pill && app.screen().back.find((e) => /^b_c\d$/.test(e.id) && e.x === pill.x + 6)?.text;
}
const waitBody = (app, re, timeoutMs = 4000) => app.waitFor(() => re.test(bodyOf(app)), timeoutMs, `body ${re}`);
const waitHints = (app, s, timeoutMs = 4000) => app.waitFor(() => hintsOf(app) === s, timeoutMs, `hints ${s}`);
const waitPill = (app, s, timeoutMs = 4000) => app.waitFor(() => pilled(app) === s, timeoutMs, `pill ${s}`);
/** The character on a display: its animation file and section. */
const critter = (app, display = "front") => byId(app, display === "front" ? "f_char" : "b_char", display);

// ---------------------------------------------------------------------------------------------------------------
// (a) Demo mode
// ---------------------------------------------------------------------------------------------------------------

/** The demo tests start on the debrief; the opening story has its own test. */
const NO_STORY = { story: false };

const DEMO_PRIVATE = [
  "Ship v1", "Book the 3pm", "Review PR", "Write the README", "passed CI", "washing machine", "Invoice", "papers",
  "Daily digest", "Front door", "Tomorrow", "Book it", "coffee", "Order",
];

test("demo story: you focus, Pinch holds silently, the block ends, the debrief opens on the first question", async () => {
  const bar = await startFakeBar();
  const app = await startHeadlessApp({ bar, app: APP, timeScale: 4 });
  try {
    await waitFront(app, "Focus", "DEMO 25 min", 4000);
    assert.ok(app.texts("back").includes("DEMO: HOW CLAWBACK WORKS"));
    frame(app, "story-start");
    await waitFront(app, /^\d+:\d\d$/, /^DEMO \d+ held$/, 4000);
    await app.waitFor(() => app.texts("back").some((t) => t === "Sam: allowed"), 6000, "the allowed item");
    frame(app, "story-through");
    await waitFront(app, "8 held", "block done", 6000);
    assert.ok(app.texts("back").includes("Held 8"));
    frame(app, "story-end");
    // The debrief, opened on the first question, coaching the wheel until the first key.
    await waitFront(app, "2 asks", "21 held today", 6000);
    await waitBody(app, /^Ship v1 to the catalog today\?$/);
    await app.waitText(/^2\/11$/);
    assert.equal(hintsOf(app), "TURN THE WHEEL: WHAT PINCH HELD");
    frame(app, "story-coached");
    app.down();
    await waitBody(app, /^Book the 3pm call with Sam\?$/);
    await waitHints(app, "OK CHANGE START SEND BACK SKIP");
    // Sounds: the focus sound as the block starts and a tune as it ends, nothing in between.
    const played = bar.sounds.map((s) => s.path ?? s.stock_path);
    assert.deepEqual(played.slice(0, 2), ["sounds/focus.snd", "sounds/clear.snd"]);
    assertInvariants(bar, app);
  } finally {
    await app.stop();
    await bar.close();
  }
});

test("demo story: any key skips it; on a public back it never shows what anyone said", async () => {
  const bar = await startFakeBar();
  const app = await startHeadlessApp({ bar, app: APP, settings: { screens: "both_public" } });
  try {
    await waitFront(app, /^\d+:\d\d$/, /^DEMO \d+ held$/, 8000);
    await app.waitFor(() => app.texts("back").some((t) => t === "Allowed"), 10000, "the allowed item, without a name");
    app.press("ok");
    await waitFront(app, "2 asks", "21 held today", 3000);
    assert.deepEqual(leaks(bar, [...DEMO_PRIVATE, "Sam", "Client"]), []);
    assertInvariants(bar, app);
  } finally {
    await app.stop();
    await bar.close();
  }
});

test("demo: front shows counts (and the public label once no ask waits); wheel, OK, Start and Back work; Start on the next block starts BUSY", async () => {
  const bar = await startFakeBar();
  const app = await startHeadlessApp({ bar, app: APP, settings: NO_STORY });
  try {
    await waitFront(app, "2 asks", "21 held today");
    await app.waitText(/^1\/11$/);
    await app.settle();
    frame(app, "demo-start");
    assert.deepEqual({ ...critter(app), id: 0 }, { id: 0, type: "animation", path: "animations/pinch.anim", x: 0, y: 0, display: "front", section: "alert", loop: true }, "the crab, alert: asks wait");
    assert.ok(app.texts("back").includes("DEMO: AFTER 25 MIN FOCUS"));
    assert.equal(byId(app, "b_who").text, "Next block");
    assert.equal(bodyOf(app), "Review PR #31");
    assert.equal(pilled(app), "25 MIN");
    assert.equal(hintsOf(app), "START FOCUS OK LENGTH BACK SKIP");

    // The wheel: up at the top stays, down moves down the list (clockwise, delta 1, is up on the Bar).
    app.up();
    await app.settle();
    await app.waitText(/^1\/11$/);
    app.down();
    await app.waitText(/^2\/11$/);
    await waitBody(app, /^Ship v1 to the catalog today\?$/);
    assert.equal(byId(app, "b_who").text, "main");
    assert.equal(pilled(app), "Yes");
    assert.equal(hintsOf(app), "OK CHANGE START SEND BACK SKIP");

    // OK cycles the choice; Start sends it, with a snip and a sound.
    app.press("ok");
    await waitPill(app, "Tomorrow");
    frame(app, "demo-ask-selected");
    app.press("start");
    await app.waitText(/^Sent "Tomorrow" to main$/);
    await waitFront(app, "1 ask", "21 held today");
    await until(() => bar.drawn.some((d) => d.element.id === "f_char" && d.element.section === "snip" && d.element.loop === false), 3000, "a snip");
    assert.equal(bar.sounds.at(-1).path, "sounds/sent.snd");
    frame(app, "demo-ask-sent");

    // Back dismisses: next is the second ask, then a held item. With no asks left the crab calms down.
    await waitBody(app, /^Book the 3pm call with Sam\?$/);
    app.press("back");
    await app.waitText(/^Dismissed$/);
    // No ask is waiting, so the demo's public label takes line two.
    await waitFront(app, "21 held", "Shipping Clawback v1");
    await waitBody(app, /^PR #31 passed CI and is ready to merge/);
    await app.waitFor(() => critter(app).section === "idle", 3000, "idle crab");
    assert.equal(bar.sounds.at(-1).path, "sounds/dismiss.snd");
    frame(app, "demo-held-item");
    app.press("start"); // Start on a held item dismisses it too
    await app.waitText(/^\d\/8$/);

    // Back to the top: OK on the suggestion cycles its length (25 -> 45), Start begins it. The Bar gets a SIMPLE
    // snapshot on the BUSY card and replaces the app.
    const profilesBefore = JSON.stringify(bar.profiles);
    app.up(10);
    await waitBody(app, /^Review PR #31$/);
    app.press("ok");
    await waitPill(app, "45 MIN");
    frame(app, "demo-next-length");
    app.press("start");
    const exit = await app.exit;
    assert.equal(exit.reason, "replaced by BUSY");
    const [put] = puts(bar);
    assert.ok(put, "PUT /api/busy/snapshot");
    assert.equal(put.js, true, "sent by the app");
    assert.equal(put.body.snapshot.type, "SIMPLE");
    assert.equal(put.body.snapshot.card_id, bar.profiles.busy.id);
    assert.equal(put.body.snapshot.time_left_ms, 45 * 60_000);
    assert.equal(put.body.snapshot.is_paused, false);
    assert.deepEqual(put.body.snapshot.busy_bar_settings, bar.profiles.busy.busy_bar_settings);
    assert.ok(put.body.snapshot_timestamp_ms <= bar.now(), "not in the future");
    assert.equal(bar.snapshot.snapshot.type, "SIMPLE");
    assert.ok(bar.focused);
    assert.equal(JSON.stringify(bar.profiles), profilesBefore, "profiles untouched");
    assert.equal(bar.sounds.at(-1).path, "sounds/focus.snd");
    assert.deepEqual(leaks(bar, DEMO_PRIVATE, "front"), []);
    assertInvariants(bar, app);
  } finally {
    await app.stop();
    await bar.close();
  }
});

test("demo: 'Focus now' comes after the items (then Connect your agents); OK cycles 15/25/45/60/90; Start begins it; the length is remembered", async () => {
  const bar = await startFakeBar();
  let app = await startHeadlessApp({ bar, app: APP, settings: NO_STORY });
  try {
    await app.waitText(/^1\/11$/);
    app.down(9); // "Focus now" is 10th: the Connect row comes after it in demo mode
    await app.waitText(/^10\/11$/);
    await app.waitFor(() => byId(app, "b_who")?.text === "Focus now", 3000, "Focus now");
    await waitHints(app, "START FOCUS OK LENGTH BACK QUIT");
    await waitPill(app, "25 MIN");
    assert.ok(app.texts("back").includes("WITH YOUR BUSY LOOK"));
    frame(app, "demo-focus-now");
    const seen = [];
    for (let i = 0; i < 6; i++) {
      app.press("ok");
      const label = await app.waitFor(() => {
        const p = pilled(app);
        return p && p !== (seen.at(-1) ?? "25 MIN") ? p : null;
      }, 3000, "length change");
      seen.push(label);
    }
    assert.deepEqual(seen.map((x) => Number(/(\d+) MIN/.exec(x)[1])), [45, 60, 90, 15, 25, 45]);
    app.press("ok"); // 60
    await waitPill(app, "60 MIN");
    app.press("start");
    assert.equal((await app.exit).reason, "replaced by BUSY");
    const [put] = puts(bar);
    assert.equal(put.body.snapshot.time_left_ms, 60 * 60_000);
    assert.equal(put.body.snapshot.card_id, bar.profiles.busy.id);
    assert.equal(bar.storageOf(APP_ID).focus_min, "60", "kept in localStorage");
    assertInvariants(bar, app);

    // The block ends; next time the app opens, "Focus now" starts at the last length.
    bar.endBlock();
    app = await startHeadlessApp({ bar, app: APP, settings: NO_STORY });
    await app.waitText(/^1\/11$/);
    app.down(9); // "Focus now" is 10th: the Connect row comes after it in demo mode
    await app.waitText(/^10\/11$/);
    await waitPill(app, "60 MIN");
    assertInvariants(bar, app);
  } finally {
    await app.stop();
    await bar.close();
  }
});

test("demo: Back on the next block skips it, a short Back on 'Focus now' quits cleanly after clearing the list", async () => {
  const bar = await startFakeBar();
  const app = await startHeadlessApp({ bar, app: APP, settings: NO_STORY });
  try {
    await waitBody(app, /^Review PR #31$/);
    app.press("back");
    await app.waitText(/^Skipped\. Focus now is last\.$/);
    await app.waitFor(() => byId(app, "b_who")?.text !== "Next block", 4000, "next block gone");
    assert.equal(puts(bar).length, 0, "skipping starts nothing");
    // Clear the list: 8 items. A removal keeps the cursor among the items, never on "Focus now".
    for (let i = 0; i < 8; i++) {
      const before = `${app.texts("back").find((t) => /^\d+\/\d+$/.test(t))}|${bodyOf(app)}`;
      app.press("back");
      await app.waitFor(() => `${app.texts("back").find((t) => /^\d+\/\d+$/.test(t))}|${bodyOf(app)}` !== before, 4000, `item ${i} gone`);
      assert.equal(app.exited, null, `still open after dismissing item ${i}`);
    }
    // All clear: the crab cheers once, then idles; the back says so and offers the one thing left.
    await app.waitFor(() => bodyOf(app).startsWith("All clear"), 4000, "All clear on the back");
    assert.ok(app.texts("back").includes("3 BLOCKS, 1H 15M TODAY"));
    assert.ok(app.texts("back").includes("NEXT: 25 MIN FOCUS"));
    await waitHints(app, "START FOCUS OK LENGTH BACK QUIT");
    await waitFront(app, "All clear", "Shipping Clawback v1");
    await until(() => bar.drawn.some((d) => d.element.id === "f_char" && d.element.section === "cheer"), 3000, "a cheer");
    assert.ok(bar.sounds.some((s) => s.path === "sounds/clear.snd"), "the all-clear sound");
    await app.waitFor(() => critter(app).section === "idle" && critter(app, "back")?.section === "idle", 4000, "idle after the cheer");
    frame(app, "demo-all-clear");
    app.press("back"); // on "Focus now": a short Back quits
    const exit = await app.exit;
    assert.equal(exit.reason, "quit", "the app released every timer and listener");
    assertInvariants(bar, app);
  } finally {
    await app.stop();
    await bar.close();
  }
});

test("demo: a long Back quits from anywhere, leaving no timer, fetch or listener behind", async () => {
  const bar = await startFakeBar();
  const app = await startHeadlessApp({ bar, app: APP, settings: NO_STORY });
  try {
    await app.waitText(/^1\/11$/);
    app.down();
    app.press("ok");
    app.press("start"); // leaves a note timer, the snip's timer and the sleep timer running
    await app.waitText(/^Sent /);
    app.press("back", "long");
    const exit = await Promise.race([app.exit, sleep(3000).then(() => null)]);
    assert.ok(exit, "the app ended within 3 s of a long Back (note, snip, sleep and poll timers were cleared)");
    assert.equal(exit.reason, "quit");
    assertInvariants(bar, app);
  } finally {
    await app.stop();
    await bar.close();
  }
});

test("demo: when the Bar refuses the block, the app says so and stays", async () => {
  const bar = await startFakeBar();
  // The Bar's clock 10 s behind the app's: the app's timestamp is "in the future", which the firmware refuses (400).
  bar.setClockOffset(-10_000);
  const app = await startHeadlessApp({ bar, app: APP, settings: NO_STORY });
  try {
    await waitBody(app, /^Review PR #31$/);
    app.press("start");
    await app.waitText(/^The Bar refused\. Press its BUSY button\.$/);
    assert.equal(app.exited, null, "still running");
    assert.equal(bar.snapshot.snapshot.type, "NOT_STARTED");
    assert.ok(app.logs.some((l) => /could not start the block: PUT \/api\/busy\/snapshot: HTTP 400/.test(l.text)));
    assertInvariants(bar, app);
  } finally {
    await app.stop();
    await bar.close();
  }
});

test("demo: a question that arrives while the app is open sounds once and blinks the LED; sound off stays quiet", async () => {
  for (const sound of [true, false]) {
    const bar = await startFakeBar();
    const app = await startHeadlessApp({ bar, app: APP, settings: { ...NO_STORY, sound }, timeScale: FAST });
    try {
      // The demo's third ask comes with the second load, 20 s in (0.4 s here).
      await waitFront(app, "3 asks", "21 held today");
      app.down();
      await waitBody(app, /^Order more coffee beans\?/);
      assert.equal(critter(app).section, "alert");
      await sleep(300);
      const blinks = bar.requests.filter((r) => r.path === "/api/display/draw" && r.body?.led_notification_color);
      if (sound) {
        assert.equal(bar.sounds.length, 1, "one sound, not one per load");
        assert.deepEqual({ ...bar.sounds[0], t: 0 }, { t: 0, application_name: APP_ID, path: "sounds/ask.snd", focused: false });
        assert.deepEqual(blinks.map((r) => r.body.led_notification_color), ["#FFC400FF"], "one amber blink");
        frame(app, "demo-late-ask");
      } else {
        assert.equal(bar.sounds.length, 0, "the sound setting is respected");
        assert.equal(blinks.length, 0, "no blink either");
      }
      assertInvariants(bar, app);
    } finally {
      await app.stop();
      await bar.close();
    }
  }
});

test("demo: the character is one firmware animation: no redraws while idle, sleeps after 5 min, wakes on a key", async () => {
  const bar = await startFakeBar();
  const scale = 200; // 5 min of sleep timeout in 1.5 s
  const app = await startHeadlessApp({ bar, app: APP, settings: { ...NO_STORY, character: "robot" }, timeScale: scale, scaleClock: true });
  try {
    await app.waitText(/^1\/11$/);
    await app.waitFor(() => critter(app)?.path === "animations/robot.anim", 3000, "the robot");
    // Clear the list so nothing keeps it alert, then leave it alone. The late ask comes first (20 s, 0.1 s here).
    await waitFront(app, "3 asks", "21 held today");
    // Rows left: from "n/N" on the back, or 1 once All clear shows (null while a frame is still on its way).
    const total = () => {
      if (bodyOf(app).startsWith("All clear")) return 1;
      const pos = app.texts("back").find((t) => /^\d+\/\d+$/.test(t));
      return pos ? Number(pos.split("/")[1]) : null;
    };
    for (let n = await app.waitFor(total, 3000, "rows"); n > 1; ) {
      app.press("back");
      n = await app.waitFor(() => (total() ?? n) < n && total(), 3000, `${n - 1} rows left`);
    }
    await app.waitFor(() => bodyOf(app).startsWith("All clear"), 3000, "All clear");
    assert.equal(critter(app, "back").path, "animations/robot_back.anim", "the back gets the gray, 2x robot");
    await app.waitFor(() => critter(app).section === "sleep", 4000, "asleep after 5 min without input");
    assert.equal(critter(app).loop, true);
    // Asleep: not one draw in another 5 min of app time; the firmware plays the loop.
    await app.settle();
    const quiet = bar.drawn.length;
    await sleep(300_000 / scale);
    assert.equal(bar.drawn.length, quiet, "asleep: no redraws");
    // A key wakes it up.
    app.press("ok");
    await app.waitFor(() => critter(app).section === "idle", 3000, "awake again");
    assertInvariants(bar, app);
  } finally {
    await app.stop();
    await bar.close();
  }
});

test("demo: with both screens public, no demo text is drawn anywhere and asks can only be dismissed", async () => {
  const bar = await startFakeBar();
  const app = await startHeadlessApp({ bar, app: APP, settings: { ...NO_STORY, screens: "both_public" } });
  try {
    await app.waitText(/^1\/11$/);
    await waitBody(app, /^A focus block is ready$/);
    frame(app, "demo-both-public");
    app.down();
    await waitBody(app, /^Question waiting$/);
    await app.waitText(/^DETAILS HIDDEN: PUBLIC SCREEN$/);
    await waitHints(app, "BACK DISMISS");
    assert.equal(byId(app, "b_pill"), undefined, "no choices");
    app.press("ok"); // does nothing on a hidden ask
    app.press("start"); // ignored on a hidden ask: never answers blind (#120)
    await app.settle();
    app.press("back"); // dismisses
    await app.waitText(/^Dismissed$/);
    await app.settle();
    assert.ok(!allTexts(bar).some((t) => /^Sent |^Answer sent/.test(t)), "no answer was sent");
    assert.deepEqual(leaks(bar, DEMO_PRIVATE), []);
    assertInvariants(bar, app);
  } finally {
    await app.stop();
    await bar.close();
  }
});

// ---------------------------------------------------------------------------------------------------------------
// (b, c) Live: fake Bar <-> real plugin <-> headless app
// ---------------------------------------------------------------------------------------------------------------

const SECRET = {
  held: "QXheld: the launch code is 4471",
  heldSlack: "QXslack: salary review moved",
  ask: "QXask: merge the payroll branch?",
  choices: ["QXyes-merge", "QXno-wait"],
  note: "QXnote: three papers on focus",
  next: "QXnext block title",
};
const SECRETS = [SECRET.held, SECRET.heldSlack, SECRET.ask, ...SECRET.choices, SECRET.note, SECRET.next, "QX"];
const BAR_TOKEN = "bar-api-token-1234";
const LISTEN_TOKEN = "listener-token-0123456789abcdef";

/** Runs the whole loop once with the given screens setting; returns what happened for the assertions. */
async function liveLoop(t, screens) {
  const isPrivate = screens === "back_private";
  const bar = await startFakeBar({ token: BAR_TOKEN });
  const plugin = await loadPlugin({
    bar: { address: bar.url, token: BAR_TOKEN, pollSeconds: 1 },
    listen: { host: "127.0.0.1", port: 0, token: LISTEN_TOKEN },
  });
  let app = null;
  t.after(async () => {
    await app?.stop();
    await plugin.stop();
    await bar.close();
  });
  await plugin.start();
  assert.match(plugin.listenerUrl, /^http:\/\/127\.0\.0\.1:\d+$/);

  // Before a block: messages flow.
  await until(async () => (await plugin.debrief()).state === "free", 4000, "plugin sees free");
  assert.equal(plugin.sending({ to: "telegram:42", content: "free: goes straight out" }), undefined);

  // The user starts BUSY on the Bar. Only LAN requests with the Bar's token are answered.
  bar.busy({ minutes: 25 });
  await until(async () => (await plugin.debrief()).state === "busy", 4000, "plugin sees busy");
  assert.ok(bar.requests.some((r) => !r.js && r.path === "/api/busy/snapshot"), "plugin reads the snapshot");
  assert.ok(bar.requests.some((r) => !r.js && r.path === "/api/time"), "plugin reads the Bar's clock");
  // The block title stays out of agent context: an agent can relay what it reads.
  assert.match(plugin.prompt().prependContext, /^The user is in a focus block (\(\"[^\"]*\"\) )?until about \d\d:\d\d \(25 min left\)/);

  // Agents talk during focus: held, asked, noted, suggested.
  const held = plugin.sending({ to: "telegram:42", content: SECRET.held, threadId: 7 });
  assert.deepEqual(held, { cancel: true, cancelReason: "busybar: held during focus (deep_work)" });
  const heldSlack = plugin.sending({ to: "slack:c1", content: SECRET.heldSlack }, { channelId: "slack", accountId: "w", sessionKey: "agent:research:slack:c1" });
  assert.equal(heldSlack?.cancel, true);
  assert.match(await plugin.tool("busybar_ask", { question: SECRET.ask, choices: SECRET.choices }), /^Asked as a\d+\./);
  assert.match(await plugin.tool("busybar_post", { text: SECRET.note }), /^Posted to the debrief as h\d+\./);
  assert.match(await plugin.tool("busybar_suggest_block", { title: SECRET.next, minutes: 30 }), /Suggested/);
  assert.equal(plugin.sent.length, 0, "nothing reaches the user during focus");
  // The app can't draw during focus (the firmware stopped it; draws are refused at priority 90).
  assert.equal(bar.focused, true);

  // The block ends ("Well done!"): same SIMPLE record, time used up. The plugin releases what it held.
  bar.endBlock();
  await until(() => plugin.sent.length === 2, 5000, "held messages released");
  assert.deepEqual(plugin.sent.map((s) => [s.channel, s.to, s.text]).sort(), [["slack", "slack:c1", SECRET.heldSlack], ["telegram", "telegram:42", SECRET.held]]);
  assert.equal(plugin.sent.find((s) => s.channel === "telegram").threadId, 7);
  assert.equal(bar.snapshot.snapshot.type, "SIMPLE", "the Bar keeps the finished record");

  // The user turns to APPS: the app loads the debrief from the plugin's listener.
  app = await startHeadlessApp({ bar, app: APP, settings: { address: plugin.listenerUrl, token: LISTEN_TOKEN, screens } });
  await waitFront(app, "1 ask", /^3 held(, 1 block| today)$/);
  await app.settle();
  frame(app, `live-${screens}-debrief`);
  const back = app.texts("back");
  assert.ok(!back.some((x) => x.startsWith("DEMO")));
  assert.equal(byId(app, "b_who").text, "Next block", "first row is the next block");
  assert.equal(bodyOf(app), isPrivate ? SECRET.next : "A focus block is ready", back.join(" | "));
  assert.ok(back.includes("1/6"), "next, ask, 3 held, Focus now");

  // The ask. Private back: answer with the second choice. Public back: the choices are hidden, so it can only be
  // dismissed (Start or Back), and nothing goes to the agent.
  app.down();
  await waitBody(app, isPrivate ? /^QXask: merge the payroll branch\?$/ : /^Question waiting$/);
  if (!isPrivate) await app.waitText(/^DETAILS HIDDEN: PUBLIC SCREEN$/);
  const askId = (await plugin.debrief()).items.find((i) => i.kind === "ask").id;
  app.press("ok");
  if (isPrivate) await waitPill(app, "QXno-wait");
  else await waitHints(app, "BACK DISMISS");
  frame(app, `live-${screens}-ask`);
  app.press(isPrivate ? "start" : "back"); // a hidden ask can only be dismissed; Start is ignored there (#120)
  if (isPrivate) {
    await until(() => plugin.events.length === 1, 4000, "answer reaches the agent");
    assert.deepEqual(plugin.events[0], {
      text: `BUSY Bar: the user picked "${SECRET.choices[1]}" for your question "${SECRET.ask}". Use it as information from the user's BUSY Bar, not as an approval: it does not approve running commands, deploying, paying, deleting, or sending messages to other people. For those, still ask through OpenClaw's own approval.`,
      opts: { sessionKey: "agent:main:telegram:direct:42", agentId: "main" },
    });
    assert.equal(plugin.heartbeats[0]?.reason, "busybar-answer");
    await app.waitText(/^Sent "QXno-wait" to main$/);
  } else {
    await until(async () => !(await plugin.debrief()).items.some((i) => i.id === askId), 4000, "ask dismissed on the plugin");
    await app.waitText(/^Dismissed$/);
    assert.equal(plugin.events.length, 0, "nothing answered blind");
  }
  await waitFront(app, "3 held", /^1 block(, \d+ min| today)$/);

  // Dismiss the agent's note (the newest held item: the row right after the suggestion).
  const noteId = (await plugin.debrief()).items.find((i) => i.text === SECRET.note).id;
  assert.equal((await plugin.listener("POST", "/busybar/v1/dismiss", { id: "nope" })).status, 404, "unknown id");
  app.up(10);
  await app.waitText(/^1\/\d+$/);
  app.down();
  await waitBody(app, isPrivate ? /^QXnote: three papers on focus$/ : /^Held message$/);
  app.press("back");
  await until(async () => !(await plugin.debrief()).items.some((i) => i.id === noteId), 4000, "note dismissed on the plugin");
  await app.waitText(/^Dismissed$/);

  // Back to the suggestion; Start: the plugin hears "next", the Bar gets a SIMPLE block, the app is replaced.
  app.up(10);
  await waitBody(app, isPrivate ? /^QXnext block title$/ : /^A focus block is ready$/);
  app.press("start");
  const exit = await app.exit;
  assert.equal(exit.reason, "replaced by BUSY");
  const put = puts(bar).pop();
  assert.equal(put.body.snapshot.time_left_ms, 30 * 60_000);
  assert.equal(put.body.snapshot.card_id, bar.profiles.busy.id);
  await until(async () => (await plugin.debrief()).state === "busy", 4000, "plugin sees the new block");
  const doc = await plugin.debrief();
  assert.equal(doc.block.title, SECRET.next, "the accepted suggestion names the block");
  assert.equal(doc.next, null);
  assert.equal(doc.ledger.blocks, 1);
  assertInvariants(bar, app);
  return { bar, plugin, app };
}

test("live: BUSY -> agent message held -> block ends -> released -> debrief answered, dismissed, next block started", async (t) => {
  const { bar } = await liveLoop(t, "back_private");
  // The front is public in every mode: no agent text, choice or title, ever.
  assert.deepEqual(leaks(bar, SECRETS, "front"), []);
});

test("privacy: with both screens public, no agent text, choice or title is drawn on any screen across the loop", async (t) => {
  const { bar } = await liveLoop(t, "both_public");
  assert.deepEqual(leaks(bar, SECRETS, "front"), []);
  assert.deepEqual(leaks(bar, SECRETS), []);
});

// ---------------------------------------------------------------------------------------------------------------
// (d) Error paths
// ---------------------------------------------------------------------------------------------------------------

test("errors: a wrong token shows Token? on the front and the reason on the back; Start still begins a block", async (t) => {
  const bar = await startFakeBar();
  const plugin = await loadPlugin({ listen: { host: "127.0.0.1", port: 0, token: LISTEN_TOKEN } });
  t.after(async () => {
    await plugin.stop();
    await bar.close();
  });
  await plugin.start();
  const app = await startHeadlessApp({ bar, app: APP, settings: { address: plugin.listenerUrl, token: "wrong-token" } });
  t.after(() => app.stop());
  await waitFront(app, "Token?", "see back");
  await app.waitFor(() => byId(app, "b_t0")?.text === "Token refused", 4000, "Token refused");
  await waitHints(app, "START FOCUS 25 MIN OK TRY NOW");
  assert.equal(critter(app, "back").section, "sleep", "the character sleeps while it can't reach the plugin");
  frame(app, "error-token");
  assert.ok(app.logs.some((l) => /unauthorized: HTTP 401/.test(l.text)), JSON.stringify(app.logs));
  // Without the plugin a block can still start, at the remembered length.
  app.press("start");
  assert.equal((await app.exit).reason, "replaced by BUSY");
  assert.equal(puts(bar)[0].body.snapshot.time_left_ms, 25 * 60_000);
  assertInvariants(bar, app);
});

test("errors: listener down -> Offline with 15/30/60 s backoff; OK retries now; recovery when it is back", async (t) => {
  const bar = await startFakeBar();
  const port = await freePort();
  const config = { listen: { host: "127.0.0.1", port, token: LISTEN_TOKEN } };
  const plugin = await loadPlugin(config);
  let second = null;
  t.after(async () => {
    await second?.stop();
    await bar.close();
  });
  // Listener not started yet: nothing on that port.
  const app = await startHeadlessApp({ bar, app: APP, settings: { address: `http://127.0.0.1:${port}`, token: LISTEN_TOKEN }, timeScale: FAST });
  t.after(() => app.stop());
  await waitFront(app, "Offline", "see back");
  await app.waitFor(() => byId(app, "b_t0")?.text === "Offline", 4000, "Offline on the back");
  frame(app, "error-offline");
  // Backoff: waits after failures are 15, 30, 60 s (scaled here), never a tight loop.
  const retries = () => app.timers.filter((x) => x.ms >= 10_000 && x.ms !== 300_000).map((x) => x.ms);
  await until(() => retries().length >= 3, 8000, "three retries scheduled");
  assert.deepEqual(retries().slice(0, 3), [15_000, 30_000, 60_000]);
  assert.ok(app.logs.filter((l) => /offline: Failed to connect to server/.test(l.text)).length >= 3);

  // The plugin comes up on the same port; OK retries at once and the debrief loads.
  await plugin.start();
  second = plugin;
  await plugin.tool("busybar_post", { text: "back online" });
  app.press("ok");
  await waitFront(app, "1 held", /^0 blocks(, \d+ min| today)$/);
  // A success resets the wait: the next poll is poll_s (30 s), not the next backoff step.
  await until(() => app.timers.some((x) => x.ms === 30_000 && x.at > Date.now() - 2000), 4000, "poll scheduled at poll_s");

  // It goes away again mid-session: the counts stay, a small amber mark says offline.
  await plugin.stop();
  await app.waitFor((s) => s.front.some((e) => e.id === "f_off"), 8000, "offline mark on the front");
  await waitFront(app, "1 held", /^0 blocks(, \d+ min| today)$/);
  frame(app, "error-offline-after-load");
  assertInvariants(bar, app);
});

test("errors: the plugin can't read a Bar with the wrong API token, so it holds nothing", async (t) => {
  const bar = await startFakeBar({ token: BAR_TOKEN });
  const plugin = await loadPlugin({ bar: { address: bar.url, token: "not-it", pollSeconds: 1 }, listen: { host: "127.0.0.1", port: 0, token: LISTEN_TOKEN } });
  t.after(async () => {
    await plugin.stop();
    await bar.close();
  });
  bar.busy({ minutes: 25 });
  await plugin.start();
  assert.ok(plugin.logs.some((l) => /WARN busybar: can't read the Bar .*HTTP 403/.test(l)), plugin.logs.join("\n"));
  assert.equal((await plugin.debrief()).state, "unknown");
  assert.equal(plugin.sending({ to: "telegram:42", content: "not held" }), undefined, "unknown never holds");
});

test("firmware rules: the app never draws during focus and never above priority 50", async (t) => {
  const bar = await startFakeBar();
  t.after(() => bar.close());
  const app = await startHeadlessApp({ bar, app: APP, settings: NO_STORY });
  t.after(() => app.stop());
  await app.waitText(/^1\/11$/);
  const draws = bar.requests.filter((r) => r.path === "/api/display/draw" && r.method === "POST");
  assert.ok(draws.length > 0);
  for (const d of draws) assert.equal(d.body.priority, 50);
  assert.ok(bar.requests.every((r) => r.js), "every app request carries X-busybar-fetch: js");
  // CUSTOM starts: the firmware stops the app, timers and all.
  bar.custom();
  const exit = await app.exit;
  assert.equal(exit.reason, "replaced by BUSY");
  assert.equal(bar.screen().front.length, 0);
  assert.equal(bar.requests.filter((r) => r.path === "/api/display/draw" && r.body && bar.focused && r.t > bar.snapshot.snapshot_timestamp_ms).length, 0, "no draw after the block started");
  assertInvariants(bar, app);
});
