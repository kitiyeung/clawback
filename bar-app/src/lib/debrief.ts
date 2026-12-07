// The debrief document, as docs/contract.md defines it, and a defensive reader for it.
// Everything that may be drawn is cut to printable ASCII and bounded lengths here, so the views never see more.

export type BarState = "free" | "busy" | "custom" | "on_call" | "unknown";

export interface Block {
  title: string;
  minutes: number;
  held: number;
  asks: number;
  endedAt: number;
}

export interface Ledger {
  blocks: number;
  held: number;
  focusMin: number;
}

export interface Item {
  id: string;
  kind: "ask" | "held";
  agent: string;
  text: string;
  choices: string[];
  channel: string;
  at: number;
  /** A held message already sent where it was headed (contract: optional `released`, plugin 0.2.0+). */
  released: boolean;
}

export interface Next {
  id: string;
  title: string;
  minutes: number;
  agent: string;
}

export interface Debrief {
  state: BarState;
  block: Block | null;
  ledger: Ledger;
  items: Item[];
  next: Next | null;
  /** The public "now working on" label, "" when none. The only agent-provided text the front may draw. */
  label: string;
  pollS: number;
}

/** Longest label the front draws (docs/contract.md). */
export const LABEL_MAX = 24;

const MAX_ITEMS = 20;
const STATES: readonly BarState[] = ["free", "busy", "custom", "on_call", "unknown"];

/** Printable ASCII only (the Bar's fonts have nothing else), whitespace folded, cut to `max`. */
export function ascii(value: unknown, max: number): string {
  if (typeof value !== "string") return "";
  let out = "";
  let space = false;
  for (let i = 0; i < value.length && out.length < max; i++) {
    const ch = value.charAt(i);
    if (ch <= " ") {
      space = out.length > 0;
      continue;
    }
    if (space) {
      out += " ";
      space = false;
      if (out.length >= max) break;
    }
    out += ch <= "~" ? ch : "?";
  }
  return out;
}

function int(value: unknown, min: number, max: number, fallback: number): number {
  return typeof value === "number" && isFinite(value) ? Math.min(max, Math.max(min, Math.round(value))) : fallback;
}

function obj(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function readItem(raw: unknown): Item | null {
  const o = obj(raw);
  if (!o) return null;
  const id = ascii(o.id, 32);
  const kind = o.kind === "ask" || o.kind === "held" ? o.kind : null;
  if (!id || !kind) return null;
  const choices = kind === "ask" && Array.isArray(o.choices) ? o.choices.slice(0, 4).map((c) => ascii(c, 16)).filter((c) => c) : [];
  if (kind === "ask" && choices.length < 2) return null;
  return {
    id,
    kind,
    agent: ascii(o.agent, 16) || "agent",
    text: ascii(o.text, 120) || "(no text)",
    choices,
    channel: ascii(o.channel, 16),
    at: int(o.at, 0, 4102444800, 0),
    released: kind === "held" && o.released === true,
  };
}

/** Reads a debrief document, or throws when it is not one. Unknown fields are ignored. */
export function readDebrief(raw: unknown): Debrief {
  const o = obj(raw);
  if (!o || o.v !== 1) throw new Error("not a v1 debrief");
  const b = obj(o.block);
  const l = obj(o.ledger);
  const n = obj(o.next);
  const items: Item[] = [];
  if (Array.isArray(o.items)) {
    for (let i = 0; i < o.items.length && items.length < MAX_ITEMS; i++) {
      const item = readItem(o.items[i]);
      if (item) items.push(item);
    }
  }
  const nextId = n ? ascii(n.id, 32) : "";
  return {
    state: STATES.indexOf(o.state as BarState) >= 0 ? (o.state as BarState) : "unknown",
    block: b
      ? {
          title: ascii(b.title, 40),
          minutes: int(b.minutes, 0, 1440, 0),
          held: int(b.held, 0, 9999, 0),
          asks: int(b.asks, 0, 9999, 0),
          endedAt: int(b.ended_at, 0, 4102444800, 0),
        }
      : null,
    ledger: {
      blocks: int(l?.blocks, 0, 999, 0),
      held: int(l?.held, 0, 99999, 0),
      focusMin: int(l?.focus_min, 0, 1440, 0),
    },
    items,
    next:
      n && nextId
        ? { id: nextId, title: ascii(n.title, 40) || "Focus", minutes: int(n.minutes, 5, 180, 25), agent: ascii(n.agent, 16) }
        : null,
    label: ascii(o.label, LABEL_MAX),
    pollS: int(o.poll_s, 10, 600, 30),
  };
}
