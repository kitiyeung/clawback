// Reads the BUSY Bar's own LAN API to know whether the user is focused, and in which slot.
//
// GET /api/busy/snapshot gives the running timer and its theme; its card_id is the id of the profile the block was
// started from, so comparing it with GET /api/busy/profiles/{busy,custom} tells BUSY from CUSTOM. ON CALL is the
// theme "on_call". See docs/contract.md.

export type BarState = "free" | "busy" | "custom" | "on_call" | "unknown";

export interface BarReading {
  state: BarState;
  /** Title of the profile the block came from, when known. */
  title: string;
  /** Seconds left in the block, when the timer is SIMPLE or INTERVAL. */
  secondsLeft: number | null;
}

interface Profile {
  id: string;
  title: string;
}

function obj(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function num(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/**
 * Milliseconds of focus left at `nowMs` (the Bar's clock), or null for a block without an end.
 *
 * A snapshot is not updated as time passes: its times are as of snapshot_timestamp_ms, and after a SIMPLE block
 * ends its type stays SIMPLE. So the time left is counted from the timestamp (checked in the emulator, #9).
 */
function msLeft(snap: Record<string, unknown>, timestampMs: number, nowMs: number): number | null {
  const elapsed = snap.is_paused === true ? 0 : Math.max(0, nowMs - timestampMs);
  if (snap.type === "SIMPLE") return (num(snap.time_left_ms) ?? 0) - elapsed;
  if (snap.type === "INTERVAL") {
    const settings = obj(snap.interval_settings);
    const work = num(settings.interval_work_ms) ?? 0;
    const rest = num(settings.interval_rest_ms) ?? 0;
    const count = Math.max(1, (num(settings.interval_work_cycles_count) ?? 1) * 2 - 1);
    const index = num(snap.current_interval) ?? 0;
    let total = num(snap.current_interval_time_left_ms) ?? 0;
    // Later intervals run on their own only with autostart; otherwise the Bar waits for a press.
    if (settings.is_autostart_enabled === true) for (let i = index + 1; i < count; i++) total += i % 2 === 0 ? work : rest;
    return total - elapsed;
  }
  return null;
}

/** Pure: turns a snapshot and the two profiles into a reading. Exported for tests. */
export function interpret(snapshotDoc: unknown, busy: Profile | null, custom: Profile | null, nowMs = Date.now()): BarReading {
  const doc = obj(snapshotDoc);
  const snap = obj(doc.snapshot);
  const type = snap.type;
  if (type === "NOT_STARTED" || typeof type !== "string") return { state: "free", title: "", secondsLeft: null };
  const left = msLeft(snap, num(doc.snapshot_timestamp_ms) ?? nowMs, nowMs);
  if (left !== null && left <= 0) return { state: "free", title: "", secondsLeft: null };
  const theme = obj(snap.busy_bar_settings).theme;
  const cardId = typeof snap.card_id === "string" ? snap.card_id : "";
  const secondsLeft = left === null ? null : Math.round(left / 1000);
  let state: BarState = "busy";
  let title = busy?.title ?? "";
  if (custom && cardId === custom.id && cardId !== busy?.id) {
    state = "custom";
    title = custom.title;
  }
  // ON CALL wins: it is the theme the desktop app sets while a call runs.
  if (theme === "on_call") state = "on_call";
  return { state, title, secondsLeft };
}

/** One log line for a Bar that can't be read: what failed, what it means, and the likely fix. */
export function barProblem(address: string, err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  let hint = `check that this machine can reach it: open ${address}/api/busy/snapshot in a browser here`;
  if (/HTTP 40[13]\b/.test(message)) hint = "its HTTP API is locked: set bar.token to the Bar's API token";
  else if (/HTTP \d+/.test(message)) hint = "something answers there, but not like a BUSY Bar: check bar.address";
  return `can't read the Bar at ${address} (${message}); ${hint}. Until it can be read the state is unknown and nothing is held. (Logged once; "Bar reachable again" follows when it is.)`;
}

export interface BarClient {
  read(signal?: AbortSignal): Promise<BarReading>;
}

export function barClient(address: string, token: string): BarClient {
  const headers: Record<string, string> = token ? { "X-API-Token": token } : {};
  let profiles: { busy: Profile | null; custom: Profile | null; at: number } = { busy: null, custom: null, at: 0 };
  /** The Bar's clock minus ours, so time left is counted on the Bar's clock. */
  let offsetMs = 0;

  async function get(path: string, signal?: AbortSignal): Promise<unknown> {
    // A redirect is a failure: following it would send the token to wherever it points.
    const res = await fetch(`${address}${path}`, { headers, redirect: "manual", signal: signal ?? AbortSignal.timeout(5000) });
    if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
    return res.json();
  }

  async function profile(slot: "busy" | "custom", signal?: AbortSignal): Promise<Profile | null> {
    try {
      const p = obj(await get(`/api/busy/profiles/${slot}`, signal));
      return typeof p.id === "string" ? { id: p.id, title: typeof p.title === "string" ? p.title : "" } : null;
    } catch {
      return null;
    }
  }

  return {
    async read(signal) {
      const snapshot = await get("/api/busy/snapshot", signal);
      // Profiles change rarely; refresh them every few minutes or when a block starts.
      const started = obj(obj(snapshot).snapshot).type !== "NOT_STARTED";
      if (Date.now() - profiles.at > 5 * 60_000 || (started && !profiles.busy)) {
        profiles = { busy: await profile("busy", signal), custom: await profile("custom", signal), at: Date.now() };
        try {
          const barNow = Date.parse(String(obj(await get("/api/time", signal)).timestamp));
          if (Number.isFinite(barNow)) offsetMs = barNow - Date.now();
        } catch {
          offsetMs = 0;
        }
      }
      return interpret(snapshot, profiles.busy, profiles.custom, Date.now() + offsetMs);
    },
  };
}
