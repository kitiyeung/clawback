// Focus rules (src/policy.ts): which preset each Bar state maps to, and what gets through each preset.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { BarState } from "../src/bar.js";
import { readConfig } from "../src/config.js";
import { decide, presetFor } from "../src/policy.js";

const msg = { channel: "telegram", to: "telegram:42", content: "PR #31 is green" };

test("presets: defaults map BUSY and ON CALL to Deep work, CUSTOM to Urgent only, the rest off", () => {
  const config = readConfig({});
  const expected: Record<BarState, string> = { busy: "deep_work", custom: "urgent_only", on_call: "deep_work", free: "off", unknown: "off" };
  for (const [state, preset] of Object.entries(expected)) assert.equal(presetFor(state as BarState, config), preset, state);
});

test("presets: each slot follows its own setting", () => {
  const config = readConfig({ presets: { busy: "urgent_only", custom: "off", onCall: "urgent_only" } });
  assert.equal(presetFor("busy", config), "urgent_only");
  assert.equal(presetFor("custom", config), "off");
  assert.equal(presetFor("on_call", config), "urgent_only");
});

test("free and unknown never hold, whatever the presets", () => {
  const config = readConfig({ presets: { busy: "deep_work", custom: "deep_work", onCall: "deep_work" } });
  assert.deepEqual(decide("free", config, msg), { hold: false, reason: "free" });
  // The Bar can't be read: messages flow as usual.
  assert.deepEqual(decide("unknown", config, msg), { hold: false, reason: "preset off" });
});

test("a slot set to off lets everything through", () => {
  const config = readConfig({ presets: { custom: "off" } });
  assert.deepEqual(decide("custom", config, msg), { hold: false, reason: "preset off" });
  assert.equal(decide("busy", config, msg).hold, true);
});

test("Deep work holds everything outside the allow list, including urgent words", () => {
  const config = readConfig({});
  for (const state of ["busy", "on_call"] as const) {
    assert.deepEqual(decide(state, config, msg), { hold: true, preset: "deep_work" }, state);
    assert.equal(decide(state, config, { ...msg, content: "URGENT: prod is down" }).hold, true, `${state} urgent keyword`);
  }
  const withUrgentTo = readConfig({ urgent: { to: ["42"] } });
  assert.equal(decide("busy", withUrgentTo, msg).hold, true, "urgent recipients only count in Urgent only");
});

test("allow list: channels break through in every preset, case and spaces ignored", () => {
  const config = readConfig({ allow: { channels: [" SMS "] } });
  for (const state of ["busy", "custom", "on_call"] as const) {
    assert.deepEqual(decide(state, config, { ...msg, channel: "sms" }), { hold: false, reason: "allowed channel" }, state);
  }
  assert.equal(decide("busy", config, { ...msg, channel: "smsx" }).hold, true);
});

test("allow list: recipients match exactly or after a channel prefix", () => {
  const config = readConfig({ allow: { to: ["+15550100", "Alice"] } });
  const through = (to: string) => decide("busy", config, { ...msg, to }).hold === false;
  assert.ok(through("+15550100"));
  assert.ok(through("whatsapp:+15550100"));
  assert.ok(through("ALICE"));
  assert.ok(through("slack:alice"));
  assert.ok(!through("+155501001"), "no partial match");
  assert.ok(!through("whatsapp:x+15550100"), "suffix must follow a colon");
  assert.ok(!through("malice"));
  assert.deepEqual(decide("busy", config, { ...msg, to: "+15550100" }), { hold: false, reason: "allowed recipient" });
});

test("Urgent only: urgent recipients and keywords break through, the rest is held", () => {
  const config = readConfig({ urgent: { to: ["oncall"], keywords: ["Prod Down", "ASAP"] } });
  assert.deepEqual(decide("custom", config, msg), { hold: true, preset: "urgent_only" });
  assert.deepEqual(decide("custom", config, { ...msg, to: "pagerduty:oncall" }), { hold: false, reason: "urgent recipient" });
  assert.deepEqual(decide("custom", config, { ...msg, content: "heads up: prod down in eu" }), { hold: false, reason: "urgent keyword" });
  assert.deepEqual(decide("custom", config, { ...msg, content: "reply asap please" }), { hold: false, reason: "urgent keyword" });
  assert.equal(decide("custom", config, { ...msg, content: "production is fine" }).hold, true);
});

test("Urgent only: the default keywords apply when none are set", () => {
  const config = readConfig({});
  for (const word of ["urgent", "asap", "emergency", "blocked", "approval needed"]) {
    assert.equal(decide("custom", config, { ...msg, content: `This is ${word.toUpperCase()}` }).hold, false, word);
  }
});

test("Urgent only: default keywords match whole words, not parts of words (#122)", () => {
  const config = readConfig({});
  assert.equal(decide("custom", config, { ...msg, content: "I unblocked the build" }).hold, true);
  assert.equal(decide("custom", config, { ...msg, content: "approval neededness" }).hold, true);
  assert.equal(decide("custom", config, { ...msg, content: "we're blocked." }).hold, false);
});

test("Urgent only applies to whichever slot is set to it", () => {
  const config = readConfig({ presets: { onCall: "urgent_only" } });
  assert.equal(decide("on_call", config, { ...msg, content: "urgent" }).hold, false);
  assert.equal(decide("busy", config, { ...msg, content: "urgent" }).hold, true);
});

test("an empty keyword list means nothing breaks through on words", () => {
  const config = readConfig({ urgent: { keywords: [] } });
  assert.equal(decide("custom", config, { ...msg, content: "urgent asap emergency" }).hold, true);
});

test("allow list wins over the preset, before urgent rules", () => {
  const config = readConfig({ allow: { channels: ["telegram"] }, urgent: { to: ["42"] } });
  assert.deepEqual(decide("custom", config, msg), { hold: false, reason: "allowed channel" });
});
