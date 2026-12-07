import { test } from "node:test";
import assert from "node:assert/strict";
import { demoSource, DEMO_LATE_ASK_S } from "../src/lib/source.ts";

test("the demo day loads without a network and answers every action", async () => {
  const source = demoSource();
  assert.equal(source.demo, true);
  const first = await source.load();
  assert.ok(first.ok);
  const d = first.debrief;
  assert.equal(d.state, "free");
  assert.ok(d.next);
  assert.equal(d.items.filter((i) => i.kind === "ask").length, 2);
  assert.equal(d.pollS, DEMO_LATE_ASK_S);
  assert.equal(await source.answer("a1", 0), true);
  assert.equal(await source.dismiss("h1"), true);
  assert.equal(await source.dismiss("nope"), false);
  assert.equal(await source.acceptNext("n1"), true);
  // Skipping the suggested block works like the plugin's /dismiss (found in the emulator: it used to fail).
  assert.equal(await source.dismiss("n1"), true);
  assert.equal((await source.load()).debrief.next, null);
  assert.equal((await source.load()).debrief.items.some((i) => i.id === "a1" || i.id === "h1"), false);
});

test("the demo's late question arrives once, on the second load, then polling slows down", async () => {
  const source = demoSource();
  const asks = async () => {
    const r = await source.load();
    return { ids: r.debrief.items.filter((i) => i.kind === "ask").map((i) => i.id), poll: r.debrief.pollS };
  };
  assert.deepEqual(await asks(), { ids: ["a1", "a2"], poll: DEMO_LATE_ASK_S });
  assert.deepEqual(await asks(), { ids: ["a3", "a1", "a2"], poll: 600 });
  assert.deepEqual(await asks(), { ids: ["a3", "a1", "a2"], poll: 600 });
});

test("demo text is printable ASCII within the contract's limits", async () => {
  const d = (await demoSource().load()).debrief;
  const printable = /^[ -~]*$/;
  for (const item of d.items) {
    assert.match(item.text, printable);
    assert.ok(item.text.length <= 120);
    assert.ok(item.agent.length <= 16);
    for (const c of item.choices) assert.ok(c.length <= 16 && printable.test(c));
  }
  assert.ok(d.next.title.length <= 40);
});

test("an oversized debrief without Content-Length is refused before parsing", async () => {
  const { remoteSource } = await import("../src/lib/source.ts");
  const saved = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ pad: "x".repeat(20 * 1024) }), { status: 200 });
  try {
    const r = await remoteSource("http://gw", "t").load();
    assert.equal(r.ok, false);
    assert.equal(r.failure, "bad_answer");
    assert.equal(r.detail, "answer too large");
  } finally {
    globalThis.fetch = saved;
  }
});
