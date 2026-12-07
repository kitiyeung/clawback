import { test } from "node:test";
import assert from "node:assert/strict";
import { interpret } from "../src/bar.js";
import { readConfig } from "../src/config.js";
import { decide } from "../src/policy.js";
import { Store, ascii } from "../src/store.js";

const busy = { id: "11111111-1111-1111-1111-111111111111", title: "Deep work" };
const custom = { id: "22222222-2222-2222-2222-222222222222", title: "Urgent only" };
const T = 1_794_811_602_598;
const snap = (s: Record<string, unknown>, ts = T) => ({ snapshot: s, snapshot_timestamp_ms: ts });

test("snapshot: not started is free", () => {
  assert.equal(interpret(snap({ type: "NOT_STARTED" }), busy, custom).state, "free");
});

test("snapshot: card id tells BUSY from CUSTOM, theme on_call wins", () => {
  const base = { type: "SIMPLE", time_left_ms: 600_000, is_paused: false };
  const b = interpret(snap({ ...base, card_id: busy.id, busy_bar_settings: { theme: "busy" } }), busy, custom, T);
  assert.deepEqual(b, { state: "busy", title: "Deep work", secondsLeft: 600 });
  const c = interpret(snap({ ...base, card_id: custom.id, busy_bar_settings: { theme: "keep_out" } }), busy, custom, T);
  assert.equal(c.state, "custom");
  const call = interpret(snap({ ...base, card_id: custom.id, busy_bar_settings: { theme: "on_call" } }), busy, custom, T);
  assert.equal(call.state, "on_call");
  const paused = interpret(snap({ type: "INFINITE", is_paused: true, card_id: busy.id, busy_bar_settings: { theme: "busy" } }), busy, custom);
  assert.equal(paused.state, "busy");
});

test("snapshot: time left counts from the timestamp; an ended SIMPLE block is free", () => {
  const s = snap({ type: "SIMPLE", card_id: busy.id, time_left_ms: 600_000, is_paused: false, busy_bar_settings: { theme: "busy" } });
  assert.equal(interpret(s, busy, custom, T + 60_000).secondsLeft, 540);
  assert.equal(interpret(s, busy, custom, T + 600_001).state, "free");
  const paused = snap({ type: "SIMPLE", card_id: busy.id, time_left_ms: 600_000, is_paused: true, busy_bar_settings: { theme: "busy" } });
  assert.equal(interpret(paused, busy, custom, T + 3_600_000).state, "busy");
  // Emulator default BUSY profile: INTERVAL 20/5 x3 with autostart counts the whole remaining run.
  const interval = snap({
    type: "INTERVAL", card_id: busy.id, is_paused: false, current_interval: 0,
    current_interval_time_total_ms: 1_200_000, current_interval_time_left_ms: 1_200_000,
    interval_settings: { type: "INTERVAL", interval_work_ms: 1_200_000, interval_rest_ms: 300_000, interval_work_cycles_count: 3, is_autostart_enabled: true },
    busy_bar_settings: { theme: "busy" },
  });
  assert.equal(interpret(interval, busy, custom, T).secondsLeft, (3 * 1200 + 2 * 300));
  assert.equal(interpret(snap({ type: "INFINITE", card_id: busy.id, is_paused: false, busy_bar_settings: { theme: "busy" } }), busy, custom, T + 9e9).state, "busy");
});

test("policy: deep work holds, allow lists let through, urgent only adds keywords", () => {
  const config = readConfig({ allow: { channels: ["sms"], to: ["+15550100"] }, urgent: { keywords: ["urgent"] } });
  const msg = { channel: "telegram", to: "telegram:42", content: "PR is green" };
  assert.equal(decide("free", config, msg).hold, false);
  assert.equal(decide("busy", config, msg).hold, true);
  assert.equal(decide("busy", config, { ...msg, channel: "sms" }).hold, false);
  assert.equal(decide("busy", config, { ...msg, to: "+15550100" }).hold, false);
  assert.equal(decide("busy", config, { ...msg, content: "URGENT: server down" }).hold, true);
  assert.equal(decide("custom", config, { ...msg, content: "URGENT: server down" }).hold, false);
  assert.equal(decide("on_call", config, msg).hold, true);
  assert.equal(decide("unknown", config, msg).hold, false);
});

test("store: debrief is bounded ASCII and follows the contract", () => {
  const store = new Store(null);
  store.blockStarted("busy", "Write");
  for (let i = 0; i < 30; i++) store.hold({ agent: "main", channel: "telegram", to: "t:1", text: `msg ${i} — ${"x".repeat(200)}` });
  store.ask({ agent: "main", text: "Ship?", choices: ["Yes", "No"] });
  const doc = store.debrief("busy", 30) as { v: number; items: { kind: string; text: string }[]; block: { held: number } };
  assert.equal(doc.v, 1);
  assert.equal(doc.items.length, 20);
  assert.equal(doc.items[0]!.kind, "ask");
  assert.ok(doc.items.every((i) => i.text.length <= 120 && /^[\x20-\x7e]*$/.test(i.text)));
  assert.equal(doc.block.held, 30);
  assert.equal(ascii("a是  b\n", 10), "a? b");
});

test("store: answer, dismiss and accepted suggestion", () => {
  const store = new Store(null);
  const ask = store.ask({ agent: "main", text: "Ship?", choices: ["Yes", "No"] })!;
  assert.equal(store.answer(ask.id, 5), null);
  assert.deepEqual(store.answer(ask.id, 1)?.choice, "No");
  assert.equal(store.dismiss(ask.id), false);
  const next = store.suggest("Review PR", 25, "main");
  assert.equal(store.acceptNext(next.id), true);
  assert.equal(store.blockStarted("busy", "Deep work").title, "Review PR");
  assert.equal(store.blockEnded().length, 0);
  assert.equal(store.ledger.blocks, 0, "ended at once with nothing held: not counted (see store.test.ts)");
});
