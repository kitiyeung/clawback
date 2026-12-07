#!/usr/bin/env node
// A fake BUSY Bar LAN API, for end-to-end tests without a Bar or the emulator. No dependencies.
//
// It answers the endpoints the Bar app (bar-app/shared/device.ts) and the plugin (openclaw-plugin/src/bar.ts) use, with
// the shapes and error answers of firmware 1.3.1 to 1.5.1. Each behaviour below was read in the firmware source
// (busy-app/busybar-firmware, applications/services/web_server) and checked against the emulator (docs/e2e.md):
//
// - GET /api/busy/snapshot: the stored record and its snapshot_timestamp_ms. A snapshot does not tick: time left is as
//   of the timestamp, and after a SIMPLE block ends its type stays SIMPLE.
// - PUT /api/busy/snapshot: a timestamp in the future is refused (400 "Failed to parse snapshot"); one older than the
//   current snapshot is ignored with 200. A started, unpaused timer launches the BUSY program, which stops the
//   running app ("appStopped" event).
// - GET /api/busy/profiles/{busy,custom}: the two profiles; any other slot 400 "Invalid profile slot name".
// - GET /api/time: {"timestamp":"<ISO 8601, seconds, with offset>"} on the Bar's clock.
// - GET/PUT /api/apps/settings?app_id=: the app's settings document {version, values}; 404 for an unknown app.
// - POST /api/display/draw: elements per app and per display, replaced by id. 409 "Not drawn due to low priority"
//   while a focus block runs (priority 90 beats any app); 400 for an id that changes type or display ("Unspecified
//   request error"), a bad font, a missing application_name, priority outside 1..100, an empty elements array.
// - DELETE /api/display/draw: element_ids, or everything of the app; 400 "one of element_ids is non-existent", 400
//   "this application_name is currently not displaying anything".
// - POST /api/audio/play (api_audio.c): application_name and exactly one of path / stock_path; a stock sound is
//   found by the name after its last "/" in the shared sounds (404 "Failed to play audio" when there is none). Plays
//   are recorded in `sounds`.
// - Access (api_root.c): requests from a JS app carry "X-busybar-fetch: js" and are limited to the JS allowlist (403
//   otherwise). With a token set, every other request needs "X-API-Token" (403 {"error":"Forbidden"}).
//
// Lint, not firmware behaviour: text outside printable ASCII (the firmware draws "?" boxes; the API spec says
// ^[\x20-\x7E]+$) and drawing past the back screen's status icons are recorded in `lint` so tests can assert none.
//
// As a module: const bar = await startFakeBar({ token }); bar.busy({ minutes: 25 }); ... await bar.close().
// As a script: node tools/fake-bar.mjs [--port 8640] [--token t] prints its URL and logs requests.
import { createServer } from "node:http";
import { EventEmitter } from "node:events";

export const BUSY_PROFILE = {
  sort_order: -1,
  title: "BUSY",
  id: "00000000-0000-0000-0000-000000000000",
  timer_settings: { type: "INTERVAL", interval_work_ms: 1200000, interval_rest_ms: 300000, interval_work_cycles_count: 3, is_autostart_enabled: false },
  busy_bar_settings: { theme: "busy", show_work_phase_only: false, trigger_smart_home: true },
  profile_timestamp_ms: 0,
};
export const CUSTOM_PROFILE = {
  sort_order: -1,
  title: "ZEN",
  id: "00000000-0000-0000-0000-000000000001",
  timer_settings: { type: "INFINITE" },
  busy_bar_settings: { theme: "keep_out", show_work_phase_only: true, trigger_smart_home: true },
  profile_timestamp_ms: 0,
};

/** The paths and methods a JS app may call (api_root.c, js_apps_api_allowlist). */
const JS_ALLOW = [
  ["apps/settings", "exact", ["GET"]],
  ["display/brightness", "exact", ["GET", "POST"]],
  ["display/draw", "exact", ["POST", "DELETE"]],
  ["audio/play", "exact", ["POST", "DELETE"]],
  ["busy", "prefix", ["GET", "PUT"]],
  ["name", "exact", ["GET"]],
  ["audio/volume", "prefix", ["GET", "POST"]],
  ["time", "prefix", ["GET"]],
  ["wifi/status", "exact", ["GET"]],
  ["version", "exact", ["GET"]],
  ["access", "exact", ["GET"]],
  ["transport", "exact", ["GET"]],
  ["status", "exact", ["GET"]],
  ["status/device", "exact", ["GET"]],
  ["status/firmware", "exact", ["GET"]],
  ["status/system", "exact", ["GET"]],
  ["status/power", "exact", ["GET"]],
  ["storage", "prefix", ["GET", "POST", "DELETE"]],
];
/** Always reachable, token or not. */
const OPEN = ["version", "access", "transport"];

const FONTS = ["tiny", "small", "normal", "condensed", "bold", "large", "extra_large", "global", "superscript"];
const TYPES = ["text", "image", "animation", "countdown", "rectangle", "xpmbitmap"];
const COLOR = /^#[a-fA-F0-9]{8}$/;
const ID = /^[a-zA-Z0-9._-]+$/;
const PRINTABLE = /^[\x20-\x7e]*$/;
export const SCREENS = { front: { width: 72, height: 16 }, back: { width: 160, height: 80 } };
/** The firmware's status icons cover the back screen from about here (docs/emulator-checks.md). */
export const BACK_STATUS_X = 146;

const clone = (v) => JSON.parse(JSON.stringify(v));

function isoWithOffset(ms) {
  // UTC with an explicit offset, seconds precision, as the firmware prints it ("2025-10-02T14:30:45+00:00").
  return new Date(Math.floor(ms / 1000) * 1000).toISOString().replace(/\.\d{3}Z$/, "+00:00");
}

/**
 * Starts a fake Bar on 127.0.0.1.
 * @param {object} [opts]
 * @param {string} [opts.token]       require X-API-Token from LAN clients (not from the app)
 * @param {number} [opts.port]        0 (default) picks a free port
 * @param {string} [opts.host]
 * @param {(line: string) => void} [opts.log]
 */
export async function startFakeBar(opts = {}) {
  const events = new EventEmitter();
  const profiles = { busy: clone(BUSY_PROFILE), custom: clone(CUSTOM_PROFILE) };
  let clockOffsetMs = 0;
  const now = () => Date.now() + clockOffsetMs;
  let doc = {
    snapshot: { type: "NOT_STARTED", busy_bar_settings: { theme: "", show_work_phase_only: false, trigger_smart_home: false } },
    snapshot_timestamp_ms: 0,
  };
  let token = opts.token ?? "";
  let down = false;
  /** app id -> settings values */
  const settings = new Map();
  /** app -> display -> Map(id -> element) */
  const canvas = new Map();
  /** Every element ever accepted, with when and for which app: the privacy checks read this. */
  const drawn = [];
  const requests = [];
  const lint = [];
  const sounds = [];
  /** Stock sounds the fake knows (the two the firmware OpenAPI names as examples); others answer 404. */
  const stockSounds = new Set(opts.stockSounds ?? ["calendar_event_starts.snd", "volume_change.snd"]);
  /** Per-app localStorage, kept across app runs as the Bar keeps it. */
  const appStorage = new Map();
  const log = opts.log ?? (() => {});

  /** Milliseconds left in the running block on the Bar's clock, Infinity for INFINITE, 0 when idle or over. */
  function msLeft(at = now()) {
    const s = doc.snapshot;
    if (!s || s.type === "NOT_STARTED") return 0;
    const elapsed = s.is_paused ? 0 : Math.max(0, at - doc.snapshot_timestamp_ms);
    if (s.type === "INFINITE") return Infinity;
    if (s.type === "SIMPLE") return (s.time_left_ms ?? 0) - elapsed;
    if (s.type === "INTERVAL") return (s.current_interval_time_left_ms ?? 0) - elapsed;
    return 0;
  }
  const timerRunning = () => msLeft() > 0;

  function setSnapshot(snapshot, timestampMs = now()) {
    doc = { snapshot: clone(snapshot), snapshot_timestamp_ms: timestampMs };
    events.emit("snapshot", clone(doc));
    if (snapshot.type !== "NOT_STARTED" && !snapshot.is_paused && msLeft() > 0) {
      // busy_timer_util.c: desktop_replace_current_app. The app is stopped and its elements go with it.
      canvas.clear();
      events.emit("appStopped", { reason: "busy timer started" });
    }
  }

  function block(profile, { minutes, ms, theme, type = "SIMPLE", paused = false } = {}) {
    const settingsOf = { ...profile.busy_bar_settings, ...(theme ? { theme } : {}) };
    const snapshot =
      type === "INFINITE"
        ? { type: "INFINITE", card_id: profile.id, is_paused: paused, busy_bar_settings: settingsOf }
        : { type: "SIMPLE", card_id: profile.id, is_paused: paused, time_left_ms: ms ?? (minutes ?? 25) * 60_000, busy_bar_settings: settingsOf };
    setSnapshot(snapshot);
  }

  // ---- display ----
  function appCanvas(app) {
    if (!canvas.has(app)) canvas.set(app, { front: new Map(), back: new Map() });
    return canvas.get(app);
  }

  function validateElement(e, i) {
    if (!e || typeof e !== "object") return `elements[${i}] must be an object`;
    if (typeof e.id !== "string" || !ID.test(e.id)) return `elements[${i}].id value is invalid`;
    if (!TYPES.includes(e.type)) return `elements[${i}].type value is invalid`;
    if (e.display !== undefined && e.display !== "front" && e.display !== "back") return `elements[${i}].display value is invalid`;
    if (e.type === "text") {
      if (typeof e.text !== "string") return `elements[${i}].text is missing`;
      if (!FONTS.includes(e.font)) return `elements[${i}].font value is invalid`;
      if (e.color !== undefined && !COLOR.test(e.color)) return `elements[${i}].color value is invalid`;
    }
    if (e.type === "rectangle") {
      if (!(e.width >= 1) || !(e.height >= 1)) return `elements[${i}].width/height value is invalid`;
      for (const c of e.fill_colors ?? []) if (!COLOR.test(c)) return `elements[${i}].fill_colors value is invalid`;
    }
    if (e.type === "xpmbitmap") {
      if (typeof e.data !== "string" || !e.data.startsWith("! XPM2")) return `elements[${i}].data value is invalid`;
      // Width and height must not exceed the target display; at most 32 colours.
      const [w, h, n] = (e.data.split("\n")[1] ?? "").trim().split(/\s+/).map(Number);
      const size = SCREENS[e.display ?? "front"];
      if (!(w >= 1 && h >= 1 && w <= size.width && h <= size.height && n >= 1 && n <= 32)) return `elements[${i}].data value is invalid`;
    }
    return null;
  }

  function lintElement(app, e) {
    const display = e.display ?? "front";
    if (e.type === "text" && !PRINTABLE.test(e.text)) lint.push({ app, id: e.id, display, problem: "text outside printable ASCII", text: e.text });
    if (e.type === "text" && e.text === "") lint.push({ app, id: e.id, display, problem: "empty text", text: e.text });
    if (display === "back" && typeof e.x === "number" && e.x > BACK_STATUS_X && e.align !== "top_right")
      lint.push({ app, id: e.id, display, problem: `starts under the status icons (x ${e.x} > ${BACK_STATUS_X})`, text: e.text });
  }

  function draw(body) {
    if (!body || typeof body.application_name !== "string" || !body.application_name) return [400, { error: "Missing application_name" }];
    const priority = body.priority ?? 50;
    if (priority < 1) return [400, { error: "Priority must be >= 1" }];
    if (priority > 100) return [400, { error: "Priority must be <= 100" }];
    if (!Array.isArray(body.elements)) return [400, { error: "Missing or invalid elements array" }];
    if (body.elements.length === 0) return [400, { error: "Elements array is empty" }];
    for (let i = 0; i < body.elements.length; i++) {
      const problem = validateElement(body.elements[i], i);
      if (problem) return [400, { error: problem }];
    }
    // An active BUSY/CUSTOM work session holds the screen at 90; the API takes 1..100 but the firmware refused 100 too.
    if (timerRunning()) return [409, { error: "Not drawn due to low priority" }];
    const app = body.application_name;
    const c = appCanvas(app);
    for (const e of body.elements) {
      const display = e.display ?? "front";
      const other = display === "front" ? "back" : "front";
      const before = c[display].get(e.id) ?? c[other].get(e.id);
      if (before && (before.type !== e.type || (before.display ?? "front") !== display)) return [400, { error: "Unspecified request error" }];
    }
    const t = now();
    for (const e of body.elements) {
      const display = e.display ?? "front";
      c[display].set(e.id, clone(e));
      drawn.push({ t, app, display, element: clone(e) });
      lintElement(app, e);
    }
    events.emit("draw", { app, elements: clone(body.elements) });
    return [200, { result: "OK" }];
  }

  function clear(body, queryApp) {
    const app = queryApp || body?.application_name;
    if (queryApp && body?.application_name) return [400, { error: "application_name present in both the body and query parameters; exactly one is required" }];
    if (timerRunning()) return [409, { error: "not cleared due to low priority" }];
    const apps = app ? [app] : [...canvas.keys()];
    if (app && !canvas.has(app)) return [400, { error: "this application_name is currently not displaying anything" }];
    const ids = body?.element_ids;
    if (ids !== undefined && !Array.isArray(ids)) return [400, { error: "element_ids must be an array of strings" }];
    for (const a of apps) {
      const c = canvas.get(a);
      if (!c) continue;
      if (ids) {
        for (const id of ids) if (!c.front.has(id) && !c.back.has(id)) return [400, { error: "one of element_ids is non-existent" }];
        for (const id of ids) c.front.delete(id) || c.back.delete(id);
      } else {
        canvas.delete(a);
      }
    }
    events.emit("clear", { app, ids: ids ?? null });
    return [200, { result: "OK" }];
  }

  // ---- HTTP ----
  function allowed(path, method, js, headers) {
    if (OPEN.includes(path) && method === "GET") return true;
    if (js) {
      const ok = JS_ALLOW.some(([p, kind, methods]) => methods.includes(method) && (kind === "exact" ? path === p : path === p || path.startsWith(`${p}/`)));
      if (!ok) return false;
      // An app's own requests come from the Bar itself (localhost), which the firmware always lets through.
      return true;
    }
    if (!token) return true;
    return headers["x-api-token"] === token;
  }

  function send(res, status, body) {
    const text = JSON.stringify(body);
    res.writeHead(status, { "content-type": "application/json", "content-length": Buffer.byteLength(text), connection: "close" });
    res.end(text);
  }

  const server = createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const url = new URL(req.url ?? "/", "http://bar");
      const method = req.method ?? "GET";
      const js = String(req.headers["x-busybar-fetch"] ?? "").toLowerCase() === "js";
      const raw = Buffer.concat(chunks).toString("utf8");
      let body;
      try {
        body = raw ? JSON.parse(raw) : undefined;
      } catch {
        body = Symbol.for("bad-json");
      }
      requests.push({ t: now(), method, path: url.pathname, query: url.search, js, body: typeof body === "symbol" ? raw : body });
      log(`${js ? "app" : "lan"} ${method} ${url.pathname}${url.search}`);
      if (down) {
        req.socket.destroy();
        return;
      }
      if (!url.pathname.startsWith("/api/")) return send(res, 404, { error: "Not Found" });
      const path = url.pathname.slice(5);
      if (!allowed(path, method, js, req.headers)) return send(res, 403, { error: "Forbidden" });
      if (typeof body === "symbol") return send(res, 400, { error: "body contains malformed JSON" });

      if (path === "busy/snapshot" && method === "GET") return send(res, 200, doc);
      if (path === "busy/snapshot" && method === "PUT") {
        const s = body?.snapshot;
        const ts = body?.snapshot_timestamp_ms;
        const types = ["NOT_STARTED", "INFINITE", "SIMPLE", "INTERVAL"];
        if (!s || !types.includes(s.type) || typeof ts !== "number" || ts > now()) return send(res, 400, { error: "Failed to parse snapshot" });
        if (s.type === "SIMPLE" && typeof s.time_left_ms !== "number") return send(res, 400, { error: "Failed to parse snapshot" });
        events.emit("snapshotPut", { body: clone(body), js });
        // busy_timer_set_snapshot: an older record than the current one is dropped silently.
        if (ts < doc.snapshot_timestamp_ms) return send(res, 200, { result: "OK" });
        setSnapshot(s, ts);
        return send(res, 200, { result: "OK" });
      }
      const slot = /^busy\/profiles\/([^/]+)$/.exec(path)?.[1];
      if (slot && method === "GET") return slot in profiles ? send(res, 200, profiles[slot]) : send(res, 400, { error: "Invalid profile slot name" });
      if (path === "time" && method === "GET") return send(res, 200, { timestamp: isoWithOffset(now()) });
      if (path === "version" && method === "GET") return send(res, 200, { api_semver: "27.14.0" });
      if (path === "apps/settings") {
        const app = url.searchParams.get("app_id") ?? "";
        if (!app) return send(res, 400, { error: "Invalid app_id parameter value" });
        if (method === "GET") return settings.has(app) ? send(res, 200, { version: 1, values: settings.get(app) }) : send(res, 404, { error: "Unknown or invalid application, or no settings" });
        if (method === "PUT") {
          // The firmware replaces the whole document: every field must be there (checked in the emulator, 400).
          const known = Object.keys(settings.get(app) ?? {});
          if (!body || typeof body.values !== "object" || known.some((k) => !(k in body.values))) return send(res, 400, { error: "Bad Request" });
          settings.set(app, clone(body.values));
          return send(res, 200, { result: "OK" });
        }
      }
      if (path === "audio/play" && method === "POST") {
        if (!body || typeof body.application_name !== "string") return send(res, 400, { error: "Missing application_name" });
        if (body.path !== undefined && body.stock_path !== undefined) return send(res, 400, { error: "Both path and stock_path are defined" });
        if (body.path === undefined && body.stock_path === undefined) return send(res, 400, { error: "Missing path or stock_path" });
        sounds.push({ t: now(), ...clone(body), focused: timerRunning() });
        if (body.stock_path !== undefined) {
          const name = String(body.stock_path).split("/").pop();
          if (!String(body.stock_path).includes("/") || !name) return send(res, 400, { error: "Wrong file name" });
          if (!stockSounds.has(name)) return send(res, 404, { error: "Failed to play audio" });
        }
        return send(res, 200, { result: "OK" });
      }
      if (path === "display/draw" && method === "POST") return send(res, ...draw(body));
      if (path === "display/draw" && method === "DELETE") return send(res, ...clear(body, url.searchParams.get("application_name")));
      send(res, 404, { error: "Not Found" });
    });
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(opts.port ?? 0, opts.host ?? "127.0.0.1", resolve);
  });
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;

  return {
    url: `http://127.0.0.1:${port}`,
    port,
    events,
    requests,
    lint,
    drawn,
    sounds,
    /** The app's localStorage as the Bar keeps it between runs. */
    storageOf(app) {
      if (!appStorage.has(app)) appStorage.set(app, {});
      return appStorage.get(app);
    },
    profiles,
    get snapshot() {
      return clone(doc);
    },
    /** True while a block runs: draws are refused. */
    get focused() {
      return timerRunning();
    },
    msLeft,
    now,
    /** Moves the Bar's clock (its /api/time and the time a block counts down against). */
    setClockOffset(ms) {
      clockOffsetMs = ms;
    },
    setToken(t) {
      token = t;
    },
    /** While down, connections are dropped without an answer. */
    setDown(d) {
      down = d;
    },
    setAppSettings(app, values) {
      settings.set(app, clone(values));
    },
    // ---- scripted Bar states ----
    free() {
      setSnapshot({ type: "NOT_STARTED", busy_bar_settings: { theme: "", show_work_phase_only: false, trigger_smart_home: false } }, Math.max(now(), doc.snapshot_timestamp_ms));
    },
    busy(o = {}) {
      block(profiles.busy, o);
    },
    custom(o = {}) {
      block(profiles.custom, { type: "INFINITE", ...o });
    },
    onCall(o = {}) {
      block(profiles.busy, { ...o, theme: "on_call" });
    },
    /** The block runs out: same SIMPLE record, its time used up, as a real Bar after "Well done!". */
    endBlock() {
      const left = msLeft();
      if (left === Infinity) return this.free();
      if (left > 0) doc = { ...doc, snapshot_timestamp_ms: doc.snapshot_timestamp_ms - left - 1 };
      events.emit("snapshot", clone(doc));
    },
    /** Elements on screen now: { front: [...], back: [...] } for one app (or every app's, merged). */
    screen(app) {
      const out = { front: [], back: [] };
      for (const [a, c] of canvas) {
        if (app && a !== app) continue;
        out.front.push(...[...c.front.values()].map(clone));
        out.back.push(...[...c.back.values()].map(clone));
      }
      return out;
    },
    /** The firmware clears the running app's screen on a short Back (firmware 1.3.1, see bar-app/src/main.ts). */
    clearApp(app) {
      canvas.delete(app);
    },
    close() {
      return new Promise((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      });
    },
  };
}

// ---- command line ----
if (import.meta.url === `file://${process.argv[1]}`) {
  const arg = (name, fallback) => {
    const i = process.argv.indexOf(name);
    return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
  };
  const bar = await startFakeBar({ port: Number(arg("--port", "8640")), token: arg("--token", ""), host: arg("--host", "127.0.0.1"), log: (l) => console.log(l) });
  console.log(`fake BUSY Bar on ${bar.url}${arg("--token", "") ? " (X-API-Token required)" : ""}`);
}
