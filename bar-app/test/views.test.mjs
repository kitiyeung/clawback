import { test } from "node:test";
import assert from "node:assert/strict";
import { readDebrief } from "../src/lib/debrief.ts";
import { CHARACTER_NAMES, animationOf } from "../src/lib/characters.ts";
import { existsSync } from "node:fs";
import { width } from "../src/lib/type.ts";
import { back, canAnswer, channelOf, entriesOf, front, isClear, keyOf, lengthOf, minutes, nextLength, sentNote, FOCUS_ID, LABEL_COLOR, LENGTHS } from "../src/lib/views.ts";
const labelOf = (elements) => elements.find((e) => e.color === LABEL_COLOR);
import { model } from "./helpers.mjs";

const debrief = (over = {}) =>
  readDebrief({
    v: 1,
    state: "free",
    block: { title: "Write the README", minutes: 25, held: 1, asks: 1, ended_at: 0 },
    ledger: { blocks: 3, held: 21, focus_min: 75 },
    items: [
      { id: "a1", kind: "ask", agent: "main", text: "Ship v1 today?", choices: ["Yes", "No"] },
      { id: "h1", kind: "held", agent: "home", channel: "telegram", text: "Door locked", at: 0 },
    ],
    next: { id: "n1", title: "Review PR #31", minutes: 30, agent: "main" },
    poll_s: 30,
    ...over,
  });

const byId = (elements, id) => elements.find((e) => e.id === id);
/** The key hints as "KEY ACTION" pairs. */
const hintsOf = (elements) => {
  const out = [];
  for (let i = 0; byId(elements, `b_h${i}`); i += 2) out.push(`${byId(elements, `b_h${i}`).text} ${byId(elements, `b_h${i + 1}`)?.text ?? ""}`.trim());
  return out;
};

test("entries: next first, then items, then Focus now; none without a debrief", () => {
  assert.deepEqual(entriesOf(null), []);
  const kinds = entriesOf(debrief()).map((e) => (e.kind === "item" ? e.item.id : e.kind));
  assert.deepEqual(kinds, ["next", "a1", "h1", "focus"]);
  assert.deepEqual(entriesOf(debrief({ items: [], next: null })).map((e) => e.kind), ["focus"]);
  assert.deepEqual(entriesOf(debrief()).map(keyOf), ["n1", "a1", "h1", FOCUS_ID]);
});

test("lengths: OK cycles the fixed lengths, with an agent's own length in the cycle", () => {
  assert.equal(nextLength(25, 25), 45);
  assert.equal(nextLength(90, 25), 15);
  const seen = [30];
  for (let i = 0; i < 6; i++) seen.push(nextLength(seen[seen.length - 1], 30));
  assert.deepEqual(seen, [30, 45, 60, 90, 15, 25, 30]);
  assert.deepEqual(LENGTHS, [15, 25, 45, 60, 90]);
});

test("lengthOf: chosen, else the suggestion, else the Focus now default", () => {
  const m = model(debrief(), { focusMin: 45 });
  const [next, , , focus] = m.entries;
  assert.equal(lengthOf(m, next), 30);
  assert.equal(lengthOf(m, focus), 45);
  m.lengths = { n1: 60, [FOCUS_ID]: 15 };
  assert.equal(lengthOf(m, next), 60);
  assert.equal(lengthOf(m, focus), 15);
});

test("minutes reads well at 72 px", () => {
  assert.equal(minutes(0), "0 min");
  assert.equal(minutes(59), "59 min");
  assert.equal(minutes(60), "1h");
  assert.equal(minutes(75), "1h 15m");
  assert.equal(minutes(600), "10h");
});

test("front ledger: the key value in bold, then the detail that fits; asks come first", () => {
  const m = model(debrief());
  assert.equal(byId(front(m), "f_l1").text, "1 ask");
  assert.equal(byId(front(m), "f_l1").font, "bold");
  assert.equal(byId(front(m), "f_l2").text, "21 held today");
  const calm = model(debrief({ items: [{ id: "h1", kind: "held", agent: "home", text: "x", at: 0 }] }));
  assert.equal(byId(front(calm), "f_l1").text, "21 held");
  assert.equal(byId(front(calm), "f_l2").text, "3 blocks today");
  const clear = model(debrief({ items: [], next: null }));
  assert.equal(byId(front(clear), "f_l1").text, "All clear");
  assert.equal(byId(front(clear), "f_l2").text, "1h 15m today");
  const big = model(debrief({ ledger: { blocks: 2, held: 12345, focus_min: 50 } }));
  assert.equal(byId(front(big), "f_l2").text, "12k held today");
});

test("front ledger lines fit the 53 px beside the character", () => {
  for (const ledger of [{ blocks: 999, held: 99999, focus_min: 1440 }, { blocks: 1, held: 1, focus_min: 5 }, { blocks: 12, held: 451, focus_min: 615 }]) {
    for (const items of [[], debrief().items]) {
      const f = front(model(debrief({ ledger, items })));
      assert.ok(width(byId(f, "f_l1").text, "bold") <= 53, byId(f, "f_l1").text);
      assert.ok(width(byId(f, "f_l2").text, "small") <= 53, byId(f, "f_l2").text);
    }
  }
});

test("the character's mood: alert for asks, idle, asleep, offline; one-shots play once", () => {
  const char = (m) => byId(front(m), "f_char");
  assert.deepEqual([char(model(debrief())).section, char(model(debrief())).loop], ["alert", true]);
  assert.equal(char(model(debrief({ items: [] }))).section, "idle");
  assert.equal(char(model(debrief({ items: [] }), { asleep: true })).section, "sleep");
  assert.equal(char(model(null, { failure: "offline", entries: [] })).section, "sleep");
  assert.equal(char(model(null, { loading: true, entries: [] })).section, "idle");
  const shot = char(model(debrief(), { shot: "snip" }));
  assert.deepEqual([shot.section, shot.loop], ["snip", false]);
});

test("every character has both animations packaged", () => {
  for (const name of CHARACTER_NAMES) {
    for (const display of ["front", "back"]) {
      const path = animationOf(name, display);
      assert.ok(existsSync(new URL(`../src/${path}`, import.meta.url)), path);
    }
    assert.equal(front(model(debrief(), { character: name }))[0].path, animationOf(name, "front"));
  }
});

test("back: Focus now is the one action when nothing waits", () => {
  const m = model(debrief({ items: [], next: null }));
  const b = back(m);
  assert.equal(byId(b, "b_t0").text, "All clear");
  assert.equal(byId(b, "b_t1").text, "3 BLOCKS, 1H 15M TODAY");
  assert.equal(byId(b, "b_t2").text, "NEXT: 25 MIN FOCUS");
  assert.deepEqual(hintsOf(b), ["START FOCUS", "OK LENGTH", "BACK QUIT"]);
});

test("back: block rows show the chosen length", () => {
  const m = model(debrief(), { lengths: { n1: 60 } });
  assert.equal(byId(back(m), "b_c0").text, "60 MIN");
  assert.equal(byId(back(m), "b_meta").text, "FROM MAIN");
  assert.equal(byId(back(m), "b_t0").text, "Review PR #31");
  m.selected = 3;
  m.lengths[FOCUS_ID] = 90;
  const b = back(m);
  assert.equal(byId(b, "b_who").text, "Focus now");
  assert.equal(byId(b, "b_c0").text, "90 MIN");
});

test("back offline: Start still focuses, OK retries", () => {
  const m = model(null, { failure: "offline", focusMin: 45, entries: [] });
  assert.deepEqual(hintsOf(back(m)), ["START FOCUS 45 MIN", "OK TRY NOW"]);
  assert.equal(byId(front(m), "f_l1").text, "Offline");
});

test("the answer note keeps the choice off a public back", () => {
  const item = debrief().items[0];
  assert.equal(sentNote(item, 1, true), 'Sent "No" to main');
  assert.equal(sentNote(item, 1, false), "Answer sent");
});

test("a public back makes asks dismiss-only: no choose/send hint, no answering", () => {
  const priv = model(debrief(), { selected: 1 });
  const pub = model(debrief(), { selected: 1, backPrivate: false });
  assert.deepEqual(hintsOf(back(priv)), ["OK CHANGE", "START SEND", "BACK SKIP"]);
  assert.doesNotMatch(hintsOf(back(pub)).join(" "), /SEND|CHANGE/);
  assert.equal(byId(back(pub), "b_c0"), undefined);
  assert.equal(canAnswer(priv, priv.entries[1]), true);
  assert.equal(canAnswer(pub, pub.entries[1]), false);
  assert.equal(canAnswer(priv, priv.entries[2]), false);
});

test("held notes from the plugin's own debrief channel show no channel", () => {
  const d = debrief({
    items: [
      { id: "h1", kind: "held", agent: "main", channel: "debrief", text: "Note", at: 0 },
      { id: "h2", kind: "held", agent: "main", channel: "email", text: "Mail", at: 0, released: true },
    ],
    next: null,
  });
  const m = model(d);
  assert.equal(channelOf(d.items[0]), "");
  assert.equal(byId(back(m), "b_meta"), undefined);
  m.selected = 1;
  assert.equal(byId(back(m), "b_meta").text, "TO EMAIL");
});

test("a held message not sent yet says so on its card, also on a public back (#115)", () => {
  const d = debrief({
    items: [
      { id: "h1", kind: "held", agent: "main", channel: "email", text: "Mail", at: 1 },
      { id: "h2", kind: "held", agent: "main", channel: "debrief", text: "Note", at: 0 },
    ],
    next: null,
  });
  assert.equal(byId(back(model(d)), "b_meta").text, "TO EMAIL, NOT SENT YET");
  assert.equal(byId(back(model(d, { backPrivate: false })), "b_meta").text, "NOT SENT YET", "a public back never names the channel");
  assert.equal(byId(back(model(d, { selected: 1 })), "b_meta"), undefined, "notes are never sent, so never 'not sent'");
});

test("back keeps clear of the status icons (x < 147) and the bottom edge, and never uses tiny", () => {
  const long = debrief({
    items: [{ id: "a1", kind: "ask", agent: "research", text: "A".repeat(120), choices: ["Tomorrow morning", "Next week", "Never mind", "Maybe"] }],
  });
  const cases = [model(debrief()), model(long, { selected: 1 }), model(debrief(), { demo: true, selected: 3 }), model(debrief({ items: [], next: null }))];
  for (const m of cases) {
    for (let selected = 0; selected < m.entries.length; selected++) {
      m.selected = selected;
      for (const e of back(m)) {
        assert.notEqual(e.font, "tiny", e.id);
        if (e.type === "text") {
          const right = e.align === "top_right" ? e.x : e.x + Math.min(e.width ?? Infinity, width(e.text, e.font));
          assert.ok(right <= 146, `${e.id} ends at ${right}`);
          assert.ok(e.y + 9 <= 80, e.id);
        }
        if (e.type === "rectangle") assert.ok(e.x + e.width <= 146, e.id);
      }
    }
  }
});

test("front label: takes line two in place, scrolls when wider than the space, gives way to asks", () => {
  const f = front(model(debrief({ items: [], label: "Deep work" })));
  assert.equal(labelOf(f).text, "Deep work");
  assert.equal(labelOf(f).scroll_rate, undefined, "short labels stay still");
  assert.ok(width("Deep work", "small") <= 53);
  assert.equal(f.filter((e) => e.id === "f_l2").length, 1, "the label takes line two, in place");
  assert.equal(f.find((e) => e.id === "f_l1").text, "21 held", "line one keeps the ledger");
  const long = labelOf(front(model(debrief({ items: [], label: "Writing the Q4 reporté for the board" }))));
  assert.equal(long.text, "Writing the Q4 report? f");
  assert.equal(long.width, 53);
  assert.ok(long.scroll_rate > 0);
  assert.equal(labelOf(front(model(debrief({ label: "Deep work" })))), undefined, "a waiting ask outranks it");
  assert.equal(labelOf(front(model(debrief({ items: [] })))), undefined, "no label, no line");
  assert.equal(readDebrief({ v: 1, label: 42 }).label, "");
});

test("Connect your agents: a last row in demo only, with its own card, and it never counts as waiting", () => {
  const d = debrief({ items: [], next: null });
  assert.deepEqual(entriesOf(d, true).map(keyOf), [FOCUS_ID, "connect"]);
  const entries = entriesOf(d, true);
  const onFocus = model(d, { demo: true, entries, selected: 0 });
  assert.equal(isClear(onFocus), true, "only Focus now waits");
  const onConnect = model(d, { demo: true, entries, selected: 1 });
  assert.equal(isClear(onConnect), false, "the Connect card shows while selected");
  const els = back(onConnect);
  assert.equal(byId(els, "b_who").text, "Connect");
  assert.deepEqual(hintsOf(els), ["START GET A CODE", "BACK QUIT"]);
});

test("ask choices: the chosen one is always drawn with its pill, whatever fits (#114)", () => {
  const sets = [
    ["Ship it today", "Wait a week", "Ask Sam first", "Cancel"],
    ["Tomorrow morning", "Next week", "Never mind", "Maybe"],
    ["W".repeat(16), "M".repeat(16), "W".repeat(16), "M".repeat(16)],
    ["Yes", "No", "Tomorrow morning", "Ask Sam first"],
    ["Yes", "No", "Maybe", "Later"],
  ];
  for (const set of sets) {
    for (let n = 2; n <= 4; n++) {
      const choices = set.slice(0, n);
      const d = debrief({ items: [{ id: "a1", kind: "ask", agent: "main", text: "Pick one?", choices }], next: null });
      for (let chosen = 0; chosen < n; chosen++) {
        const els = back(model(d, { choices: { a1: chosen } }));
        const label = byId(els, `b_c${chosen}`);
        assert.ok(label, `${choices} #${chosen}: chosen label drawn`);
        assert.ok(choices[chosen].startsWith(label.text.replace(/\.\.\.$/, "")), `${label.text} is ${choices[chosen]}`);
        const p = byId(els, "b_pill");
        assert.ok(p, `${choices} #${chosen}: pill drawn`);
        assert.equal(p.x + 6, label.x, "the pill is around the chosen label");
        assert.ok(p.x + p.width <= 143, `pill ends at ${p.x + p.width}`);
        const count = byId(els, "b_cn");
        if (count) assert.equal(count.text, `${chosen + 1}/${n}`);
        const shown = els.filter((e) => /^b_c\d$/.test(e.id)).sort((a, b) => a.x - b.x);
        for (let i = 1; i < shown.length; i++) assert.ok(shown[i].x > shown[i - 1].x + width(shown[i - 1].text, "small"), "no overlap");
        const last = shown[shown.length - 1];
        assert.ok(last.x + width(last.text, "small") + 5 <= (count ? count.x - 4 : 143), "clear of the count");
      }
    }
  }
});
