// Property-style privacy checks: for many generated debriefs and UI states, private text never reaches a screen
// that is public. Private text is what agents said (item text), ask choices, block titles (the last block's and the
// suggested next one's), and who and where: agent names (`from` on a script's post), channels and next.agent. Every
// private string carries the marker SECRET, so a cut-off copy is caught too.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readDebrief } from "../src/lib/debrief.ts";
import { CHARACTER_NAMES } from "../src/lib/characters.ts";
import { back, front, sentNote, FOCUS_ID, LABEL_COLOR } from "../src/lib/views.ts";
import { drawn, model, rng } from "./helpers.mjs";

const MARK = "SECRET";
// Agent and channel names are private too, and short (16 ASCII characters at most), so each one is the marker plus a
// little. "debrief" is the plugin's own channel, which says nothing; "" is no channel at all.
const AGENTS = ["SECRET", "SECRETmain", "SECRET quit!!", "SECRET-ops"];
const CHANNELS = ["SECRETtelegram", "SECRET-hr", "debrief", ""];
const CASES = 400;

function generate(random) {
  const pick = (list) => list[Math.floor(random() * list.length)];
  const int = (n) => Math.floor(random() * n);
  // A private string: the marker first, then noise that includes spaces, symbols and non-ASCII.
  const secret = (max) => {
    let s = MARK;
    const n = int(max);
    for (let i = 0; i < n; i++) s += pick(["a", "Z", " ", "~", "#", "é", "9", "\n", "\""]);
    return s;
  };
  const items = [];
  const count = int(24);
  for (let i = 0; i < count; i++) {
    if (random() < 0.4) {
      const choices = Array.from({ length: 2 + int(3) }, () => secret(14));
      items.push({ id: `a${i}`, kind: "ask", agent: pick(AGENTS), text: secret(150), choices });
    } else {
      items.push({ id: `h${i}`, kind: "held", agent: pick(AGENTS), channel: pick(CHANNELS), text: secret(150), at: int(2e9) });
    }
  }
  return readDebrief({
    v: 1,
    state: pick(["free", "busy", "unknown"]),
    block: random() < 0.7 ? { title: secret(50), minutes: int(200), held: int(50), asks: int(10), ended_at: int(2e9) } : null,
    ledger: { blocks: int(30), held: int(500), focus_min: int(1500) },
    items,
    next: random() < 0.6 ? { id: `n${int(9)}`, title: secret(50), minutes: 5 + int(200), agent: pick([...AGENTS, ""]) } : null,
    // The label is public by design (busybar_label): it carries no marker.
    label: random() < 0.5 ? pick(["Writing the Q4 report", "Deep work: API design", "x", "A label far longer than the twenty-four allowed"]) : undefined,
    poll_s: 30,
  });
}

function assertClean(strings, where, seed) {
  for (const s of strings) assert.ok(!s.includes(MARK), `seed ${seed}: private text on ${where}: ${JSON.stringify(s)}`);
}

test("a public back and the front never draw private text", () => {
  for (let seed = 1; seed <= CASES; seed++) {
    const random = rng(seed);
    const debrief = generate(random);
    const m = model(debrief, {
      backPrivate: false,
      demo: random() < 0.5,
      character: CHARACTER_NAMES[seed % CHARACTER_NAMES.length],
      asleep: random() < 0.2,
      shot: [null, "snip", "cheer"][seed % 3],
      lengths: { [FOCUS_ID]: 45 },
    });
    // Every selectable row, with a chosen answer and the note an answer leaves behind.
    for (let selected = 0; selected < m.entries.length; selected++) {
      m.selected = selected;
      const entry = m.entries[selected];
      if (entry.kind === "item" && entry.item.kind === "ask") {
        m.choices[entry.item.id] = selected % entry.item.choices.length;
        m.note = sentNote(entry.item, m.choices[entry.item.id], false);
      } else m.note = null;
      assertClean(drawn(back(m)), "public back", seed);
      assertClean(drawn(front(m)), "front", seed);
    }
  }
});

test("the front never draws private text, even with a private back, loading or offline", () => {
  for (let seed = 1; seed <= CASES; seed++) {
    const random = rng(seed * 7919);
    const debrief = generate(random);
    for (const over of [
      { backPrivate: true },
      { backPrivate: true, asleep: true },
      { loading: true, debrief: null, entries: [] },
      { failure: "offline", debrief: null, entries: [] },
      { failure: "unauthorized", debrief: null, entries: [] },
      { failure: "offline" },
    ]) {
      const m = model(debrief, over);
      m.selected = m.entries.length ? seed % m.entries.length : 0;
      const f = front(m);
      assertClean(drawn(f), "front", seed);
      // Front is counts only, plus the public label: every other text element is a count, a status word or a fixed label.
      for (const e of f) {
        if (e.type !== "text") continue;
        if (e.color === LABEL_COLOR) assert.equal(e.text, m.debrief.label, `seed ${seed}: the label as sent`);
        else assert.match(e.text, /^([0-9a-z ,-]+|All clear|Offline|Token\?)$/, `seed ${seed}: ${e.text}`);
      }
      for (const e of f) assert.equal(e.display, "front");
    }
  }
});

test("the public label is the only agent-provided string the front ever draws", () => {
  // Every string an agent or the server controls carries a marker of its own, the label included. Across pages, asks,
  // poses and failures, the front may show the label's marker and never any other.
  const AGENT = "AGT";
  let labelled = 0;
  for (let seed = 1; seed <= CASES; seed++) {
    const random = rng(seed * 104729);
    const int = (n) => Math.floor(random() * n);
    const s = (n) => `${AGENT}${n}${"x".repeat(int(30))}`;
    const items = [];
    for (let i = 0; i < int(6); i++) {
      items.push(
        random() < 0.5
          ? { id: `${AGENT}a${i}`, kind: "ask", agent: s(1), text: s(2), choices: [s(3), s(4)] }
          : { id: `${AGENT}h${i}`, kind: "held", agent: s(5), channel: s(6), text: s(7), at: int(2e9) },
      );
    }
    const label = random() < 0.7 ? `PUB ${"y".repeat(int(40))}` : "";
    const debrief = readDebrief({
      v: 1,
      state: s(8),
      block: { title: s(9), minutes: int(200), held: int(9), asks: int(9), ended_at: int(2e9) },
      ledger: { blocks: int(30), held: int(500), focus_min: int(1500) },
      items,
      next: random() < 0.5 ? { id: `${AGENT}n`, title: s(10), minutes: 25, agent: s(11) } : null,
      label,
      poll_s: 30,
    });
    for (const over of [{ page: 0 }, { page: 1 }, { failure: "offline" }, { backPrivate: false, page: 1 }]) {
      const f = front(model(debrief, over));
      assertClean(drawn(f), "front", seed);
      for (const str of drawn(f)) assert.ok(!str.includes(AGENT), `seed ${seed}: agent text on the front: ${str}`);
      const shown = f.filter((e) => e.color === LABEL_COLOR);
      if (shown.length) labelled++;
      for (const e of shown) assert.ok(e.text.startsWith("PUB") && e.text.length <= 24, e.text);
      // Waiting asks outrank the label.
      if (items.some((i) => i.kind === "ask")) assert.equal(shown.length, 0, `seed ${seed}: label over a waiting ask`);
    }
  }
  assert.ok(labelled > 100, `the label showed in only ${labelled} cases`);
});

test("the generator really produces private text, and a private back shows it", () => {
  // Guards the two tests above against passing vacuously.
  let seen = 0;
  for (let seed = 1; seed <= 50; seed++) {
    const m = model(generate(rng(seed)), { backPrivate: true });
    if (drawn(back(m)).some((s) => s.includes(MARK))) seen++;
  }
  assert.ok(seen > 40, `private back showed private text in only ${seen} of 50`);
});
