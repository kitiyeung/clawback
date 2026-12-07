import { test } from "node:test";
import assert from "node:assert/strict";
import { ascii, readDebrief } from "../src/lib/debrief.ts";

const doc = (over = {}) => ({ v: 1, state: "free", block: null, ledger: { blocks: 1, held: 2, focus_min: 25 }, items: [], next: null, poll_s: 30, ...over });

test("ascii keeps printable ASCII, folds whitespace and cuts", () => {
  assert.equal(ascii("  hello \n\t world  ", 40), "hello world");
  assert.equal(ascii("café ☃", 40), "caf? ?");
  assert.equal(ascii("abcdef", 3), "abc");
  assert.equal(ascii("ab   cd", 3), "ab ");
  assert.equal(ascii(42, 10), "");
  assert.equal(ascii(null, 10), "");
  assert.equal(ascii("\u0000\u0007x", 10), "x");
});

test("readDebrief refuses what is not a v1 document", () => {
  for (const raw of [null, 1, "x", [], {}, { v: 2 }]) assert.throws(() => readDebrief(raw));
});

test("readDebrief reads the contract's example", () => {
  const d = readDebrief(
    doc({
      block: { title: "Write the README", minutes: 25, held: 6, asks: 2, ended_at: 1763280000 },
      ledger: { blocks: 3, held: 21, focus_min: 75 },
      items: [
        { id: "a1", kind: "ask", agent: "main", text: "Ship v1 today?", choices: ["Yes", "Tomorrow", "No"] },
        { id: "h3", kind: "held", agent: "main", channel: "telegram", text: "PR #31 is green", at: 1763279400 },
      ],
      next: { id: "n1", title: "Review PR #31", minutes: 25, agent: "main" },
    }),
  );
  assert.equal(d.state, "free");
  assert.deepEqual(d.block, { title: "Write the README", minutes: 25, held: 6, asks: 2, endedAt: 1763280000 });
  assert.deepEqual(d.ledger, { blocks: 3, held: 21, focusMin: 75 });
  assert.equal(d.items.length, 2);
  assert.deepEqual(d.items[0].choices, ["Yes", "Tomorrow", "No"]);
  assert.equal(d.items[1].channel, "telegram");
  assert.deepEqual(d.next, { id: "n1", title: "Review PR #31", minutes: 25, agent: "main" });
  assert.equal(d.pollS, 30);
});

test("readDebrief reads released on held items only, true only when it is exactly true (#115)", () => {
  const d = readDebrief(
    doc({
      items: [
        { id: "h1", kind: "held", channel: "telegram", text: "sent", released: true },
        { id: "h2", kind: "held", channel: "telegram", text: "not yet" },
        { id: "h3", kind: "held", channel: "telegram", text: "odd", released: "yes" },
        { id: "a1", kind: "ask", text: "q", choices: ["a", "b"], released: true },
      ],
    }),
  );
  assert.deepEqual(
    d.items.map((i) => [i.id, i.released]),
    [["h1", true], ["h2", false], ["h3", false], ["a1", false]],
  );
});

test("readDebrief bounds numbers and lengths", () => {
  const d = readDebrief(
    doc({
      state: "party",
      ledger: { blocks: -3, held: 1e9, focus_min: "lots" },
      items: [{ id: "a", kind: "ask", agent: "x".repeat(50), text: "t".repeat(500), choices: ["1".repeat(40), "2", "3", "4", "5"] }],
      next: { id: "n", title: "", minutes: 1000 },
      poll_s: 1,
    }),
  );
  assert.equal(d.state, "unknown");
  assert.deepEqual(d.ledger, { blocks: 0, held: 99999, focusMin: 0 });
  const item = d.items[0];
  assert.equal(item.agent.length, 16);
  assert.equal(item.text.length, 120);
  assert.equal(item.choices.length, 4);
  assert.equal(item.choices[0].length, 16);
  assert.equal(d.next.title, "Focus");
  assert.equal(d.next.minutes, 180);
  assert.equal(d.pollS, 10);
  assert.equal(readDebrief(doc({ poll_s: 99999 })).pollS, 600);
});

test("readDebrief drops broken items and keeps at most 20", () => {
  const items = [
    null,
    "x",
    { kind: "held", text: "no id" },
    { id: "k", kind: "other" },
    { id: "a", kind: "ask", text: "one choice", choices: ["only"] },
    { id: "b", kind: "ask", text: "empty choices", choices: ["", "  "] },
    ...Array.from({ length: 30 }, (_, i) => ({ id: `h${i}`, kind: "held", text: `held ${i}` })),
  ];
  const d = readDebrief(doc({ items }));
  assert.equal(d.items.length, 20);
  assert.equal(d.items[0].id, "h0");
  assert.equal(d.items[0].agent, "agent");
  assert.equal(readDebrief(doc({ items: [{ id: "h", kind: "held" }] })).items[0].text, "(no text)");
});

test("readDebrief ignores a next without id and a non-array items", () => {
  const d = readDebrief(doc({ next: { title: "No id" }, items: { a: 1 } }));
  assert.equal(d.next, null);
  assert.deepEqual(d.items, []);
});
