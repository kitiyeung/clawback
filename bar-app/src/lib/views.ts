// What the two screens show. Pure functions: a model in, display elements out. The design is in docs/design/README.md.
//
// Screen roles: the front (72x16, color) faces the room and is always public. The back (160x80, gray) faces the
// person at the desk and is private by default; when the settings make it public, it shows counts and kinds only.
// Private text (what agents said, ask choices, block titles, agent and channel names) is only ever drawn on a private
// screen. Agent names count as private because a script's `from` becomes one, and it can say anything.
import { BACK, FRONT, ICON_ASK, ICON_DONE, ICON_HELD, ICON_NEXT, type Mood } from "./art";
import { animationOf, type CharacterName } from "./characters";
import type { Debrief, Item, Next } from "./debrief";
import type { Element } from "./screen";
import type { Failure } from "./source";
import { clip, width, wrap, type Font } from "./type";

/** A suggested block from an agent, the built-in "Focus now" row, or an ask or held item. */
export type Entry = { kind: "next"; next: Next } | { kind: "focus" } | { kind: "item"; item: Item } | { kind: "connect" };

/** The key of the built-in "Focus now" row in `Model.lengths` and for keeping the selection. */
export const FOCUS_ID = "~focus";

/** The block lengths OK cycles through, in minutes. An agent's own suggestion joins the cycle. */
export const LENGTHS: readonly number[] = [15, 25, 45, 60, 90];

export interface Model {
  debrief: Debrief | null;
  failure: Failure | null;
  backPrivate: boolean;
  demo: boolean;
  entries: Entry[];
  selected: number;
  /** Chosen answer per ask id; 0 when not set. */
  choices: Record<string, number>;
  /** Chosen length in minutes per block row (next id or FOCUS_ID); the suggestion or `focusMin` when not set. */
  lengths: Record<string, number>;
  /** The default length of "Focus now": the last length started, or 25. */
  focusMin: number;
  /** A short line that replaces the key hints for a moment, after an action. */
  note: string | null;
  /** True while the first answer has not come back yet. */
  loading: boolean;
  character: CharacterName;
  /** No input for a while: the character dozes off (its animation keeps playing on the Bar at no cost). */
  asleep: boolean;
  /** A one-shot animation to play before the character goes back to its mood: "snip" or "cheer". */
  shot: Mood | null;
  /** With failure "moved": the new listener host, shown so the user can tell whether to trust it. */
  host?: string;
}

/**
 * The list the wheel scrolls: the suggested next block first, then asks, then held items, then "Focus now". With
 * `connect` (demo mode), a last row that pairs the app with the user's own agents.
 */
export function entriesOf(debrief: Debrief | null, connect = false): Entry[] {
  if (!debrief) return [];
  const entries: Entry[] = [];
  if (debrief.next) entries.push({ kind: "next", next: debrief.next });
  for (const item of debrief.items) entries.push({ kind: "item", item });
  entries.push({ kind: "focus" });
  if (connect) entries.push({ kind: "connect" });
  return entries;
}

export function keyOf(entry: Entry): string {
  if (entry.kind === "connect") return "connect";
  return entry.kind === "next" ? entry.next.id : entry.kind === "focus" ? FOCUS_ID : entry.item.id;
}

/** The minutes a block row would start with: the length chosen with OK, else the agent's or the default. */
export function lengthOf(m: Model, entry: Entry): number {
  const chosen = m.lengths[keyOf(entry)];
  if (chosen) return chosen;
  return entry.kind === "next" ? entry.next.minutes : m.focusMin;
}

/** The length after `current` in the cycle of LENGTHS, which also holds `suggested` (an agent's own length). */
export function nextLength(current: number, suggested: number): number {
  const cycle = LENGTHS.indexOf(suggested) >= 0 ? LENGTHS.slice() : LENGTHS.concat([suggested]).sort((a, b) => a - b);
  for (const n of cycle) if (n > current) return n;
  return cycle[0]!;
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

/** "45 min", "1h 15m", "2h". */
export function minutes(total: number): string {
  if (total < 60) return `${total} min`;
  const rest = total % 60;
  return rest ? `${Math.floor(total / 60)}h ${rest}m` : `${total / 60}h`;
}

/** A count that stays narrow: 12, 451, 9999, then 12k. */
function count(n: number): string {
  return n < 10000 ? String(n) : `${Math.floor(n / 1000)}k`;
}

function ago(at: number): string {
  if (!at) return "";
  const min = Math.max(0, Math.round((Date.now() / 1000 - at) / 60));
  if (min < 1) return "just now";
  if (min < 60) return `${min} min ago`;
  return `${Math.round(min / 60)} h ago`;
}

export function asksOf(debrief: Debrief | null): number {
  let n = 0;
  if (debrief) for (const item of debrief.items) if (item.kind === "ask") n++;
  return n;
}

/** Nothing waits: the list holds only "Focus now". */
export function isClear(m: Model): boolean {
  // The Connect row (demo only) doesn't count as something waiting, but while it is selected its own card shows.
  const rest = m.entries.filter((e) => e.kind !== "connect");
  return !!m.debrief && rest.length === 1 && rest[0]!.kind === "focus" && m.entries[m.selected]?.kind !== "connect";
}

/** The note after an answer. The choice and the agent are private, so a public back only says that it went. */
export function sentNote(item: Item, picked: number, backPrivate: boolean): string {
  return backPrivate ? `Sent "${item.choices[picked]}" to ${item.agent}` : "Answer sent";
}

/** The channel a held item was bound for; the plugin's own "debrief" channel (busybar_post notes) says nothing. */
export function channelOf(item: Item): string {
  return item.channel === "debrief" ? "" : item.channel;
}

/** Whether Start may send the selected answer: only when the choices are on screen, never on a public back. */
export function canAnswer(m: Model, entry: Entry | undefined): boolean {
  return !!entry && entry.kind === "item" && entry.item.kind === "ask" && m.backPrivate;
}

type Display = "front" | "back";

function text(id: string, value: string, font: Font, x: number, y: number, color: string, display: Display, extra?: Record<string, unknown>): Element {
  return { id, type: "text", text: value, font, x, y, align: "top_left", color, display, ...extra };
}

function rect(id: string, x: number, y: number, w: number, h: number, color: string, display: Display = "back"): Element {
  return { id, type: "rectangle", x, y, width: w, height: h, fill: "solid", fill_colors: [color], border_width: 0, display };
}

/** What the character is doing, apart from one-shots. */
export function moodOf(m: Model): Mood {
  if (!m.loading && !m.debrief) return "sleep";
  if (asksOf(m.debrief) > 0) return "alert";
  return m.asleep ? "sleep" : "idle";
}

/**
 * The character: one animation element, played by the firmware, so it moves without requests or heap. A one-shot
 * replaces the loop until main.ts puts the mood back once it has played. (`await_previous_end` can't chain them: a
 * looping range never ends, so whatever waits for it never starts.)
 */
export function character(m: Model, id: string, display: Display, mood: Mood, x: number, y: number): Element {
  const base = { id, type: "animation", path: animationOf(m.character, display), x, y, display };
  return m.shot ? { ...base, section: m.shot, loop: false } : { ...base, section: mood, loop: true };
}

// ---- Front: 72x16, public. The character on the left, two lines from x 19: bold key value, small detail. ----

const FX = 19;
const FW = 72 - FX;

/** Front, public: today's focus ledger and the character. Counts and fixed words only, never text. */
export function front(m: Model): Element[] {
  const els: Element[] = [character(m, "f_char", "front", moodOf(m), 0, 0)];
  /** Line two takes the first option that fits beside the character. */
  const lines = (one: string, color: string, ...two: string[]) => {
    els.push(text("f_l1", one, "bold", FX, -1, color, "front"));
    const fits = two.find((t) => width(t, "small") <= FW) ?? clip(two[two.length - 1]!, "small", FW);
    els.push(text("f_l2", fits, "small", FX, 8, FRONT.dim, "front"));
  };
  if (m.loading) {
    lines("-- held", FRONT.text, "-- blocks");
    return els;
  }
  if (!m.debrief) {
    lines(m.failure === "unauthorized" ? "Token?" : m.failure === "moved" ? "Pair?" : "Offline", FRONT.warn, "see back");
    return els;
  }
  const l = m.debrief.ledger;
  const asks = asksOf(m.debrief);
  const blocks = plural(l.blocks, "block");
  const focus = minutes(l.focusMin);
  const held = `${count(l.held)} held`;
  if (asks > 0) lines(plural(asks, "ask"), FRONT.ask, `${held}, ${blocks}`, `${held} today`, held);
  else if (isClear(m)) lines("All clear", FRONT.good, `${blocks}, ${focus}`, `${focus} today`, focus);
  else lines(held, FRONT.text, `${blocks}, ${focus}`, `${blocks} today`, blocks);
  // The public "now working on" label takes line two while no ask waits (asks outrank it).
  const label = labelLine(m.debrief.label, asks);
  if (label) els.splice(els.findIndex((e) => e.id === "f_l2"), 1, label);
  // Stale data: a small amber corner, without hiding what was last known.
  if (m.failure) els.push(rect("f_off", 70, 0, 2, 2, FRONT.warn, "front"));
  return els;
}

/** The label's colour, which also tells it apart from the counts. */
export const LABEL_COLOR = "#8FD3FFFF";

/**
 * Front, public: the "now working on" label in place of line two. It is the one agent-provided string the front may
 * draw: the plugin's busybar_label marks it public. Waiting asks outrank it. Wider than the space beside the
 * character, it scrolls there (the firmware animates it). Same id as the line it replaces, so it swaps in place.
 */
export function labelLine(label: string | null | undefined, asks: number): Element | null {
  if (!label || asks > 0) return null;
  const scroll = width(label, "small") > FW ? { width: FW, scroll_rate: 1200, scroll_start_delay: 1500, scroll_repeat_delay: 2500 } : {};
  return text("f_l2", label, "small", FX, 8, LABEL_COLOR, "front", scroll);
}

// ---- Back: 160x80, 16 grays. The status icons take the whole right column, so content stays left of x 146. ----

const RIGHT = 143;
const BODY_W = 140;
const HINT_Y = 70;

function caption(m: Model, els: Element[]): void {
  const d = m.debrief;
  let cap = "DEBRIEF";
  if (d) cap = d.block && d.block.minutes > 0 ? `AFTER ${d.block.minutes} MIN FOCUS` : "TODAY";
  if (m.demo) cap = `DEMO: ${cap}`;
  els.push(text("b_cap", cap, "small", 2, 0, BACK.dim, "back"));
  if (m.entries.length > 1) {
    els.push(text("b_pos", `${m.selected + 1}/${m.entries.length}`, "small", RIGHT, 0, BACK.dim, "back", { align: "top_right" }));
  }
}

/** Key hints along the bottom: each key in white, its action in gray. A note replaces them for a moment. */
function hints(m: Model, pairs: [string, string][], els: Element[]): void {
  if (m.note) {
    els.push(text("b_h0", clip(m.note, "small", RIGHT - 2), "small", 2, HINT_Y, BACK.text, "back"));
    return;
  }
  // Pairs sit apart by about twice the gap inside a pair, tightened when three pairs would reach the status column.
  let used = 0;
  for (const [key, action] of pairs) used += width(key, "small") + 3 + width(action, "small");
  const gap = Math.max(4, Math.min(8, Math.floor((RIGHT - 2 - used) / Math.max(1, pairs.length - 1))));
  let x = 2;
  pairs.forEach(([key, action], i) => {
    els.push(text(`b_h${i * 2}`, key, "small", x, HINT_Y, BACK.text, "back"));
    x += width(key, "small") + 3;
    els.push(text(`b_h${i * 2 + 1}`, action, "small", x, HINT_Y, BACK.faint, "back"));
    x += width(action, "small") + gap;
  });
}

/** The wheel's answer: a thumb that moves on every step, beside the status column. */
function scrollbar(m: Model, els: Element[]): void {
  const n = m.entries.length;
  if (n < 2) return;
  const top = 12;
  const track = 56;
  const h = Math.max(4, Math.round(track / n));
  const y = top + Math.round(((track - h) * m.selected) / (n - 1));
  // The track sits above and below the thumb, never under it: overlapping elements lose their order on redraw.
  if (y > top) els.push(rect("b_trk0", 144, top, 2, y - top, BACK.track));
  els.push(rect("b_thm", 144, y, 2, h, BACK.text));
  if (y + h < top + track) els.push(rect("b_trk1", 144, y + h, 2, top + track - y - h, BACK.track));
}

/** Up to `lines` lines of large text; the last line scrolls slowly when the rest doesn't fit. */
function body(value: string, lines: number, els: Element[]): void {
  wrap(value, "large", BODY_W, lines).forEach((part, i) => {
    const scroll =
      width(part, "large") > BODY_W ? { width: BODY_W, scroll_rate: 1200, scroll_start_delay: 1500, scroll_repeat_delay: 2500 } : {};
    els.push(text(`b_t${i}`, part, "large", 2, 25 + i * 13, BACK.text, "back", scroll));
  });
}

/** Icon, who and where/when: the card's first line. */
function who(icon: string, name: string, meta: string, els: Element[]): void {
  els.push({ id: "b_icon", type: "xpmbitmap", data: icon, x: 2, y: 13, display: "back" });
  els.push(text("b_who", name, "bold", 16, 10, BACK.text, "back"));
  if (meta) {
    const x = 16 + width(name, "bold") + 6;
    els.push(text("b_meta", clip(meta.toUpperCase(), "small", RIGHT - x), "small", x, 12, BACK.faint, "back"));
  }
}

/** A pill: an outline around a label, for the selected choice or a block's length. No fill under text. */
function pill(label: string, x: number, els: Element[]): number {
  const w = width(label, "small") + 11;
  els.push({ id: "b_pill", type: "rectangle", x, y: 54, width: w, height: 12, radius: 3, fill: "none", border_width: 1, border_color: BACK.text, display: "back" });
  return w;
}

/**
 * An ask's choices: the selected one outlined, the others gray. When they don't all fit, the row scrolls so the
 * selected one is always drawn, with where it is ("3/4") at the right: Start never sends a choice that isn't on screen.
 */
function choices(item: Item, chosen: number, els: Element[]): void {
  const labels = item.choices.map((choice) => clip(choice, "small", 60));
  const ws = labels.map((label) => width(label, "small") + 11);
  const fits = (first: number, last: number, right: number): boolean => {
    let x = 1;
    for (let i = first; i <= last; i++) x += ws[i]! + 2;
    return x - 2 <= right;
  };
  let first = 0;
  let last = labels.length - 1;
  if (!fits(first, last, RIGHT)) {
    const count = `${chosen + 1}/${labels.length}`;
    const countX = RIGHT - width(count, "small");
    els.push(text("b_cn", count, "small", countX, 55, BACK.faint, "back"));
    while (first < chosen && !fits(first, chosen, countX - 4)) first++;
    last = chosen;
    while (last + 1 < labels.length && fits(first, last + 1, countX - 4)) last++;
  }
  let x = 1;
  for (let i = first; i <= last; i++) {
    if (i === chosen) pill(labels[i]!, x, els);
    els.push(text(`b_c${i}`, labels[i]!, "small", x + 6, 55, i === chosen ? BACK.text : BACK.dim, "back"));
    x += ws[i]! + 2;
  }
}

/** A block's length, outlined because OK changes it, and what it starts with. */
function length(min: number, els: Element[]): void {
  const label = `${min} MIN`;
  const w = pill(label, 1, els);
  els.push(text("b_c0", label, "small", 7, 55, BACK.text, "back"));
  els.push(text("b_c1", "WITH YOUR BUSY LOOK", "small", w + 5, 55, BACK.faint, "back"));
}

function hidden(els: Element[]): void {
  els.push(text("b_hide", "DETAILS HIDDEN: PUBLIC SCREEN", "small", 2, 56, BACK.faint, "back"));
}

/** Back: the debrief, one card at a time. Full text when private, kinds and counts when public. */
export function back(m: Model): Element[] {
  const els: Element[] = [];
  caption(m, els);

  if (m.loading) {
    // A skeleton of a card, so nothing jumps when the answer arrives.
    els.push(rect("b_s0", 2, 13, 10, 9, BACK.track));
    els.push(rect("b_s1", 16, 14, 40, 7, BACK.track));
    els.push(rect("b_s2", 2, 28, 120, 8, BACK.track));
    els.push(rect("b_s3", 2, 41, 76, 8, BACK.track));
    els.push(text("b_h0", "ASKING YOUR AGENTS...", "small", 2, HINT_Y, BACK.dim, "back"));
    return els;
  }

  if (!m.debrief) {
    els.push(character(m, "b_char", "back", "sleep", 4, 16));
    const title = m.failure === "unauthorized" ? "Token refused" : m.failure === "moved" ? "New address" : "Offline";
    els.push(text("b_t0", title, "large", 42, 16, BACK.text, "back"));
    if (m.failure === "moved") {
      // The token is not sent to a new address until the user, at the Bar, trusts it or pairs again (#151).
      els.push(text("b_t1", clip(m.host ?? "", "small", RIGHT - 42), "small", 42, 33, BACK.dim, "back"));
      els.push(text("b_t2", "OK trusts it, Back pairs.", "small", 42, 42, BACK.dim, "back"));
      hints(m, [["START", `FOCUS ${m.focusMin} MIN`], ["OK", "TRUST"]], els);
      return els;
    }
    els.push(text("b_t1", "Check the settings, or", "small", 42, 33, BACK.dim, "back"));
    els.push(text("b_t2", "press Back to pair again.", "small", 42, 42, BACK.dim, "back"));
    hints(m, [["START", `FOCUS ${m.focusMin} MIN`], ["OK", "TRY NOW"]], els);
    return els;
  }

  const entry = m.entries[m.selected];
  if (!entry) return els;

  if (isClear(m)) {
    // Nothing waits: the character cheers, and Focus now is the one thing left to do.
    const l = m.debrief.ledger;
    els.push(character(m, "b_char", "back", moodOf(m), 4, 16));
    els.push({ id: "b_icon", type: "xpmbitmap", data: ICON_DONE, x: 42, y: 20, display: "back" });
    els.push(text("b_t0", "All clear", "large", 55, 16, BACK.text, "back"));
    els.push(text("b_t1", `${plural(l.blocks, "block")}, ${minutes(l.focusMin)} today`.toUpperCase(), "small", 42, 34, BACK.dim, "back"));
    els.push(text("b_t2", `NEXT: ${lengthOf(m, entry)} MIN FOCUS`, "small", 42, 45, BACK.faint, "back"));
    hints(m, [["START", "FOCUS"], ["OK", "LENGTH"], ["BACK", "QUIT"]], els);
    return els;
  }

  scrollbar(m, els);
  if (entry.kind === "focus") {
    who(ICON_NEXT, "Focus now", "", els);
    body("Start a focus block on the Bar", 2, els);
    length(lengthOf(m, entry), els);
    hints(m, [["START", "FOCUS"], ["OK", "LENGTH"], ["BACK", "QUIT"]], els);
    return els;
  }

  if (entry.kind === "connect") {
    who(ICON_NEXT, "Connect", "your own agents", els);
    body("Pair this Bar with your OpenClaw agents", 2, els);
    els.push(text("b_c1", "A CODE, NO TYPING", "small", 2, 56, BACK.faint, "back"));
    hints(m, [["START", "GET A CODE"], ["BACK", "QUIT"]], els);
    return els;
  }

  if (entry.kind === "next") {
    const n = entry.next;
    who(ICON_NEXT, "Next block", m.backPrivate && n.agent ? `from ${n.agent}` : "", els);
    body(m.backPrivate ? n.title : "A focus block is ready", 2, els);
    length(lengthOf(m, entry), els);
    hints(m, [["START", "FOCUS"], ["OK", "LENGTH"], ["BACK", "SKIP"]], els);
    return els;
  }

  const item = entry.item;
  if (item.kind === "ask") {
    who(ICON_ASK, m.backPrivate ? item.agent : "Question", m.backPrivate ? "asks you" : "", els);
    if (canAnswer(m, entry)) {
      body(item.text, 2, els);
      choices(item, m.choices[item.id] ?? 0, els);
      hints(m, [["OK", "CHANGE"], ["START", "SEND"], ["BACK", "SKIP"]], els);
    } else {
      // On a public back the choices are hidden, so an ask can only be dismissed: never send what you can't see.
      body("Question waiting", 2, els);
      hidden(els);
      hints(m, [["BACK", "DISMISS"]], els);
    }
    return els;
  }

  const channel = channelOf(item);
  // Not sent yet says so instead of the age: dismissing it hides the card, the plugin still sends it (#115).
  const when = channel && !item.released ? "not sent yet" : ago(item.at);
  // A public back names the kind and the time only: the agent and the channel are private.
  if (m.backPrivate) who(ICON_HELD, item.agent, [channel ? `to ${channel}` : "", when].filter((s) => s).join(", "), els);
  else who(ICON_HELD, "Held", when, els);
  if (m.backPrivate) body(item.text, 3, els);
  else {
    body("Held message", 2, els);
    hidden(els);
  }
  hints(m, [["BACK", "DISMISS"]], els);
  return els;
}
