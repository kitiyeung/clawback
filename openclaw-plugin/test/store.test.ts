// What the plugin remembers (src/store.ts): limits, the day rolling over, the ledger, and surviving a restart.
import { test, mock, afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LABEL_MAX, Store, addDays, ascii, choiceProblem, clockTime, stats, today } from "../src/store.js";

const at = (iso: string) => new Date(iso).getTime();
const msg = (text = "PR is green") => ({ agent: "main", channel: "telegram", to: "telegram:42", text });

afterEach(() => mock.timers.reset());

function clock(iso: string) {
  mock.timers.enable({ apis: ["Date"], now: at(iso) });
  return { set: (next: string) => mock.timers.setTime(at(next)), tick: (ms: number) => mock.timers.tick(ms) };
}

type Doc = {
  v: number;
  state: string;
  block: { title: string; minutes: number; held: number; asks: number; ended_at: number } | null;
  ledger: { blocks: number; held: number; focus_min: number };
  items: { id: string; kind: string; agent: string; text: string; channel?: string; choices?: string[]; at?: number; released?: boolean }[];
  next: { id: string; title: string; minutes: number; agent: string } | null;
  poll_s: number;
};
const debrief = (s: Store, state = "free") => s.debrief(state as "free", 30) as unknown as Doc;

test("ascii: folds whitespace, replaces what the Bar can't draw, cuts with ~", () => {
  assert.equal(ascii("  a\t\n b  ", 10), "a b");
  assert.equal(ascii("café ✓", 10), "cafe ?");
  assert.equal(ascii("abcdefghij", 10), "abcdefghij");
  assert.equal(ascii("abcdefghijk", 10), "abcdefghi~");
  assert.equal(ascii("", 5), "");
});

test("ascii: drops accents and spells common non-ASCII before falling back to ? (#149)", () => {
  assert.equal(ascii("Später", 16), "Spater");
  assert.equal(ascii("Ça va? Ñandú", 20), "Ca va? Nandu");
  assert.equal(ascii("Straße", 16), "Strasse");
  assert.equal(ascii("“Hi” – it’s… ok", 30), `"Hi" - it's... ok`);
  assert.equal(ascii("ﬁx Ｆｕｌｌ", 16), "fix Full");
  assert.equal(ascii("Øl, æble, łódź", 20), "Ol, aeble, lodz");
  assert.equal(ascii("是 or 否", 16), "? or ?");
  assert.equal(ascii("ok 😀", 16), "ok ?", "one ? per character, not per UTF-16 unit");
});

test("choiceProblem: refuses choices the Bar would show as nothing, only ?, or the same (#149)", () => {
  assert.equal(choiceProblem(["Yes", "No"]), null);
  assert.equal(choiceProblem(["Später", "Jetzt"]), null);
  assert.equal(choiceProblem(["?", "!"]), null, "a literal ? is what the caller asked for");
  assert.match(choiceProblem(["是", "否"]) ?? "", /"是" can't be shown/);
  assert.match(choiceProblem(["Ok", "✓✓"]) ?? "", /"✓✓" can't be shown/);
  assert.match(choiceProblem(["Café", "Cafe"]) ?? "", /"Café" and "Cafe" both show as "Cafe"/);
  assert.match(choiceProblem(["Go", "Wait", "Go"]) ?? "", /"Go" and "Go"/);
  assert.match(choiceProblem(["x́", "́"]) ?? "", /"́" can't be shown/, "a mark alone shows as nothing");
});

test("today: local calendar day, zero padded", () => {
  assert.equal(today(new Date(2026, 0, 5, 23, 59)), "2026-01-05");
});

test("debrief: empty store follows the contract shape", () => {
  const doc = debrief(new Store(null));
  assert.deepEqual(doc, { v: 1, state: "free", block: null, ledger: { blocks: 0, held: 0, focus_min: 0, streak_days: 0, week_min: 0, week_blocks: 0 }, items: [], next: null, label: null, poll_s: 30 });
});

test("debrief: asks first, then held, newest first, 20 at most", () => {
  const s = new Store(null);
  s.hold(msg("old"));
  s.hold(msg("new"));
  const a1 = s.ask({ agent: "main", text: "First?", choices: ["Yes", "No"] })!;
  const a2 = s.ask({ agent: "main", text: "Second?", choices: ["Yes", "No"] })!;
  const doc = debrief(s);
  assert.deepEqual(doc.items.map((i) => i.text), ["Second?", "First?", "new", "old"]);
  assert.deepEqual(doc.items.map((i) => i.kind), ["ask", "ask", "held", "held"]);
  assert.deepEqual([a2.id, a1.id], [doc.items[0]!.id, doc.items[1]!.id]);
  assert.equal(doc.items[2]!.channel, "telegram");
  assert.equal(typeof doc.items[2]!.at, "number");
  assert.equal(doc.items[0]!.channel, undefined, "asks carry no channel");
  for (let i = 0; i < 25; i++) s.ask({ agent: "main", text: `q${i}`, choices: ["a", "b"] });
  const full = debrief(s);
  assert.equal(full.items.length, 20);
  assert.deepEqual(full.items.slice(-2).map((i) => i.text), ["new", "old"], "asks never crowd out held items");
});

test("debrief: asks leave up to 10 slots for held items and use the rest", () => {
  const s = new Store(null);
  for (let i = 0; i < 20; i++) s.ask({ agent: "main", text: `q${i}`, choices: ["a", "b"] });
  assert.equal(debrief(s).items.length, 20, "no held items: every ask shows");
  for (let i = 0; i < 15; i++) s.hold(msg(`m${i}`));
  const doc = debrief(s);
  assert.equal(doc.items.length, 20);
  assert.deepEqual(doc.items.map((i) => i.kind), [...Array(10).fill("ask"), ...Array(10).fill("held")]);
  assert.equal(doc.items[0]!.text, "q19", "newest asks first");
  assert.equal(doc.items[10]!.text, "m14", "newest held first");
  const few = new Store(null);
  for (let i = 0; i < 20; i++) few.ask({ agent: "main", text: `q${i}`, choices: ["a", "b"] });
  few.hold(msg("only"));
  assert.deepEqual(debrief(few).items.map((i) => i.kind), [...Array(19).fill("ask"), "held"], "one held item takes one slot");
});

test("debrief: every drawable string is ASCII and cut to the contract's limits", () => {
  const s = new Store(null);
  const long = "Ünïcödé ".repeat(40);
  s.blockStarted("busy", long);
  s.hold({ agent: long, channel: long, to: "x", text: long });
  s.ask({ agent: long, text: long, choices: [long, "b", "c", "d", "e"] });
  s.suggest(long, 25, long);
  const doc = debrief(s, "busy");
  const printable = (v: string) => /^[\x20-\x7e]*$/.test(v);
  assert.ok(doc.block!.title.length <= 40 && printable(doc.block!.title));
  const [ask, held] = doc.items;
  assert.ok(ask!.agent.length <= 16 && ask!.text.length <= 120);
  assert.equal(ask!.choices!.length, 4, "at most 4 choices");
  assert.ok(ask!.choices!.every((c) => c.length <= 16 && printable(c)));
  assert.ok(held!.channel!.length <= 16 && held!.text.length <= 120 && printable(held!.text));
  assert.ok(doc.next!.title.length <= 40 && doc.next!.agent.length <= 16);
});

test("hold: full at 100 undelivered messages; even past that, none is silently dropped (#123)", () => {
  const s = new Store(null);
  for (let i = 0; i < 99; i++) s.hold(msg(`m${i}`));
  assert.equal(s.full, false);
  s.hold(msg("m99"));
  assert.equal(s.full, true, "the caller lets the next one through instead of holding it");
  s.hold(msg("m100")); // a caller that ignores `full` still loses nothing
  const pending = s.blockEnded();
  assert.equal(pending.length, 101);
  assert.equal(pending[0]!.text, "m0", "the oldest is still there");
  assert.equal(pending.at(-1)!.text, "m100");
  assert.equal(s.ledger.held, 101);
  // Delivered messages and notes don't count towards full.
  for (const h of pending.slice(0, 10)) s.markReleased(h.id);
  for (let i = 0; i < 30; i++) s.post("main", `note ${i}`);
  assert.equal(s.full, false);
});

test("ask: refuses the 21st waiting ask instead of dropping the oldest", () => {
  const s = new Store(null);
  s.blockStarted("busy", "Deep work");
  const first = s.ask({ agent: "main", text: "q0", choices: ["a", "b"] })!;
  for (let i = 1; i < 20; i++) assert.ok(s.ask({ agent: "main", text: `q${i}`, choices: ["a", "b"] }));
  assert.equal(s.ask({ agent: "main", text: "q20", choices: ["a", "b"] }), null, "full: refused");
  assert.deepEqual(s.outcome(first.id), { status: "waiting" }, "the oldest still waits");
  assert.equal(s.block!.asks, 20, "a refused ask is not counted");
  assert.equal(debrief(s).items.length, 20);
  assert.ok(s.answer(first.id, 0), "the oldest can still be answered");
  assert.ok(s.ask({ agent: "main", text: "q21", choices: ["a", "b"] }), "room again after an answer");
});

test("ids are unique across kinds", () => {
  const s = new Store(null);
  const ids = [s.hold(msg()).id, s.ask({ agent: "m", text: "q", choices: ["a", "b"] })!.id, s.suggest("t", 25, "m").id, s.post("m", "note").id];
  assert.equal(new Set(ids).size, 4);
  assert.deepEqual(ids.map((i) => i[0]), ["h", "a", "n", "h"]);
});

test("post: a debrief note is shown but never sent", () => {
  const s = new Store(null);
  s.blockStarted("busy", "Write");
  const note = s.post("research", "Found 3 papers", "agent:research:x");
  assert.equal(note.channel, "debrief");
  assert.equal(note.released, true);
  assert.equal(s.blockEnded().length, 0);
  assert.equal(debrief(s).items[0]!.text, "Found 3 papers");
  assert.equal(s.ledger.held, 1);
});

test("blocks: counts held and asks only while running; ended block returns what to send", () => {
  const c = clock("2026-11-24T09:00:00");
  const s = new Store(null);
  s.hold(msg("before"));
  s.blockStarted("busy", "Write");
  const h = s.hold(msg("during"));
  s.ask({ agent: "main", text: "q", choices: ["a", "b"] });
  c.tick(25 * 60_000);
  const pending = s.blockEnded();
  assert.deepEqual(pending.map((p) => p.text), ["before", "during"], "everything not yet released, oldest first");
  s.hold(msg("after"));
  assert.deepEqual(s.block && { held: s.block.held, asks: s.block.asks, minutes: Math.round((s.block.endedAt! - s.block.startedAt) / 60) }, { held: 1, asks: 1, minutes: 25 });
  s.markReleased(h.id);
  s.markReleased("h999");
  assert.deepEqual(s.blockEnded().map((p) => p.text), ["before", "after"]);
  assert.deepEqual(s.ledger, { day: "2026-11-24", blocks: 1, held: 3, focusMin: 25 }, "ending twice counts once");
  const doc = debrief(s);
  assert.equal(doc.block!.minutes, 25);
  assert.equal(doc.block!.ended_at, Math.round(at("2026-11-24T09:25:00") / 1000));
});

test("blocks: a running block shows minutes so far and ended_at 0", () => {
  const c = clock("2026-11-24T09:00:00");
  const s = new Store(null);
  s.blockStarted("custom", "Urgent only");
  c.tick(10 * 60_000);
  const doc = debrief(s, "custom");
  assert.deepEqual(doc.block, { title: "Urgent only", minutes: 10, held: 0, asks: 0, ended_at: 0 });
  assert.equal(doc.state, "custom");
});

test("ledger: focus minutes add up over the day", () => {
  const c = clock("2026-11-24T09:00:00");
  const s = new Store(null);
  for (const minutes of [25, 50, 5]) {
    s.blockStarted("busy", "x");
    c.tick(minutes * 60_000);
    s.blockEnded();
    c.tick(5 * 60_000);
  }
  assert.deepEqual(s.ledger, { day: "2026-11-24", blocks: 3, held: 0, focusMin: 80 });
});

test("expiry: a new day resets the ledger and forgets what was already sent", () => {
  const c = clock("2026-11-24T22:00:00");
  const s = new Store(null);
  s.blockStarted("busy", "Late");
  const sent = s.hold(msg("sent"));
  s.hold(msg("pending"));
  s.post("main", "note");
  c.tick(30 * 60_000);
  s.blockEnded();
  s.markReleased(sent.id);
  assert.equal(s.ledger.blocks, 1);

  c.set("2026-11-25T07:00:00");
  assert.deepEqual(s.ledger, { day: "2026-11-25", blocks: 0, held: 0, focusMin: 0 });
  assert.deepEqual(debrief(s).items.map((i) => i.text), ["pending"], "only what never went out survives");
});

test("expiry: a block across midnight counts on the day it ends", () => {
  const c = clock("2026-11-24T23:40:00");
  const s = new Store(null);
  s.blockStarted("busy", "Night");
  c.set("2026-11-25T00:10:00");
  s.blockEnded();
  assert.deepEqual(s.ledger, { day: "2026-11-25", blocks: 1, held: 0, focusMin: 30 });
});

test("expiry: asks and the suggestion survive the day rolling over", () => {
  const c = clock("2026-11-24T20:00:00");
  const s = new Store(null);
  const ask = s.ask({ agent: "main", text: "q", choices: ["a", "b"] })!;
  const next = s.suggest("Plan", 25, "main");
  c.set("2026-11-25T08:00:00");
  const doc = debrief(s);
  assert.equal(doc.items[0]!.id, ask.id);
  assert.equal(doc.next!.id, next.id);
});

test("answer: only a known ask and a valid choice index", () => {
  const s = new Store(null);
  const ask = s.ask({ agent: "main", text: "Ship?", choices: ["Yes", "No"] })!;
  for (const bad of [-1, 2, 0.5, Number.NaN]) assert.equal(s.answer(ask.id, bad), null, String(bad));
  assert.equal(s.answer("a999", 0), null);
  const held = s.hold(msg());
  assert.equal(s.answer(held.id, 0), null, "a held item is not an ask");
  assert.deepEqual(s.answer(ask.id, 0), { ask, choice: "Yes" });
  assert.equal(s.answer(ask.id, 0), null, "answered once");
});

test("dismiss: held items, asks and the suggestion; unknown ids are false", () => {
  const s = new Store(null);
  const h = s.hold(msg());
  const a = s.ask({ agent: "main", text: "q", choices: ["a", "b"] })!;
  const n = s.suggest("Plan", 25, "main");
  assert.equal(s.dismiss("x1"), false);
  assert.equal(s.dismiss(n.id), true);
  assert.equal(debrief(s).next, null);
  s.markReleased(h.id);
  assert.equal(s.dismiss(h.id), true);
  assert.equal(s.dismiss(h.id), false, "a sent message is removed for good");
  assert.equal(s.dismiss(a.id), true);
  assert.equal(s.dismiss(a.id), false);
  assert.deepEqual(debrief(s).items, []);
});

test("dismiss: a held message not sent yet is only hidden; it still goes out, then is removed (#115)", () => {
  const s = new Store(null);
  s.blockStarted("busy", "Write");
  const h = s.hold(msg());
  const other = s.hold(msg("Deploy done"));
  assert.equal(s.dismiss(h.id), true);
  assert.equal(s.dismiss(h.id), true, "dismissing again is harmless");
  assert.deepEqual(
    debrief(s).items.map((i) => i.id),
    [other.id],
    "hidden from the debrief",
  );
  const pending = s.blockEnded();
  assert.deepEqual(
    pending.map((p) => p.id),
    [h.id, other.id],
    "still delivered",
  );
  s.markFailed(h.id);
  assert.deepEqual(
    s.dueForRetry(0, 5).map((p) => p.id),
    [h.id],
    "a failed send is still retried",
  );
  s.markReleased(h.id);
  s.markReleased(other.id);
  assert.deepEqual(
    debrief(s).items.map((i) => [i.id, i.released]),
    [[other.id, true]],
    "once sent, the dismissed message is gone",
  );
  assert.equal(s.dismiss(h.id), false);
  assert.equal(s.ledger.held, 2, "it still counts as held");
});

test("next block: accept only the current suggestion; its title names the next block once", () => {
  const s = new Store(null);
  const old = s.suggest("Old", 25, "main");
  const cur = s.suggest("Review PR", 50, "main");
  assert.equal(s.acceptNext(old.id), false, "replaced suggestions can't be accepted");
  assert.equal(s.acceptNext(cur.id), true);
  assert.equal(s.acceptNext(cur.id), false);
  assert.equal(debrief(s).next, null);
  assert.equal(s.blockStarted("busy", "Deep work").title, "Review PR");
  s.blockEnded();
  assert.equal(s.blockStarted("busy", "Deep work").title, "Deep work", "used once");
});

test("persistence: everything survives a restart", async () => {
  const file = join(await mkdtemp(join(tmpdir(), "busybar-store-")), "nested", "state.json");
  const a = new Store(file);
  a.blockStarted("busy", "Write");
  const held = a.hold(msg("keep me"));
  const ask = a.ask({ agent: "main", text: "Ship?", choices: ["Yes", "No"], sessionKey: "agent:main:x" })!;
  a.suggest("Next", 25, "main");
  await a.flush();
  assert.ok(JSON.parse(await readFile(file, "utf8")).held.length === 1, "written as JSON");

  const b = new Store(null);
  b.open(file);
  await b.load();
  assert.deepEqual(debrief(b, "busy"), debrief(a, "busy"));
  assert.deepEqual(b.blockEnded().map((h) => h.id), [held.id]);
  assert.equal(b.answer(ask.id, 0)?.ask.sessionKey, "agent:main:x");
  assert.notEqual(b.hold(msg()).id, held.id, "ids keep counting after a restart");
});

test("persistence: a missing or corrupt file starts empty", async () => {
  const dir = await mkdtemp(join(tmpdir(), "busybar-store-"));
  const missing = new Store(join(dir, "none.json"));
  await missing.load();
  assert.equal(debrief(missing).items.length, 0);
  const bad = join(dir, "bad.json");
  await writeFile(bad, "{not json", "utf8");
  const corrupt = new Store(bad);
  await corrupt.load();
  assert.deepEqual(debrief(corrupt).ledger, { blocks: 0, held: 0, focus_min: 0, streak_days: 0, week_min: 0, week_blocks: 0 });
  // Writes after that replace the corrupt file.
  corrupt.hold(msg());
  await corrupt.flush();
  assert.equal(JSON.parse(await readFile(bad, "utf8")).held.length, 1);
});

test("persistence: a file from yesterday loads with the day rolled over", async () => {
  const c = clock("2026-11-24T18:00:00");
  const file = join(await mkdtemp(join(tmpdir(), "busybar-store-")), "state.json");
  const a = new Store(file);
  const sent = a.hold(msg("sent"));
  a.hold(msg("pending"));
  a.markReleased(sent.id);
  await a.flush();
  c.set("2026-11-25T09:00:00");
  const b = new Store(file);
  await b.load();
  assert.deepEqual(b.ledger, { day: "2026-11-25", blocks: 0, held: 0, focusMin: 0 });
  assert.deepEqual(debrief(b).items.map((i) => i.text), ["pending"]);
});

test("attachments (#112): kept with the held item and shown as a count; old files still load", async () => {
  const file = join(await mkdtemp(join(tmpdir(), "busybar-store-")), "state.json");
  const a = new Store(file);
  a.hold({ ...msg(""), media: ["file:///a.png"] });
  a.hold({ ...msg("x".repeat(200)), media: ["file:///a.png", "file:///b.pdf"] });
  const items = debrief(a).items as (Doc["items"][number] & { media?: number; phone?: boolean })[];
  assert.equal(items[0]!.text.length, 120);
  assert.match(items[0]!.text, /^x+~ \[2 attachments\]$/);
  assert.equal(items[0]!.media, 2);
  assert.equal(items[1]!.text, "[1 attachment]");
  assert.equal(items[1]!.phone, undefined);
  assert.equal(items[1]!.released, undefined, "never counted as sent");
  await a.flush();
  const raw = JSON.parse(await readFile(file, "utf8"));
  // A file from before #112 (no media) and a hand-edited one with junk media both load.
  raw.held.push({ id: "h7", kind: "held", agent: "main", channel: "telegram", to: "t", text: "old", at: 1, released: false });
  raw.held[0].media = ["file:///a.png", 3, ""];
  raw.held[1].media = "nope";
  await writeFile(file, JSON.stringify(raw), "utf8");
  const b = new Store(file);
  await b.load();
  const back = b.blockEnded();
  assert.deepEqual(back.map((h) => [h.text.slice(0, 3), h.media]), [["old", undefined], ["", undefined], ["xxx", ["file:///a.png"]]]);
});

test("persistence: no file set means memory only, flush still resolves", async () => {
  const s = new Store(null);
  await s.load();
  s.hold(msg());
  await s.flush();
  assert.equal(debrief(s).items.length, 1);
});

test("today and clockTime: a configured time zone decides the day and the clock", () => {
  const d = new Date("2026-11-24T23:30:00Z");
  assert.equal(today(d, "UTC"), "2026-11-24");
  assert.equal(today(d, "Asia/Tokyo"), "2026-11-25", "already tomorrow in Tokyo");
  assert.equal(today(d, "America/Los_Angeles"), "2026-11-24");
  assert.equal(clockTime(d, "UTC"), "23:30");
  assert.equal(clockTime(d, "Asia/Tokyo"), "08:30");
  assert.equal(clockTime(new Date("2026-11-24T00:05:00Z"), "UTC"), "00:05", "24-hour clock, midnight is 00");
  assert.match(clockTime(d), /^\d\d:\d\d$/);
});

test("stats: addDays crosses months, years and leap days", () => {
  assert.equal(addDays("2026-03-01", -1), "2026-02-28");
  assert.equal(addDays("2028-03-01", -1), "2028-02-29");
  assert.equal(addDays("2026-12-31", 1), "2027-01-01");
});

test("stats: the streak counts consecutive days with a block, from today or else yesterday; the week is 7 days", () => {
  const days = [
    { day: "2026-11-10", blocks: 9, focusMin: 900 },
    { day: "2026-11-20", blocks: 1, focusMin: 10 },
    { day: "2026-11-22", blocks: 2, focusMin: 50 },
    { day: "2026-11-23", blocks: 1, focusMin: 25 },
  ];
  const none = { day: "2026-11-24", blocks: 0, held: 0, focusMin: 0 };
  assert.deepEqual(stats(days, none), { streakDays: 2, weekMin: 85, weekBlocks: 4 }, "no block yet today: the streak still stands");
  assert.deepEqual(stats(days, { ...none, blocks: 1, focusMin: 30 }), { streakDays: 3, weekMin: 115, weekBlocks: 5 });
  assert.equal(stats(days, { ...none, day: "2026-11-25" }).streakDays, 0, "a missed day breaks it");
  assert.equal(stats(days, { ...none, day: "2026-11-27" }).weekMin, 75, "the week slides");
  assert.deepEqual(stats([], none), { streakDays: 0, weekMin: 0, weekBlocks: 0 });
});

test("stats: days roll into history, a block under 30 s counts 1 min, released items are flagged", () => {
  const c = clock("2026-11-23T10:00:00");
  const s = new Store(null);
  s.blockStarted("busy", "Short");
  const h = s.hold(msg("sent later"));
  s.post("main", "a note");
  c.tick(20_000);
  s.blockEnded();
  s.markReleased(h.id);
  let doc = debrief(s) as Doc & { ledger: Record<string, number>; items: { released?: boolean; text: string }[] };
  assert.equal(doc.ledger.focus_min, 1, "a block that happened is at least a minute");
  assert.equal(doc.block!.minutes, 1);
  assert.equal(doc.ledger.held, 2, "released items still count as held");
  assert.deepEqual(doc.items.map((i) => [i.text, i.released]), [["a note", undefined], ["sent later", true]]);
  c.set("2026-11-24T09:00:00");
  s.blockStarted("busy", "Next");
  c.tick(25 * 60_000);
  s.blockEnded();
  doc = debrief(s) as typeof doc;
  assert.deepEqual([doc.ledger.streak_days, doc.ledger.week_min, doc.ledger.week_blocks], [2, 26, 2]);
  c.set("2026-11-26T09:00:00");
  assert.equal(s.stats.streakDays, 0);
  assert.equal(s.stats.weekMin, 26);
});

test("time zone: the ledger rolls over at midnight of the configured zone, not the gateway's", () => {
  const c = clock("2026-11-24T14:00:00Z");
  const s = new Store(null, "Asia/Tokyo");
  assert.equal(s.ledger.day, "2026-11-24");
  s.blockStarted("busy", "Write");
  c.set("2026-11-24T14:30:00Z");
  s.blockEnded();
  assert.equal(s.ledger.blocks, 1);
  c.set("2026-11-24T15:01:00Z"); // 00:01 in Tokyo
  assert.deepEqual(s.ledger, { day: "2026-11-25", blocks: 0, held: 0, focusMin: 0 });
});

test("limits: when full, sent items and notes go before anything still to deliver", () => {
  const s = new Store(null);
  const pending = s.hold(msg("must still go out"));
  for (let i = 0; i < 150; i++) s.post("main", `note ${i}`);
  assert.deepEqual(s.blockEnded().map((h) => h.id), [pending.id], "the oldest undelivered message survives 150 newer notes");
  for (let i = 0; i < 120 && !s.full; i++) s.hold(msg(`m${i}`));
  const left = s.blockEnded();
  assert.equal(left.length, 100, "full at 100 undelivered messages");
  assert.equal(left[0]!.id, pending.id, "the first one is still there");
  assert.equal(left.at(-1)!.text, "m98");
});

test("limits: delivered messages go first, then notes, and undelivered ones survive many notes", () => {
  const s = new Store(null);
  const delivered = s.hold(msg("delivered"));
  s.markReleased(delivered.id);
  const pending: string[] = [];
  for (let i = 0; i < 60; i++) pending.push(s.hold(msg(`p${i}`)).id);
  for (let i = 0; i < 39; i++) s.post("main", `note ${i}`);
  s.post("main", "one more note"); // 101 items: the delivered message goes, notes stay
  let doc = debrief(s);
  assert.ok(!s.blockEnded().some((h) => h.id === delivered.id));
  for (let i = 0; i < 30; i++) s.post("main", `late ${i}`); // the oldest notes go, never p0..p59
  assert.equal(s.blockEnded().length, 60, "all 60 undelivered messages kept");
  doc = debrief(s);
  assert.equal(doc.items.length, 20);
});

test("day key moving backwards (time zone further west, clock set back) keeps today's ledger", () => {
  const c = clock("2026-11-25T10:00:00");
  const s = new Store(null);
  s.blockStarted("busy", "x");
  c.tick(60_000 * 10);
  s.blockEnded();
  c.set("2026-11-24T23:00:00");
  assert.deepEqual(s.ledger, { day: "2026-11-25", blocks: 1, held: 0, focusMin: 10 });
  c.set("2026-11-26T08:00:00");
  assert.equal(s.ledger.blocks, 0, "rolls when the calendar really moves on");
});

test("seen and blockEnded(at): a stale block closes at the last time it was seen", () => {
  const c = clock("2026-11-25T10:00:00Z");
  const s = new Store(null);
  s.seen(); // no block: nothing to do
  const b = s.blockStarted("busy", "x");
  c.tick(20 * 60_000);
  s.seen();
  assert.equal(b.lastSeen, b.startedAt + 1200);
  c.tick(5 * 3600_000);
  s.blockEnded(b.lastSeen);
  assert.equal(s.ledger.focusMin, 20, "the outage is not focus");
  s.seen();
  assert.equal(s.blockEnded(1).length, 0);
  assert.equal(s.ledger.blocks, 1, "ending twice counts once");
});

test("retry: failed releases back off and stop after the last attempt", () => {
  const c = clock("2026-11-24T10:00:00Z");
  const s = new Store(null);
  const h = s.hold(msg("flaky"));
  s.hold(msg("never tried"));
  assert.deepEqual(s.dueForRetry(10, 3), [], "nothing failed yet");
  s.markFailed(h.id);
  assert.deepEqual(s.dueForRetry(10, 3), [], "waits 2 polls after the first failure");
  c.tick(20_000);
  assert.deepEqual(s.dueForRetry(10, 3).map((x) => x.id), [h.id]);
  s.markFailed(h.id);
  c.tick(20_000);
  assert.deepEqual(s.dueForRetry(10, 3), [], "then 4 polls");
  c.tick(20_000);
  assert.deepEqual(s.dueForRetry(10, 3).map((x) => x.id), [h.id]);
  s.markFailed(h.id);
  c.tick(3_600_000);
  assert.deepEqual(s.dueForRetry(10, 3), [], "gave up timed retries after 3 attempts");
  assert.ok(s.blockEnded().some((x) => x.id === h.id), "the next block's end still tries it");
  s.markFailed("h999");
  s.markReleased(h.id);
  assert.deepEqual(s.dueForRetry(10, 9), [], "sent items are never retried");
});

test("persistence: a state file with the wrong shapes loads what it can and never crashes", async () => {
  const dir = await mkdtemp(join(tmpdir(), "busybar-store-"));
  const cases: unknown[] = [
    null,
    [],
    42,
    { held: "nope", asks: {}, next: 3, block: "x", ledger: [], seq: -5, acceptedTitle: 7 },
    {
      held: [null, { id: "h1" }, { id: "h2", text: "ok", channel: "telegram", to: "t", agent: "a", at: 1, released: false }],
      asks: [{ id: "a1" }, { id: "a2", text: "q", choices: ["y", "n"], agent: "a", at: 1 }],
      ledger: { day: 5 },
    },
  ];
  for (const [i, value] of cases.entries()) {
    const file = join(dir, `s${i}.json`);
    await writeFile(file, JSON.stringify(value), "utf8");
    const s = new Store(file);
    await s.load();
    const doc = debrief(s);
    assert.equal(doc.block, null);
    assert.equal(doc.next, null);
    assert.equal(typeof s.ledger.day, "string");
    if (i === 4) assert.deepEqual(doc.items.map((x) => x.id), ["a2", "h2"]);
    else assert.deepEqual(doc.items, []);
    assert.match(s.hold(msg()).id, /^h\d+$/);
    if (i === 4) assert.equal(s.hold(msg()).id, "h4", "a lost counter restarts above the highest id in the file");
  }
});

test("today: in a given IANA zone, the user's day, not the gateway's", () => {
  // 2026-11-30 22:30 UTC is already 2026-12-01 in Adelaide (UTC+10:30 in summer).
  assert.equal(today(new Date("2026-11-30T22:30:00Z"), "Australia/Adelaide"), "2026-12-01");
  assert.equal(today(new Date("2026-11-30T22:30:00Z"), "UTC"), "2026-11-30");
});

test("ledger: a block started by mistake and stopped within a minute doesn't count", () => {
  const c = clock("2026-11-24T10:00:00");
  const s = new Store(null);
  s.blockStarted("busy", "Oops");
  c.tick(20_000);
  s.blockEnded();
  assert.deepEqual(s.ledger, { day: "2026-11-24", blocks: 0, held: 0, focusMin: 0 });
  assert.equal(debrief(s).block, null, "no summary of a block that never was");

  s.blockStarted("busy", "Short but held");
  s.hold(msg("kept"));
  c.tick(20_000);
  s.blockEnded();
  assert.equal(s.ledger.blocks, 1, "a short block that held something still counts");
});

test("persistence: writes are coalesced, and flush writes the latest state (#151)", async () => {
  const file = join(await mkdtemp(join(tmpdir(), "busybar-store-")), "state.json");
  const s = new Store(file);
  s.post("ci", "one");
  await new Promise((r) => setTimeout(r, 50));
  const read = async () => JSON.parse(await readFile(file, "utf8")).held.map((h: { text: string }) => h.text);
  assert.deepEqual(await read(), ["one"], "the first change is written right away");
  s.post("ci", "two");
  s.post("ci", "three");
  await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(await read(), ["one"], "changes within a second wait for one write");
  await s.flush();
  assert.equal((await read()).length, 3);
});

test("outcome: waiting, then answered or dismissed; unknown ids are null", () => {
  const s = new Store(null);
  const a = s.ask({ agent: "ci", text: "Deploy?", choices: ["Yes", "No"], external: true })!;
  const b = s.ask({ agent: "ci", text: "Retry?", choices: ["Yes", "No"], external: true })!;
  assert.deepEqual(s.outcome(a.id), { status: "waiting" });
  s.answer(a.id, 1);
  assert.deepEqual(s.outcome(a.id), { status: "answered", choice: 1, answer: "No" });
  s.dismiss(b.id);
  assert.deepEqual(s.outcome(b.id), { status: "dismissed" });
  assert.equal(s.outcome("a999"), null);
  const held = s.post("ci", "note");
  s.dismiss(held.id);
  assert.equal(s.outcome(held.id), null, "only asks have outcomes");
});

test("outcome: only the latest 50 are kept; an older ask reads as expired, not unknown (#151)", () => {
  const s = new Store(null);
  const first = s.ask({ agent: "ci", text: "q0", choices: ["a", "b"] })!;
  s.answer(first.id, 0);
  for (let i = 1; i <= 50; i++) s.answer(s.ask({ agent: "ci", text: `q${i}`, choices: ["a", "b"] })!.id, 0);
  assert.deepEqual(s.outcome(first.id), { status: "expired" });
  for (const unknown of ["a999", "a0", "a01", "h1", "x", "a1x"]) assert.equal(s.outcome(unknown), null, unknown);
});

test("label: public, printable ASCII, at most LABEL_MAX characters; clears itself, at midnight, and on request", () => {
  const c = clock("2026-11-24T10:00:00");
  const s = new Store(null);
  assert.equal(s.label(), null);
  assert.equal(s.clearLabel(), false);
  const set = s.setLabel("  Writing\nthe   Q4 report 是 ", "main")!;
  assert.deepEqual([set.text, set.agent, set.until], ["Writing the Q4 report ?", "main", null]);
  assert.equal((debrief(s) as unknown as { label: string }).label, "Writing the Q4 report ?");
  assert.equal(s.setLabel("Deep work: the API design for v2", "main")!.text.length, LABEL_MAX);
  assert.equal(s.setLabel(" \n ", "main"), null, "nothing printable clears it");
  assert.equal(s.label(), null);

  s.setLabel("Deep work: API design", "ops", 30);
  c.tick(29 * 60_000);
  assert.equal(s.label()?.text, "Deep work: API design");
  c.tick(60_000);
  assert.equal(s.label(), null, "runs out after its minutes");
  assert.equal((debrief(s) as unknown as { label: unknown }).label, null);

  s.setLabel("Late night", "main");
  assert.equal(s.clearLabel(), true);
  s.setLabel("Late night", "main");
  c.set("2026-11-25T08:00:00");
  assert.equal(s.label(), null, "a new day starts without yesterday's label");
});

test("label: survives a restart; a malformed one in the file is dropped", async () => {
  clock("2026-11-24T10:00:00");
  const dir = await mkdtemp(join(tmpdir(), "busybar-label-"));
  const file = join(dir, "state.json");
  const a = new Store(file);
  a.setLabel("Shipping v1", "main", 60);
  await a.flush();
  const b = new Store(file);
  await b.load();
  assert.equal(b.label()?.text, "Shipping v1");
  assert.equal(typeof b.label()?.until, "number");
  const raw = JSON.parse(await readFile(file, "utf8"));
  for (const label of [{ text: 5 }, { text: "   " }, "x", null]) {
    await writeFile(file, JSON.stringify({ ...raw, label }));
    const c = new Store(file);
    await c.load();
    assert.equal(c.label(), null, JSON.stringify(label));
  }
  await writeFile(file, JSON.stringify({ ...raw, label: { text: "A very long label that goes on and on" } }));
  const d = new Store(file);
  await d.load();
  assert.deepEqual(d.label(), { text: "A very long label that ~", agent: "agent", at: 0, until: null });
});

test("adopt is true only once the state is saved, so the old copy is never deleted while the new one may be missing", async () => {
  const from = { read: async () => ({ seq: 3, held: [] }), write: async () => {} };
  const failing = new Store({ read: async () => undefined, write: async () => { throw new Error("disk full"); } });
  const errors: unknown[] = [];
  failing.onError = (err) => errors.push(err);
  assert.equal(await failing.adopt(from), false);
  assert.equal(errors.length, 1);
  let saved: unknown;
  const working = new Store({ read: async () => undefined, write: async (d) => void (saved = d) });
  assert.equal(await working.adopt(from), true);
  assert.equal((saved as { seq: number }).seq, 3);
  assert.equal(await working.adopt({ read: async () => { throw new Error("no file"); }, write: async () => {} }), false);
});
