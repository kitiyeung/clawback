// Where the debrief comes from: the plugin's listener (docs/contract.md), or a scripted demo day.
import manifest from "../appmeta/manifest.json";
import { readDebrief, type Debrief, type Item } from "./debrief";

/** `moved`: the settings point the token at an address it wasn't paired with (#151); nothing was sent. */
export type Failure = "unauthorized" | "offline" | "bad_answer" | "moved";

export type Loaded = { ok: true; debrief: Debrief } | { ok: false; failure: Failure; detail: string };

export interface Source {
  readonly demo: boolean;
  load(): Promise<Loaded>;
  answer(id: string, choice: number): Promise<boolean>;
  dismiss(id: string): Promise<boolean>;
  acceptNext(id: string): Promise<boolean>;
}

/** Answers larger than this are refused before parsing: the app heap is about 100 KiB. */
const MAX_BODY_BYTES = 16 * 1024;

/** How long one step of a listener request (the answer, then its body) may take before it counts as offline. */
export const LISTENER_TIMEOUT_MS = 5000;

function reason(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * `work`, or a rejection after `ms`. A listener that accepts the connection and never answers (or trickles) would
 * otherwise hold a key press or the polling forever (#150). The timer is always cleared, so it never outlives the
 * request; the Bar's fetch can't be aborted, so the request itself settles whenever the firmware gives up on it.
 * Written without Promise.race or finally, to stay within what the Bar's runtime is known to have.
 */
export function withTimeout<T>(work: Promise<T>, ms = LISTENER_TIMEOUT_MS): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`no answer in ${ms / 1000} s`)), ms);
    work.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err: unknown) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

/** The plugin's listener. Never throws: every failure is a value the screen can show. */
export function remoteSource(base: string, token: string): Source {
  const root = base.replace(/\/+$/, "");
  const headers = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };

  async function post(path: string, body: unknown): Promise<boolean> {
    try {
      const response = await withTimeout(fetch(`${root}/busybar/v1/${path}`, { method: "POST", headers, body: JSON.stringify(body) }));
      // Read the body so the request settles and frees its buffer.
      await withTimeout(response.text());
      return response.ok;
    } catch (err) {
      console.error(`${manifest.id}: ${path} failed: ${reason(err)}`);
      return false;
    }
  }

  return {
    demo: false,
    async load(): Promise<Loaded> {
      let response: Response;
      try {
        response = await withTimeout(fetch(`${root}/busybar/v1/debrief`, { headers }));
      } catch (err) {
        // On the Bar, fetch rejects with a plain string such as "Inactivity timeout" or "Failed to connect to server".
        return { ok: false, failure: "offline", detail: reason(err) };
      }
      if (response.status === 401 || response.status === 403) {
        await withTimeout(response.text()).catch(() => undefined);
        return { ok: false, failure: "unauthorized", detail: `HTTP ${response.status}` };
      }
      if (!response.ok) {
        await withTimeout(response.text()).catch(() => undefined);
        return { ok: false, failure: "offline", detail: `HTTP ${response.status}` };
      }
      if (Number(response.headers.get("content-length") ?? "0") > MAX_BODY_BYTES) {
        return { ok: false, failure: "bad_answer", detail: "answer too large" };
      }
      try {
        // Content-Length can be missing (chunked) or wrong, so check what actually arrived before parsing.
        const body = await withTimeout(response.text());
        if (body.length > MAX_BODY_BYTES) return { ok: false, failure: "bad_answer", detail: "answer too large" };
        return { ok: true, debrief: readDebrief(JSON.parse(body)) };
      } catch (err) {
        return { ok: false, failure: "bad_answer", detail: reason(err) };
      }
    },
    answer: (id, choice) => post("answer", { id, choice }),
    dismiss: (id) => post("dismiss", { id }),
    acceptNext: (id) => post("next", { id }),
  };
}

/**
 * Stands in for the listener when the address changed under a known token: never sends the token anywhere, and
 * reports `moved`, so the screen asks to pair again.
 */
export function movedSource(): Source {
  const no = async () => false;
  return {
    demo: false,
    load: async () => ({ ok: false, failure: "moved", detail: "the address changed; pair again" }),
    answer: no,
    dismiss: no,
    acceptNext: no,
  };
}

function ask(id: string, agent: string, text: string, choices: string[]): Item {
  return { id, kind: "ask", agent, text, choices, channel: "", at: 0, released: false };
}

function held(id: string, agent: string, channel: string, text: string, minutesAgo: number): Item {
  // The demo's block is over, so its messages already went out.
  return { id, kind: "held", agent, text, choices: [], channel, at: Math.round(Date.now() / 1000) - minutesAgo * 60, released: true };
}

/** When the demo's late question arrives: the second load, this many seconds after the first. */
export const DEMO_LATE_ASK_S = 20;

/**
 * A scripted day: the end of a 25-minute block with held messages, two questions and a suggested next block. A third
 * question arrives DEMO_LATE_ASK_S seconds later, so the chime and the critter's lit eyes can be seen too.
 * Runs whenever no listener address is set, so the catalog's reviewers and the judges can try every screen.
 */
export function demoSource(): Source {
  const now = Math.round(Date.now() / 1000);
  const debrief: Debrief = {
    state: "free",
    block: { title: "Write the README", minutes: 25, held: 6, asks: 2, endedAt: now - 60 },
    ledger: { blocks: 3, held: 21, focusMin: 75 },
    items: [
      ask("a1", "main", "Ship v1 to the catalog today?", ["Yes", "Tomorrow", "No"]),
      ask("a2", "research", "Book the 3pm call with Sam?", ["Book it", "Skip"]),
      held("h1", "main", "telegram", "PR #31 passed CI and is ready to merge", 3),
      held("h2", "home", "whatsapp", "The washing machine finished", 9),
      held("h3", "main", "email", "Invoice from your hosting provider, due Friday", 14),
      held("h4", "research", "slack", "Found 3 papers on interruptions and focus", 18),
      held("h5", "main", "telegram", "Daily digest: 4 new issues, 2 PRs to review", 21),
      held("h6", "home", "telegram", "Front door locked", 24),
    ],
    next: { id: "n1", title: "Review PR #31", minutes: 25, agent: "main" },
    label: "Shipping Clawback v1",
    pollS: 600,
  };

  const remove = (id: string): boolean => {
    if (debrief.next && debrief.next.id === id) {
      debrief.next = null;
      return true;
    }
    const at = debrief.items.findIndex((item) => item.id === id);
    if (at < 0) return false;
    debrief.items.splice(at, 1);
    return true;
  };

  let loads = 0;
  return {
    demo: true,
    async load(): Promise<Loaded> {
      loads++;
      if (loads === 2) debrief.items.unshift(ask("a3", "home", "Order more coffee beans? You have 2 days left.", ["Order", "Later"]));
      debrief.pollS = loads === 1 ? DEMO_LATE_ASK_S : 600;
      return { ok: true, debrief };
    },
    answer: async (id) => remove(id),
    dismiss: async (id) => remove(id),
    acceptNext: async () => true,
  };
}
