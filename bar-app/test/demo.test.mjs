// The demo's opening story (src/lib/demo.ts): timing, sounds, fit on both screens, and privacy on a public back.
import { test } from "node:test";
import assert from "node:assert/strict";
import { SCENES, COACH, clockOf, effectsOf, landing, storyBack, storyFront } from "../src/lib/demo.ts";
import { demoSource } from "../src/lib/source.ts";
import { width } from "../src/lib/type.ts";
import { drawn, model } from "./helpers.mjs";

const scenes = SCENES.map((s) => s.scene);
const frames = (m) => scenes.map((s) => ({ scene: s, front: storyFront(s, m), back: storyBack(s, m) }));

test("story: opens, holds and ends in 15 to 25 seconds, then the debrief", () => {
  const total = SCENES.reduce((n, s) => n + s.ms, 0);
  assert.ok(total >= 15000 && total <= 25000, `${total} ms`);
  assert.equal(scenes[0].step, "start");
  assert.equal(scenes[scenes.length - 1].step, "end");
  assert.equal(clockOf(0), "25:00");
  const lastHold = scenes.filter((s) => s.step === "hold").pop();
  assert.equal(clockOf(lastHold.tick), "0:00");
});

test("story: no sound while the pretend block runs; the focus sound starts it and a tune ends it", () => {
  for (const s of scenes) {
    const { sound } = effectsOf(s);
    if (s.step === "hold") assert.equal(sound, null, `tick ${s.tick}`);
  }
  assert.equal(effectsOf({ step: "start" }).sound, "focus");
  assert.deepEqual(effectsOf({ step: "end" }), { sound: "clear", shot: "cheer" });
  // Pinch snips what it holds, but not what you allowed through.
  for (const s of scenes) {
    const c = landing(s);
    if (c) assert.equal(effectsOf(s).shot, c.kind === "through" ? null : "snip");
  }
});

test("story: what Pinch says it held matches the demo debrief that follows", async () => {
  const loaded = await demoSource().load();
  const { held, asks } = loaded.debrief.block;
  const end = storyBack({ step: "end" }, model(null, { demo: true })).map((e) => e.text);
  assert.ok(end.includes(`Held ${held + asks}`), end.join(" | "));
  assert.ok(end.includes(`${held} MESSAGES, ${asks} QUESTIONS`), end.join(" | "));
});

test("story: every screen says DEMO, uses no tiny font, and fits", () => {
  for (const backPrivate of [true, false]) {
    for (const f of frames(model(null, { demo: true, backPrivate }))) {
      const label = `${f.scene.step}${f.scene.tick ?? ""}`;
      assert.ok(f.back.some((e) => /^DEMO: /.test(e.text ?? "")), `back DEMO ${label}`);
      if (f.scene.step !== "end") assert.ok(f.front.some((e) => /DEMO/.test(e.text ?? "")), `front DEMO ${label}`);
      for (const e of [...f.front, ...f.back]) {
        if (e.type !== "text") continue;
        assert.notEqual(e.font, "tiny", `${e.id} ${label}`);
        const right = e.x + width(e.text, e.font);
        const max = e.display === "front" ? 72 : 146;
        assert.ok(right <= max, `${e.id} "${e.text}" ends at ${right} > ${max} (${label})`);
      }
    }
  }
  assert.ok(width(COACH, "small") <= 141, "the coach line fits the hint row");
});

test("story: the front only ever shows counts, and a public back shows no agent text or names of people", () => {
  const secrets = ["Front door", "digest", "papers", "Invoice", "Client", "Washing", "3pm", "PR #31", "Ship v1", "Sam"];
  const pub = frames(model(null, { demo: true, backPrivate: false }));
  const priv = frames(model(null, { demo: true, backPrivate: true }));
  for (const f of [...pub, ...priv]) {
    const hits = drawn(f.front).filter((t) => secrets.some((s) => t.includes(s)));
    assert.deepEqual(hits, [], `front ${f.scene.step}`);
  }
  for (const f of pub) {
    const hits = drawn(f.back).filter((t) => secrets.some((s) => t.includes(s)));
    assert.deepEqual(hits, [], `public back ${f.scene.step}${f.scene.tick ?? ""}`);
  }
  // On a private back the story does show what was held.
  assert.ok(priv.some((f) => drawn(f.back).some((t) => t.includes("PR #31"))));
});
