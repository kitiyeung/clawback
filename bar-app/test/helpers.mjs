// Shared bits for the tests: a model builder and a small seeded random source.
import { entriesOf } from "../src/lib/views.ts";

/** A model as main.ts builds it, with `debrief` loaded and the given overrides. */
export function model(debrief, over = {}) {
  const m = {
    debrief,
    failure: null,
    backPrivate: true,
    demo: false,
    entries: entriesOf(debrief),
    selected: 0,
    choices: {},
    lengths: {},
    focusMin: 25,
    note: null,
    loading: false,
    character: "crab",
    asleep: false,
    shot: null,
    ...over,
  };
  return m;
}

/** Mulberry32: deterministic, so a failing case can be replayed from its seed. */
export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Every string an element carries, which is what the Bar could draw. */
export function drawn(elements) {
  const out = [];
  for (const e of elements) for (const value of Object.values(e)) if (typeof value === "string") out.push(value);
  return out;
}
