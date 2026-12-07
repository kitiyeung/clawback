// What the plugin remembers: held messages, open questions, the suggested next block, and today's ledger.
// Kept in one small JSON file in the plugin's state folder, so a gateway restart loses nothing.
import { readFile, writeFile, rename, mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import type { BarState } from "./bar.js";
import { LEVELS, MATCHES, type Rule, type RuleLevel, type RuleMatch } from "./rules.js";

export interface Held {
  id: string;
  kind: "held";
  agent: string;
  channel: string;
  to: string;
  accountId?: string;
  threadId?: string | number;
  replyToId?: string | number;
  sessionKey?: string;
  text: string;
  /** Attachments (OpenClaw's metadata.mediaUrls), sent with the text on release. */
  media?: string[];
  /** Attachments already sent one by one, so a retry doesn't send them twice. */
  mediaSent?: number;
  /** The channel can't send attachments: never released, the user opens it on the phone. */
  phone?: boolean;
  at: number;
  /** Sent where it was headed after the block. */
  released: boolean;
  /** Failed release attempts so far, and when the last one ran (Unix seconds). */
  attempts?: number;
  lastTry?: number;
  /** Dismissed on the Bar before it was sent: hidden from the debrief, still delivered, then removed. */
  dismissed?: boolean;
}

export interface Ask {
  id: string;
  kind: "ask";
  agent: string;
  agentId?: string;
  sessionKey?: string;
  text: string;
  choices: string[];
  at: number;
  /** Asked over HTTP by a script, not by an agent session: the answer waits to be fetched. */
  external?: boolean;
}

/** What became of an ask, kept for a while so a script can fetch it. */
export interface Outcome {
  id: string;
  /** Index of the picked choice, or -1 when the user dismissed the question. */
  choice: number;
  answer: string | null;
  at: number;
}

export interface Suggestion {
  id: string;
  title: string;
  minutes: number;
  agent: string;
  at: number;
}

/** A short public "now working on" line for the Bar's front screen, set with busybar_label. */
export interface Label {
  text: string;
  /** Who set it (the agent's id). */
  agent: string;
  at: number;
  /** Unix seconds after which it is gone; null: until cleared or the day ends. */
  until: number | null;
}

/** Longest public label, in characters: the front scrolls anything past about 15. */
export const LABEL_MAX = 24;

export interface BlockRecord {
  title: string;
  state: BarState;
  startedAt: number;
  endedAt: number | null;
  held: number;
  asks: number;
  /** Last time the Bar was read in focus during this block (Unix seconds). */
  lastSeen?: number;
}

export interface Ledger {
  day: string;
  blocks: number;
  held: number;
  focusMin: number;
}

interface Data {
  seq: number;
  held: Held[];
  asks: Ask[];
  next: Suggestion | null;
  /** Title the user accepted from the Bar, used for the block that starts next. */
  acceptedTitle: string | null;
  block: BlockRecord | null;
  ledger: Ledger;
  /** Past days with focus, oldest first, at most MAX_DAYS: for the streak and the week. */
  days: DayRecord[];
  /** Break-through rules the main agent recorded for the user (busybar_rules), on top of the config. */
  rules: Rule[];
  outcomes: Outcome[];
  /** The public "now working on" label, or null. */
  label: Label | null;
}

export interface DayRecord {
  day: string;
  blocks: number;
  focusMin: number;
}

/** Focus stats over the kept days: consecutive days with a block, and the last 7 days including today. */
export interface Stats {
  streakDays: number;
  weekMin: number;
  weekBlocks: number;
}

const MAX_HELD = 100;
/** Open asks kept at once. Past this a new ask is refused, never an old one dropped: its asker is still waiting. */
export const MAX_ASKS = 20;
/** Items in the debrief, and how many of them are kept for held messages when there are some (asks get the rest). */
const MAX_ITEMS = 20;
const HELD_ROOM = 10;
const MAX_DAYS = 60;
const MAX_RULES = 50;

/** "2026-11-24" moved by n calendar days. Day keys are calendar dates, so UTC arithmetic is exact. */
export function addDays(day: string, n: number): string {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(Date.UTC(y!, m! - 1, d! + n)).toISOString().slice(0, 10);
}

/** Pure: stats from past days and today's ledger. The streak counts today once it has a block, else from yesterday. */
export function stats(days: DayRecord[], ledger: Ledger): Stats {
  const all = [...days, { day: ledger.day, blocks: ledger.blocks, focusMin: ledger.focusMin }];
  const focused = new Set(all.filter((d) => d.blocks > 0).map((d) => d.day));
  let day = ledger.blocks > 0 ? ledger.day : addDays(ledger.day, -1);
  let streakDays = 0;
  while (focused.has(day)) {
    streakDays += 1;
    day = addDays(day, -1);
  }
  const from = addDays(ledger.day, -6);
  const week = all.filter((d) => d.day >= from && d.day <= ledger.day);
  return { streakDays, weekMin: week.reduce((s, d) => s + d.focusMin, 0), weekBlocks: week.reduce((s, d) => s + d.blocks, 0) };
}
const MAX_OUTCOMES = 50;
/** state.json is written at most this often; flush() (shutdown) writes what is pending. */
const SAVE_EVERY_MS = 1000;

const now = () => Math.round(Date.now() / 1000);

/** Blocks shorter than this, with nothing held or asked during them, were cancelled, not worked: they don't count. */
export const MIN_BLOCK_S = 60;

/**
 * The calendar day (YYYY-MM-DD) in `timeZone` (an IANA name such as "Europe/Berlin"), or in the gateway's own zone
 * when empty. The ledger rolls over at midnight of this zone, so it matches the user's day even when the gateway
 * runs elsewhere (a server in UTC, a container).
 */
export function today(d = new Date(), timeZone = ""): string {
  if (timeZone) {
    // en-CA formats as YYYY-MM-DD.
    return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
  }
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** "10:25" in `timeZone`, or the gateway's own zone when empty. */
export function clockTime(d: Date, timeZone = ""): string {
  if (timeZone) return new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(d);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function empty(timeZone = ""): Data {
  return { seq: 0, held: [], asks: [], next: null, acceptedTitle: null, block: null, ledger: { day: today(new Date(), timeZone), blocks: 0, held: 0, focusMin: 0 }, days: [], outcomes: [], rules: [], label: null };
}

const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);
const nonNeg = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.round(v) : 0);

/** Keeps what a state file says only where it has the right shape, so a hand-edited or truncated file can't crash. */
function sanitize(raw: unknown, timeZone: string): Data {
  const base = empty(timeZone);
  if (!isObj(raw)) return base;
  const ledger = isObj(raw.ledger) && typeof raw.ledger.day === "string" ? raw.ledger : null;
  const held = Array.isArray(raw.held)
    ? (raw.held
        .filter((h) => isObj(h) && typeof h.id === "string" && typeof h.text === "string" && typeof h.channel === "string")
        .map((h) => {
          const { media, ...rest } = h as Record<string, unknown>;
          const urls = Array.isArray(media) ? media.filter((m): m is string => typeof m === "string" && m !== "") : [];
          return urls.length ? { ...rest, media: urls } : rest;
        }) as unknown as Held[])
    : [];
  const asks = Array.isArray(raw.asks) ? (raw.asks.filter((a) => isObj(a) && typeof a.id === "string" && Array.isArray(a.choices)) as unknown as Ask[]) : [];
  const next = isObj(raw.next) && typeof raw.next.id === "string" ? (raw.next as unknown as Suggestion) : null;
  const rules = Array.isArray(raw.rules)
    ? (raw.rules.filter((r) => isObj(r) && typeof r.id === "string" && typeof r.value === "string" && LEVELS.includes(r.level as RuleLevel) && MATCHES.includes(r.match as RuleMatch)) as unknown as Rule[])
    : [];
  // Ids stay unique even if the counter was lost: it never goes below the highest id in the file.
  const ids = [...held, ...asks, ...rules, ...(next ? [next] : [])].map((x) => Number(x.id.slice(1)) || 0);
  return {
    seq: Math.max(nonNeg(raw.seq), ...ids),
    held,
    asks,
    next,
    acceptedTitle: typeof raw.acceptedTitle === "string" ? raw.acceptedTitle : null,
    block: isObj(raw.block) && typeof raw.block.startedAt === "number" ? (raw.block as unknown as BlockRecord) : null,
    ledger: ledger ? { day: ledger.day as string, blocks: nonNeg(ledger.blocks), held: nonNeg(ledger.held), focusMin: nonNeg(ledger.focusMin) } : base.ledger,
    days: Array.isArray(raw.days) ? (raw.days.filter((d) => isObj(d) && typeof d.day === "string").map((d) => ({ day: d.day as string, blocks: nonNeg(d.blocks), focusMin: nonNeg(d.focusMin) })) as DayRecord[]) : [],
    rules,
    outcomes: Array.isArray(raw.outcomes)
      ? (raw.outcomes.filter((o) => isObj(o) && typeof o.id === "string" && typeof o.choice === "number").slice(0, MAX_OUTCOMES) as unknown as Outcome[])
      : [],
    label:
      isObj(raw.label) && typeof raw.label.text === "string" && ascii(raw.label.text, LABEL_MAX)
        ? {
            text: ascii(raw.label.text, LABEL_MAX),
            agent: typeof raw.label.agent === "string" ? raw.label.agent : "agent",
            at: nonNeg(raw.label.at),
            until: typeof raw.label.until === "number" ? nonNeg(raw.label.until) : null,
          }
        : null,
  };
}

/** Letters and punctuation that NFKD leaves alone but that have an obvious ASCII spelling. */
const SPELL: Record<string, string> = {
  "‘": "'", "’": "'", "‚": "'", "‛": "'", "“": '"', "”": '"', "„": '"', "‟": '"',
  "‐": "-", "‑": "-", "‒": "-", "–": "-", "—": "-", "―": "-", "−": "-",
  "ß": "ss", "ẞ": "SS", "æ": "ae", "Æ": "AE", "œ": "oe", "Œ": "OE",
  "ø": "o", "Ø": "O", "ł": "l", "Ł": "L", "đ": "d", "Đ": "D", "ð": "d", "Ð": "D",
  "þ": "th", "Þ": "Th", "ı": "i",
};

/**
 * Printable ASCII, whitespace folded, cut: what the Bar's fonts can draw. Accents are dropped ("Später" -> "Spater")
 * and compatibility forms spelled out ("…" -> "..."); anything still outside ASCII becomes one "?" per character.
 */
export function ascii(value: string, max: number): string {
  const folded = value
    .replace(/[^\x00-\x7f]/g, (c) => SPELL[c] ?? c)
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[^\x20-\x7e]/gu, "?");
  return folded.length <= max ? folded : `${folded.slice(0, max - 1)}~`;
}

/** How much of a choice the Bar shows: the debrief cuts each one to this (16). */
const CHOICE_SHOWN = 16;

/**
 * Why these choices can't be told apart on the Bar, or null if they can: a choice that shows as nothing or only "?"
 * (the Bar draws ASCII only), or two choices that show the same.
 */
export function choiceProblem(choices: readonly string[]): string | null {
  const shown = choices.map((c) => ascii(c, CHOICE_SHOWN));
  for (let i = 0; i < choices.length; i++) {
    const s = shown[i]!;
    if (!/[^?\s]/.test(s) && s !== choices[i]!.trim()) {
      return `Choice "${choices[i]}" can't be shown on the Bar, which draws only ASCII. Use Latin letters or digits.`;
    }
    const j = shown.indexOf(s);
    if (j < i) return `Choices "${choices[j]}" and "${choices[i]}" both show as "${s}" on the Bar. Make them differ in ASCII.`;
  }
  return null;
}

export class Store {
  private data: Data;
  private saving: Promise<void> = Promise.resolve();
  /** A coalesced write waiting to run, and when (performance.now()) the last write ran. */
  private pending: ReturnType<typeof setTimeout> | null = null;
  private lastWrite = -Infinity;

  /** `timeZone`: IANA zone for the ledger's day, empty for the gateway's own. */
  constructor(
    private file: string | null,
    private timeZone = "",
  ) {
    this.data = empty(timeZone);
  }

  private day(): string {
    return today(new Date(), this.timeZone);
  }

  /** Sets where the state is kept; call load() after. */
  open(file: string): void {
    this.file = file;
  }

  async load(): Promise<void> {
    if (!this.file) return;
    try {
      this.data = sanitize(JSON.parse(await readFile(this.file, "utf8")), this.timeZone);
    } catch {
      this.data = empty(this.timeZone);
    }
    this.rollDay();
  }

  /**
   * Writes the state soon. Writes are coalesced, at most one per SAVE_EVERY_MS, so a burst of authorized POSTs costs
   * one write, not one each. flush() writes anything pending right away.
   */
  private save(): void {
    if (!this.file || this.pending !== null) return;
    const wait = this.lastWrite + SAVE_EVERY_MS - performance.now();
    if (wait <= 0) return this.write();
    this.pending = setTimeout(() => {
      this.pending = null;
      this.write();
    }, wait);
    this.pending.unref?.();
  }

  private write(): void {
    if (!this.file) return;
    this.lastWrite = performance.now();
    const file = this.file;
    const text = JSON.stringify(this.data);
    this.saving = this.saving
      .then(async () => {
        await mkdir(dirname(file), { recursive: true, mode: 0o700 });
        // Held messages are private: readable by the gateway's user only.
        await writeFile(`${file}.tmp`, text, { encoding: "utf8", mode: 0o600 });
        await rename(`${file}.tmp`, file);
      })
      .catch(() => undefined);
  }

  /** Writes anything pending now and waits for it (tests, shutdown). */
  flush(): Promise<void> {
    if (this.pending !== null) {
      clearTimeout(this.pending);
      this.pending = null;
      this.write();
    }
    return this.saving;
  }

  private id(prefix: string): string {
    this.data.seq += 1;
    return `${prefix}${this.data.seq}`;
  }

  /** A new day starts a new ledger and forgets what was already sent and seen. */
  private rollDay(): void {
    const day = this.day();
    // A day key that moves backwards (a time zone set further west, a clock set back) is not a new day: keep
    // today's ledger instead of wiping it, and roll over when the calendar really moves on.
    if (this.data.ledger.day >= day) return;
    const old = this.data.ledger;
    if (old.blocks > 0 && old.day < day) {
      this.data.days = [...this.data.days.filter((d) => d.day !== old.day), { day: old.day, blocks: old.blocks, focusMin: old.focusMin }].slice(-MAX_DAYS);
    }
    this.data.ledger = { day, blocks: 0, held: 0, focusMin: 0 };
    this.data.held = this.data.held.filter((h) => !h.released);
    // Yesterday's "now working on" is stale: a public sign must not claim work that is over.
    this.data.label = null;
    this.save();
  }

  /** Streak and week, as of now. */
  get stats(): Stats {
    return stats(this.data.days, this.ledger);
  }

  get ledger(): Ledger {
    this.rollDay();
    return this.data.ledger;
  }

  /** Rules recorded through busybar_rules, oldest first. */
  get rules(): readonly Rule[] {
    return this.data.rules;
  }

  /** Records a rule; the same level, match and value (any case) is not added twice. Null when the list is full. */
  addRule(rule: Omit<Rule, "id" | "at">): Rule | null {
    const value = rule.value.trim();
    const dup = this.data.rules.find((r) => r.level === rule.level && r.match === rule.match && r.value.toLowerCase() === value.toLowerCase());
    if (dup) return dup;
    if (this.data.rules.length >= MAX_RULES) return null;
    const added: Rule = { ...rule, value, id: this.id("r"), at: now() };
    if (!added.note) delete added.note;
    this.data.rules.push(added);
    this.save();
    return added;
  }

  removeRule(id: string): boolean {
    const before = this.data.rules.length;
    this.data.rules = this.data.rules.filter((r) => r.id !== id);
    if (this.data.rules.length === before) return false;
    this.save();
    return true;
  }

  /** The public label, or null when none is set or it has run out. */
  label(at = now()): Label | null {
    this.rollDay();
    const label = this.data.label;
    if (label && label.until !== null && at >= label.until) {
      this.data.label = null;
      this.save();
      return null;
    }
    return label;
  }

  /**
   * Sets the public label: printable ASCII, whitespace folded, at most LABEL_MAX characters. `minutes` makes it run
   * out by itself. Null when no letter or digit is left (any label is then cleared).
   */
  setLabel(text: string, agent: string, minutes?: number): Label | null {
    this.rollDay();
    const clean = ascii(text, LABEL_MAX);
    if (!/[A-Za-z0-9]/.test(clean)) {
      this.clearLabel();
      return null;
    }
    const at = now();
    this.data.label = { text: clean, agent, at, until: minutes ? at + Math.round(minutes * 60) : null };
    this.save();
    return this.data.label;
  }

  /** False when no label was set. */
  clearLabel(): boolean {
    if (!this.data.label) return false;
    this.data.label = null;
    this.save();
    return true;
  }

  get block(): BlockRecord | null {
    return this.data.block;
  }

  hold(item: Omit<Held, "id" | "kind" | "at" | "released">): Held {
    this.rollDay();
    const held: Held = { ...item, id: this.id("h"), kind: "held", at: now(), released: false };
    this.data.held.unshift(held);
    this.trimHeld();
    this.data.ledger.held += 1;
    if (this.data.block && this.data.block.endedAt === null) this.data.block.held += 1;
    this.save();
    return held;
  }

  /**
   * True when MAX_HELD messages are still waiting to be delivered. The caller then lets a new message through instead
   * of holding it, so trimming never has to drop one (#123).
   */
  get full(): boolean {
    return this.data.held.filter((h) => !h.released && h.channel !== "debrief").length >= MAX_HELD;
  }

  /**
   * Keeps at most MAX_HELD items. What was already sent (or is only a note) goes first, oldest first, so a busy day
   * of notes can't push out a message that still has to be delivered. Undelivered messages are never dropped: check
   * `full` before holding one.
   */
  private trimHeld(): void {
    const list = this.data.held;
    const drop = (which: (h: Held) => boolean) => {
      for (let i = list.length - 1; i >= 0 && list.length > MAX_HELD; i--) if (which(list[i]!)) list.splice(i, 1);
    };
    // Oldest first: messages already delivered, then debrief notes. Messages still to be delivered always stay.
    drop((h) => h.released && h.channel !== "debrief");
    drop((h) => h.channel === "debrief");
  }

  /** A note an agent leaves for the debrief, not addressed to any channel. */
  post(agent: string, text: string, sessionKey?: string): Held {
    const held = this.hold({ agent, channel: "debrief", to: "", text, sessionKey });
    held.released = true;
    this.save();
    return held;
  }

  /** Null when MAX_ASKS are already waiting: the asker is told, instead of an older ask vanishing unanswered. */
  ask(item: Omit<Ask, "id" | "kind" | "at">): Ask | null {
    if (this.data.asks.length >= MAX_ASKS) return null;
    const ask: Ask = { ...item, id: this.id("a"), kind: "ask", at: now() };
    this.data.asks.unshift(ask);
    if (this.data.block && this.data.block.endedAt === null) this.data.block.asks += 1;
    this.save();
    return ask;
  }

  suggest(title: string, minutes: number, agent: string): Suggestion {
    this.data.next = { id: this.id("n"), title, minutes, agent, at: now() };
    this.save();
    return this.data.next;
  }

  private remember(id: string, choice: number, answer: string | null): void {
    this.data.outcomes.unshift({ id, choice, answer, at: now() });
    if (this.data.outcomes.length > MAX_OUTCOMES) this.data.outcomes.length = MAX_OUTCOMES;
  }

  /**
   * Where an ask stands: still waiting, answered, dismissed, expired (an ask made here whose outcome has since been
   * pushed out of the ring), or null when the id was never an ask here.
   */
  outcome(id: string): { status: "waiting" } | { status: "answered"; choice: number; answer: string } | { status: "dismissed" } | { status: "expired" } | null {
    if (this.data.asks.some((a) => a.id === id)) return { status: "waiting" };
    const done = this.data.outcomes.find((o) => o.id === id);
    if (!done) {
      // Ask ids are "a" plus the counter, which never goes back: a lower number was issued here once.
      const n = /^a([1-9]\d*)$/.exec(id);
      return n && Number(n[1]) <= this.data.seq ? { status: "expired" } : null;
    }
    return done.choice < 0 || done.answer === null ? { status: "dismissed" } : { status: "answered", choice: done.choice, answer: done.answer };
  }

  /**
   * Removes a held item, an ask or the suggestion. A held message not sent yet is only hidden from the debrief and
   * still goes out. False when the id is unknown.
   */
  dismiss(id: string): boolean {
    if (this.data.next?.id === id) {
      this.data.next = null;
      this.save();
      return true;
    }
    if (this.data.asks.some((a) => a.id === id)) this.remember(id, -1, null);
    // Dismissing a message that has not gone out yet only hides it: it is still delivered, and removed once sent.
    const unsent = this.data.held.find((h) => h.id === id && !h.released && h.channel !== "debrief");
    if (unsent) {
      if (!unsent.dismissed) {
        unsent.dismissed = true;
        this.save();
      }
      return true;
    }
    const before = this.data.held.length + this.data.asks.length;
    this.data.held = this.data.held.filter((h) => h.id !== id);
    this.data.asks = this.data.asks.filter((a) => a.id !== id);
    const changed = this.data.held.length + this.data.asks.length !== before;
    if (changed) this.save();
    return changed;
  }

  /** Takes an ask out of the list and returns it with the picked choice, or null. */
  answer(id: string, choice: number): { ask: Ask; choice: string } | null {
    const ask = this.data.asks.find((a) => a.id === id);
    if (!ask || !Number.isInteger(choice) || choice < 0 || choice >= ask.choices.length) return null;
    this.data.asks = this.data.asks.filter((a) => a.id !== id);
    this.remember(id, choice, ask.choices[choice]!);
    this.save();
    return { ask, choice: ask.choices[choice]! };
  }

  /** The user accepted the suggestion on the Bar: its title names the block that follows. */
  acceptNext(id: string): boolean {
    if (this.data.next?.id !== id) return false;
    this.data.acceptedTitle = this.data.next.title;
    this.data.next = null;
    this.save();
    return true;
  }

  blockStarted(state: BarState, profileTitle: string): BlockRecord {
    this.rollDay();
    const title = this.data.acceptedTitle ?? profileTitle;
    this.data.acceptedTitle = null;
    this.data.block = { title, state, startedAt: now(), endedAt: null, held: 0, asks: 0 };
    this.save();
    return this.data.block;
  }

  /** Closes the running block and returns the messages to send now. */
  /**
   * The Bar was just seen in focus: remembered so that after a long gateway outage the block can be closed at the
   * last time it was really seen, instead of counting the outage as focus. Written at most once a minute.
   */
  seen(at = now()): void {
    const block = this.data.block;
    if (!block || block.endedAt !== null) return;
    const before = block.lastSeen ?? block.startedAt;
    block.lastSeen = at;
    if (at - before >= 60) this.save();
  }

  /** `at`: when it ended (Unix seconds), default now; a stale block passes its last-seen time. */
  blockEnded(at?: number): Held[] {
    const block = this.data.block;
    if (block && block.endedAt === null) {
      block.endedAt = Math.max(block.startedAt, at ?? now());
      this.rollDay();
      if (block.endedAt - block.startedAt < MIN_BLOCK_S && block.held === 0 && block.asks === 0) {
        // Started by mistake and stopped: not a block of focus, so it doesn't count and has no summary.
        this.data.block = null;
      } else {
        this.data.ledger.blocks += 1;
        // A block that counts is at least one minute, even if it was cut short.
        this.data.ledger.focusMin += Math.max(1, Math.round((block.endedAt - block.startedAt) / 60));
      }
    }
    this.save();
    // Held items are kept newest first; send them oldest first, in the order the agents wrote them.
    return this.data.held.filter((h) => !h.released).reverse();
  }

  markReleased(id: string): void {
    const held = this.data.held.find((h) => h.id === id);
    if (held) {
      held.released = true;
      // The user already dismissed it from the debrief: now that it is sent, nothing is left to show.
      if (held.dismissed) this.data.held = this.data.held.filter((h) => h !== held);
      this.save();
    }
  }

  /** Records attachments sent so far, one by one. */
  markMediaSent(id: string, n: number): void {
    const held = this.data.held.find((h) => h.id === id);
    if (held) {
      held.mediaSent = n;
      this.save();
    }
  }

  /** The channel can't send this item's attachments: it stays unreleased and the debrief says to open it on the phone. */
  markPhone(id: string): void {
    const held = this.data.held.find((h) => h.id === id);
    if (held && !held.phone) {
      held.phone = true;
      this.save();
    }
  }

  /** Records a failed release, for the retry backoff. */
  markFailed(id: string): void {
    const held = this.data.held.find((h) => h.id === id);
    if (held) {
      held.attempts = (held.attempts ?? 0) + 1;
      held.lastTry = now();
      this.save();
    }
  }

  /**
   * Messages whose release failed and whose next retry is due: the wait doubles after each failure
   * (baseSec * 2^attempts), and after maxAttempts they wait for the next block's end instead.
   */
  dueForRetry(baseSec: number, maxAttempts: number, at = now()): Held[] {
    return this.data.held
      .filter((h) => {
        const attempts = h.attempts ?? 0;
        return !h.released && attempts > 0 && attempts < maxAttempts && at - (h.lastTry ?? 0) >= baseSec * 2 ** attempts;
      })
      .reverse();
  }

  /** The debrief document of docs/contract.md, bounded and ASCII. */
  debrief(state: BarState, pollS: number): Record<string, unknown> {
    const ledger = this.ledger;
    const s = this.stats;
    const block = this.data.block;
    const items: Record<string, unknown>[] = [];
    // Asks come first but never take every slot: up to HELD_ROOM slots stay for held items when there are some.
    const askSlots = MAX_ITEMS - Math.min(HELD_ROOM, this.data.held.length);
    for (const a of this.data.asks) {
      if (items.length >= askSlots) break;
      items.push({ id: a.id, kind: "ask", agent: ascii(a.agent, 16), text: ascii(a.text, 120), choices: a.choices.slice(0, 4).map((c) => ascii(c, 16)) });
    }
    for (const h of this.data.held) {
      if (items.length >= MAX_ITEMS) break;
      if (h.dismissed) continue;
      const n = h.media?.length ?? 0;
      // Attachments can't be drawn on the Bar: the line says they are there, and where to see them when they can't be sent.
      const note = n ? `[${n} attachment${n > 1 ? "s" : ""}${h.phone ? ", open on phone" : ""}]` : "";
      const text = note ? [ascii(h.text, 119 - note.length), note].filter(Boolean).join(" ") : ascii(h.text, 120);
      const item: Record<string, unknown> = { id: h.id, kind: "held", agent: ascii(h.agent, 16), channel: ascii(h.channel, 16), text, at: h.at };
      if (n) item.media = n;
      if (h.phone) item.phone = true;
      // Already sent where it was headed (notes to the debrief are never "delivered", so they carry no flag).
      if (h.released && h.channel !== "debrief") item.released = true;
      items.push(item);
    }
    const elapsed = block ? Math.round(((block.endedAt ?? now()) - block.startedAt) / 60) : 0;
    const minutes = block?.endedAt ? Math.max(1, elapsed) : elapsed;
    return {
      v: 1,
      state,
      block: block
        ? { title: ascii(block.title, 40), minutes, held: block.held, asks: block.asks, ended_at: block.endedAt ?? 0 }
        : null,
      ledger: { blocks: ledger.blocks, held: ledger.held, focus_min: ledger.focusMin, streak_days: s.streakDays, week_min: s.weekMin, week_blocks: s.weekBlocks },
      items,
      next: this.data.next
        ? { id: this.data.next.id, title: ascii(this.data.next.title, 40), minutes: this.data.next.minutes, agent: ascii(this.data.next.agent, 16) }
        : null,
      // Public by design: the only agent-provided text the Bar app may draw on the room-facing front.
      label: this.label()?.text ?? null,
      poll_s: pollS,
    };
  }
}
