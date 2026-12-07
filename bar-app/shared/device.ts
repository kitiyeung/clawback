// A small client for the Bar's own HTTP API, covering only the endpoints this app uses.
//
// The template's `@busy-app/busy-lib` client covers the whole API through openapi-fetch: about 28 KB of script that
// stays parsed in the app heap, plus a Request, AbortController, timeout timer and middleware chain on every call.
// Swapping it for this file took the app's heap peak from about 85 to about 40 KiB in the emulator (issue #35). Each call
// here is one fetch whose body is always read.

const BASE = (/^https?:\/\//i.test(__BUSY_ADDR__) ? __BUSY_ADDR__ : `http://${__BUSY_ADDR__}`).replace(/\/+$/, "") + "/api/";
const JSON_HEADERS = { "Content-Type": "application/json" };

/** Sends one request; resolves to the parsed JSON answer (or null when empty), rejects with the status on failure. */
async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  // The Bar's fetch rejects `headers: undefined` ("Headers is not an object"), so a GET carries no headers key at all.
  const init: RequestInit = body === undefined ? { method } : { method, headers: JSON_HEADERS, body: JSON.stringify(body) };
  const response = await fetch(BASE + path, init);
  const raw = await response.text();
  if (!response.ok) throw new Error(`${method} /api/${path}: HTTP ${response.status} ${raw.slice(0, 80)}`);
  return (raw ? JSON.parse(raw) : null) as T;
}

/** The parts of a BUSY profile this app reads. */
export interface BusyProfile {
  id: string;
  title?: string;
  busy_bar_settings: Record<string, unknown>;
}

/** The parts of a BUSY snapshot this app reads. */
export interface BusySnapshot {
  snapshot?: Record<string, unknown>;
  snapshot_timestamp_ms?: number;
}

export const device = {
  DisplayDraw: (params: { application_name: string; priority: number; elements: unknown[]; led_notification_color?: string }) =>
    call<unknown>("POST", "display/draw", params),
  /** Without `element_ids`, clears everything the app drew. */
  DisplayClear: (params: { application_name: string; element_ids?: string[] }) => call<unknown>("DELETE", "display/draw", params),
  BusyProfileGet: (params: { slot: "busy" | "custom" }) => call<BusyProfile>("GET", `busy/profiles/${params.slot}`),
  BusySnapshotGet: () => call<BusySnapshot>("GET", "busy/snapshot"),
  BusySnapshotSet: (params: { snapshot: Record<string, unknown>; snapshot_timestamp_ms: number }) =>
    call<unknown>("PUT", "busy/snapshot", params),
  /** Plays a sound: one of the firmware's own (`stock_path`, the file name after the last "/") or one in the app's package. */
  AudioPlay: (params: { application_name: string; stock_path: string } | { application_name: string; path: string }) =>
    call<unknown>("POST", "audio/play", params),
  AppsSettingsGet:(params: { app_id: string }) =>
    call<{ values?: Record<string, unknown> }>("GET", `apps/settings?app_id=${encodeURIComponent(params.app_id)}`),
  /** Network details; `ip_config.address` is the Bar's own address while connected. */
  WifiStatusGet: () => call<{ state?: string; ip_config?: { address?: string } }>("GET", "wifi/status"),
  /** Writes a file in the app's own storage (`/ext/data/...`; the firmware maps it to the app's folder). */
  StorageWrite: async (path: string, body: string) => {
    const response = await fetch(`${BASE}storage/write?path=${encodeURIComponent(path)}`, {
      method: "POST",
      headers: { "Content-Type": "application/octet-stream" },
      body,
    });
    const raw = await response.text();
    if (!response.ok) throw new Error(`POST /api/storage/write: HTTP ${response.status} ${raw.slice(0, 80)}`);
  },
  StorageRemove: (path: string) => call<unknown>("DELETE", `storage/remove?path=${encodeURIComponent(path)}`),
};
