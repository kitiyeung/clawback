// The demo's opening story: what Clawback does, told on both screens in about 20 seconds, before the scripted debrief.
//
// Most people who try the app (catalog reviewers, contest judges) have no OpenClaw, so demo mode is the whole pitch.
// The story shows the one idea: while you focus, your agents go quiet and Pinch holds what they send; only what you
// allowed goes through, to your phone, never to the screen; when the block ends you get everything back in one place.
//
// The focus here is pretended: on a real Bar the firmware stops every app during BUSY, so Clawback draws nothing
// then. That is why each story screen says DEMO, and the countdown is never styled like the Bar's own BUSY timer.
// Pure functions: a scene and the model in, display elements out. main.ts owns the clock, the sounds and the one-shots.
import { BACK, FRONT, ICON_ASK, ICON_HELD, type Mood, type Sound } from "./art";
import type { Element } from "./screen";
import { clip, width, wrap } from "./type";
import { character, type Model } from "./views";

export type Scene = { step: "start" } | { step: "hold"; tick: number } | { step: "end" };

/** What one agent sent during the block. The texts match the demo debrief (source.ts), oldest first. */
interface Catch {
  agent: string;
  text: string;
  kind: "held" | "ask" | "through";
}

const CATCHES: readonly Catch[] = [
  { agent: "home", text: "Front door locked", kind: "held" },
  { agent: "main", text: "Daily digest: 4 new issues", kind: "held" },
  { agent: "research", text: "Found 3 papers on focus", kind: "held" },
  { agent: "main", text: "Invoice due Friday", kind: "held" },
  { agent: "Sam", text: "Client is on the line, call?", kind: "through" },
  { agent: "home", text: "Washing machine finished", kind: "held" },
  { agent: "research", text: "Book the 3pm call?", kind: "ask" },
  { agent: "main", text: "PR #31 passed CI", kind: "held" },
  { agent: "main", text: "Ship v1 to the catalog today?", kind: "ask" },
];

/** The pretend block: 25 minutes, fast-forwarded over HOLD_TICKS ticks of TICK_MS. */
const BLOCK_MIN = 25;
const TICK_MS = 750;
/** One catch every other tick, the first on tick 1. */
const HOLD_TICKS = CATCHES.length * 2;

/** The scenes in order, each with how long it stays. About 20 seconds in all. */
export const SCENES: readonly { scene: Scene; ms: number }[] = (() => {
  const out: { scene: Scene; ms: number }[] = [{ scene: { step: "start" }, ms: 3000 }];
  for (let tick = 0; tick < HOLD_TICKS; tick++) out.push({ scene: { step: "hold", tick }, ms: TICK_MS });
  out.push({ scene: { step: "end" }, ms: 4000 });
  return out;
})();

/** The catches seen by this tick. */
function caughtBy(tick: number): readonly Catch[] {
  return CATCHES.slice(0, Math.min(CATCHES.length, Math.floor((tick + 1) / 2)));
}

/** The catch that lands on this tick, if any. */
export function landing(scene: Scene): Catch | null {
  if (scene.step !== "hold" || scene.tick % 2 === 0) return null;
  return CATCHES[(scene.tick - 1) / 2] ?? null;
}

/**
 * What a scene sets off: the focus sound as the block starts, a snip as Pinch catches something, a cheer and a tune
 * when the block ends. Nothing makes a sound during the block itself: that is the point.
 */
export function effectsOf(scene: Scene): { sound: Sound | null; shot: Mood | null } {
  if (scene.step === "start") return { sound: "focus", shot: null };
  if (scene.step === "end") return { sound: "clear", shot: "cheer" };
  const c = landing(scene);
  return { sound: null, shot: c && c.kind !== "through" ? "snip" : null };
}

function counts(caught: readonly Catch[]): { held: number; asks: number; through: number } {
  let held = 0;
  let asks = 0;
  let through = 0;
  for (const c of caught) {
    if (c.kind === "held") held++;
    else if (c.kind === "ask") asks++;
    else through++;
  }
  return { held, asks, through };
}

/** "18:45" for a tick of the pretend block. */
export function clockOf(tick: number): string {
  const left = Math.max(0, Math.round((BLOCK_MIN * 60 * (HOLD_TICKS - 1 - tick)) / (HOLD_TICKS - 1)));
  const s = left % 60;
  return `${Math.floor(left / 60)}:${s < 10 ? "0" : ""}${s}`;
}

type Display = "front" | "back";

function text(id: string, value: string, font: "small" | "bold" | "large", x: number, y: number, color: string, display: Display, extra?: Record<string, unknown>): Element {
  return { id, type: "text", text: value, font, x, y, align: "top_left", color, display, ...extra };
}

/** XPM2 in the back icons' style ("W" white, "M" mid gray, "D" dark gray). */
function xpm(rows: readonly string[]): string {
  return ["! XPM2", `${rows[0]!.length} ${rows.length} 4 1`, ". c none", "W c #FFFFFF", "M c #AAAAAA", "D c #555555", ...rows].join("\n");
}

/** An arrow leaving a box: it went straight through to your phone. 10x9. */
const ICON_THROUGH = xpm([
  "......WWWW",
  ".......WWW",
  "......WWWW",
  "MMMM.WWW.W",
  "M...WWW...",
  "M..WWW....",
  "M.......M.",
  "M.......M.",
  "DDDDDDDDD.",
]);

// ---- Front: 72x16, public. Counts and fixed words only. ----

const FX = 19;
const FW = 72 - FX;

function frontLines(one: string, oneColor: string, two: string, els: Element[]): void {
  els.push(text("f_l1", one, "bold", FX, -1, oneColor, "front"));
  els.push(text("f_l2", clip(two, "small", FW), "small", FX, 8, FRONT.dim, "front"));
}

/** Front, public: the pretend block's countdown and how much Pinch holds. Never what anyone said. */
export function storyFront(scene: Scene, m: Model): Element[] {
  const els: Element[] = [character(m, "f_char", "front", "idle", 0, 0)];
  if (scene.step === "start") {
    frontLines("Focus", FRONT.text, `DEMO ${BLOCK_MIN} min`, els);
  } else if (scene.step === "hold") {
    const n = counts(caughtBy(scene.tick));
    const c = landing(scene);
    // A break-through stays tiny: two words on the second line for one tick, then back to the count.
    const two = c && c.kind === "through" ? "DEMO to phone" : `DEMO ${n.held + n.asks} held`;
    // Gray digits, so the pretend countdown never reads as the Bar's own BUSY timer from across the room.
    frontLines(clockOf(scene.tick), FRONT.dim, two, els);
  } else {
    const n = counts(CATCHES);
    frontLines(`${n.held + n.asks} held`, FRONT.good, "block done", els);
  }
  return els;
}

// ---- Back: 160x80, grays. Content stays left of x 146 (status icons); `small` caps for captions and hints. ----

const RIGHT = 143;
const HINT_Y = 70;

function caption(value: string, els: Element[]): void {
  els.push(text("b_cap", `DEMO: ${value}`, "small", 2, 0, BACK.dim, "back"));
}

function hint(value: string, els: Element[]): void {
  els.push(text("b_h0", value, "small", 2, HINT_Y, BACK.faint, "back"));
}

/** One line of the catch list: icon, then who and what (who and what kind only on a public back). */
function row(c: Catch, i: number, y: number, m: Model, els: Element[]): void {
  const icon = c.kind === "through" ? ICON_THROUGH : c.kind === "ask" ? ICON_ASK : ICON_HELD;
  els.push({ id: `s_i${i}`, type: "xpmbitmap", data: icon, x: 2, y: y + 1, display: "back" });
  if (c.kind === "through") {
    // Who it was and where it went, the way the cards show meta: small caps after the name.
    const who = m.backPrivate ? `${c.agent}: allowed` : "Allowed";
    els.push(text(`s_r${i}`, who, "small", 16, y, BACK.text, "back"));
    els.push(text(`s_m${i}`, "SENT TO YOUR PHONE", "small", 16 + width(who, "small") + 6, y, BACK.faint, "back"));
    return;
  }
  const line = m.backPrivate ? `${c.agent}: ${c.text}` : c.kind === "ask" ? `${c.agent}: question, held` : `${c.agent}: held`;
  els.push(text(`s_r${i}`, clip(line, "small", RIGHT - 16), "small", 16, y, BACK.dim, "back"));
}

/** Back: the story's text side. Private details only when the back is private. */
export function storyBack(scene: Scene, m: Model): Element[] {
  const els: Element[] = [];
  if (scene.step === "start") {
    caption("HOW CLAWBACK WORKS", els);
    els.push(character(m, "b_char", "back", "idle", 4, 18));
    wrap("You focus. Your agents wait.", "large", RIGHT - 42, 2).forEach((part, i) => {
      els.push(text(`s_t${i}`, part, "large", 42, 14 + i * 13, BACK.text, "back"));
    });
    els.push(text("s_t2", "NO PINGS, NO SOUNDS.", "small", 42, 42, BACK.dim, "back"));
    els.push(text("s_t3", "PINCH HOLDS IT ALL.", "small", 42, 51, BACK.dim, "back"));
    hint("ANY KEY: SKIP THE STORY", els);
    return els;
  }
  if (scene.step === "hold") {
    const caught = caughtBy(scene.tick);
    caption(`FOCUSING  ${clockOf(scene.tick)}`, els);
    // The last four catches, newest at the bottom.
    const shown = caught.slice(Math.max(0, caught.length - 4));
    shown.forEach((c, i) => row(c, i, 12 + i * 13, m, els));
    if (caught.length === 0) els.push(text("s_r0", "Quiet. Pinch is watching.", "small", 16, 12, BACK.faint, "back"));
    const n = counts(caught);
    const through = n.through ? `, ${n.through} THROUGH` : "";
    hint(`HELD ${n.held + n.asks}${through}  ANY KEY: SKIP`, els);
    return els;
  }
  const n = counts(CATCHES);
  caption(`${BLOCK_MIN} MIN BLOCK DONE`, els);
  els.push(character(m, "b_char", "back", "idle", 4, 16));
  els.push(text("s_t0", `Held ${n.held + n.asks}`, "large", 42, 14, BACK.text, "back"));
  els.push(text("s_t1", `${n.held} MESSAGES, ${n.asks} QUESTIONS`, "small", 42, 31, BACK.dim, "back"));
  els.push(text("s_t2", `${n.through} YOU ALLOWED WENT`, "small", 42, 41, BACK.dim, "back"));
  els.push(text("s_t3", "STRAIGHT TO YOUR PHONE", "small", 42, 50, BACK.dim, "back"));
  hint("NOW: YOUR DEBRIEF", els);
  return els;
}

/** The first line of the debrief while the demo coaches its first key. */
export const COACH = "TURN THE WHEEL: WHAT PINCH HELD";

