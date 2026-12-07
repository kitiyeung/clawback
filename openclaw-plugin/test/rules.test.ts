// Break-through rules (src/rules.ts, decide() with extra rules, the store's rule list): matching, packs, levels.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PACKS, describeRule, hasKeyword, packRules, ruleMatches } from "../src/rules.js";
import { decide } from "../src/policy.js";
import { readConfig } from "../src/config.js";
import { Store } from "../src/store.js";

const msg = { channel: "telegram", to: "telegram:555", content: "Approval needed: deploy #31", agent: "main" };

test("rules: each match kind, case and spaces ignored, recipients by suffix only", () => {
  assert.ok(ruleMatches({ match: "to", value: " 555 " }, msg));
  assert.ok(!ruleMatches({ match: "to", value: "55" }, msg), "no partial recipients");
  assert.ok(ruleMatches({ match: "channel", value: "Telegram" }, msg));
  assert.ok(ruleMatches({ match: "agent", value: "MAIN" }, msg));
  assert.ok(!ruleMatches({ match: "agent", value: "main" }, { ...msg, agent: undefined }));
  assert.ok(ruleMatches({ match: "keyword", value: "deploy #31" }, msg));
  assert.ok(!ruleMatches({ match: "keyword", value: "  " }, msg), "an empty value matches nothing");
});

test("keywords match whole words only, case-insensitive, phrases included (#122)", () => {
  // Inside other words: no match.
  assert.ok(!hasKeyword("I unblocked the build", "blocked"));
  assert.ok(!hasKeyword("this download finished", "is down"));
  assert.ok(!hasKeyword("coincidentally, lunch", "incident"));
  assert.ok(!hasKeyword("see http0 and app01", "p0"));
  assert.ok(!hasKeyword("prodigy downtime", "prod down"));
  // Whole words and phrases: match, whatever the case, punctuation or spacing around them.
  assert.ok(hasKeyword("Build BLOCKED again", "blocked"));
  assert.ok(hasKeyword("the site is down!", "is down"));
  assert.ok(hasKeyword("P0: checkout fails", "p0"));
  assert.ok(hasKeyword("(incident) in eu", "Incident"));
  assert.ok(hasKeyword("prod\n down", "prod down"), "any whitespace inside a phrase");
  assert.ok(hasKeyword("you're late", "you're late"));
  // Regex metacharacters are literal; punctuation at a keyword's edge needs no boundary there.
  assert.ok(hasKeyword("deploy #31 done", "#31"));
  assert.ok(!hasKeyword("deploy 31 done", "#31"));
  assert.ok(hasKeyword("is it (a+b)?", "(a+b)?"));
  assert.ok(!hasKeyword("aab", "a+b"));
  // Letters of any script count as word characters.
  assert.ok(!hasKeyword("überurgent", "urgent"));
  assert.ok(hasKeyword("sehr dringend!", "dringend"));
  assert.ok(!hasKeyword("unblocked", "  "), "an empty keyword matches nothing");
  // Words can't tell negations: "non-urgent" and "nothing urgent" still hold the word (documented in the README).
  assert.ok(hasKeyword("non-urgent", "urgent"));
});

test("packs match whole words: the issue's false alarms stay held", () => {
  const config = readConfig({ urgent: { keywords: [] } });
  const extra = packRules({ incidents: "urgent", meetings: "urgent" });
  for (const content of ["this download finished", "coincidentally", "see app01", "I'm starting now on the refactor"]) {
    assert.equal(decide("custom", config, { ...msg, content }, extra).hold, true, content);
  }
  for (const content of ["api is down", "P0 in checkout", "new incident", "standup meeting starting now"]) {
    assert.equal(decide("custom", config, { ...msg, content }, extra).hold, false, content);
  }
});

test("packs: off adds nothing; on adds its keywords at the chosen level", () => {
  assert.deepEqual(packRules({ approvals: "off", unknown: "allow" }), []);
  const rules = packRules({ approvals: "urgent" });
  assert.equal(rules.length, PACKS.approvals!.keywords.length);
  assert.ok(rules.every((r) => r.level === "urgent" && r.match === "keyword" && r.id === "pack:approvals"));
  assert.equal(describeRule({ id: "r1", level: "allow", match: "to", value: "555", note: "partner" }), "r1 allow to 555 (partner)");
  assert.equal(describeRule({ id: "r2", level: "urgent", match: "keyword", value: "fire" }), "r2 urgent keyword fire");
});

test("decide with extra rules: allow in every focus mode, urgent only in Urgent only, never while free", () => {
  const config = readConfig({ urgent: { keywords: [] } });
  const allow = [{ id: "r1", level: "allow" as const, match: "to" as const, value: "555" }];
  const urgent = packRules({ approvals: "urgent" });
  for (const state of ["busy", "custom", "on_call"] as const) assert.deepEqual(decide(state, config, msg, allow), { hold: false, reason: "rule r1" });
  assert.equal(decide("busy", config, msg, urgent).hold, true);
  assert.deepEqual(decide("custom", config, msg, urgent), { hold: false, reason: "rule pack:approvals" });
  assert.deepEqual(decide("free", config, msg, allow), { hold: false, reason: "free" });
  assert.equal(decide("busy", config, { ...msg, to: "telegram:9" }, allow).hold, true);
});

test("store rules: added once, removed by id, capped, persisted, bad entries dropped on load", async () => {
  const file = join(await mkdtemp(join(tmpdir(), "busybar-rules-")), "state.json");
  const s = new Store(file);
  const a = s.addRule({ level: "allow", match: "to", value: " 555 ", note: "partner" })!;
  assert.equal(a.value, "555");
  assert.equal(s.addRule({ level: "allow", match: "to", value: "555" }), a, "no duplicate");
  const b = s.addRule({ level: "urgent", match: "keyword", value: "fire" })!;
  assert.equal("note" in b, false);
  assert.equal(s.removeRule(b.id), true);
  assert.equal(s.removeRule(b.id), false);
  for (let i = 0; i < 60; i++) s.addRule({ level: "allow", match: "agent", value: `a${i}` });
  assert.equal(s.rules.length, 50);
  assert.equal(s.addRule({ level: "allow", match: "agent", value: "one more" }), null);
  await s.flush();
  const t = new Store(file);
  await t.load();
  assert.equal(t.rules.length, 50);
  assert.equal(t.rules[0]!.note, "partner");
  assert.notEqual(t.hold({ agent: "m", channel: "c", to: "t", text: "x" }).id, a.id);
});
