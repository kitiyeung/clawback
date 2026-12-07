// Runs the BUILT Bar app (bar-app/dist/*.tgz, scripts/main.js and its lib-*.js) in Node, against a fake Bar.
//
// The firmware runs main.js as a script with ES module imports between the scripts of the package (busy-cli/vite
// output: `import {n as e} from "./lib-focus.js"`), with a few globals: listen("input", ...), fetch, timers, console,
// localStorage. The build replaces __BUSY_ADDR__ with "localhost", so the app's Bar calls go to http://localhost/api/.
// Each app run gets its own worker thread, so it has its own globals and module graph, and the worker ends on its own
// when the app releases its last listener, timer and fetch, as the firmware's JS process does.
//
// Firmware behaviour modelled here (busy-app/busybar-firmware, applications/services/js_runner):
// - every fetch carries "X-busybar-fetch: js" (js_fetch_ext_header.h); the Bar limits those requests to its JS
//   allowlist (the fake Bar enforces it);
// - fetch rejects with a plain string ("Failed to connect to server", "Inactivity timeout" after 5 s), follows no
//   redirect, and rejects `headers: undefined` ("Headers is not an object", seen on 1.3.1);
// - listen("input") takes one handler, throws when one is attached, and returns an unbind function;
// - encoder events: {key:"encoder", action:"clockwise", delta:1} for up, "counterclockwise"/-1 for down (js_input.c);
//   buttons: press, then short or long (and repeat), then release;
// - localStorage persists per app across runs (kept on the fake Bar: bar.storageOf(appId));
// - a short Back clears the app's screen (firmware 1.3.1, noted in bar-app/src/main.ts), done here on the fake Bar.
//
// Not modelled: JerryScript's language level and its heap limit, display rendering, the Bar's speed.
import { Worker } from "node:worker_threads";
import { gunzipSync } from "node:zlib";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
export const REPO = join(HERE, "..");

/** The app package busy-cli built, bar-app/dist/<id>.tgz. */
export function findAppPackage(dir = join(REPO, "bar-app", "dist")) {
  const tgz = readdirSync(dir).filter((f) => f.endsWith(".tgz"));
  if (tgz.length !== 1) throw new Error(`expected one .tgz in ${dir}, found ${tgz.length}: run npm run build in bar-app/`);
  return join(dir, tgz[0]);
}

/** Unpacks a .tgz (ustar) into a new temp folder; returns { root, manifest, settings, scriptsDir }. */
export function unpackApp(tgzPath = findAppPackage()) {
  const tar = gunzipSync(readFileSync(tgzPath));
  const out = mkdtempSync(join(tmpdir(), "headless-bar-"));
  let longName = null;
  for (let at = 0; at + 512 <= tar.length; ) {
    const header = tar.subarray(at, at + 512);
    if (header.every((b) => b === 0)) break;
    const str = (from, len) => header.subarray(from, from + len).toString("utf8").replace(/\0.*$/s, "");
    const size = parseInt(str(124, 12).trim() || "0", 8);
    const type = String.fromCharCode(header[156] || 48);
    const prefix = str(345, 155);
    let name = longName ?? (prefix ? `${prefix}/${str(0, 100)}` : str(0, 100));
    longName = null;
    const data = tar.subarray(at + 512, at + 512 + size);
    at += 512 + Math.ceil(size / 512) * 512;
    if (type === "L") {
      longName = data.toString("utf8").replace(/\0.*$/s, "");
      continue;
    }
    if (type === "x" || type === "g") continue;
    name = name.replace(/^\.?\//, "");
    if (name.split("/").includes("..")) throw new Error(`unsafe path in package: ${name}`);
    const target = join(out, name);
    if (type === "5") mkdirSync(target, { recursive: true });
    else if (type === "0" || type === "\0") {
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, data);
    }
  }
  // The package holds one folder named after the app id.
  const top = readdirSync(out).find((f) => readdirSync(join(out, f)).includes("scripts"));
  if (!top) throw new Error(`no scripts/ folder in ${tgzPath}`);
  const root = join(out, top);
  return {
    root,
    scriptsDir: join(root, "scripts"),
    manifest: JSON.parse(readFileSync(join(root, "appmeta", "manifest.json"), "utf8")),
    settings: JSON.parse(readFileSync(join(root, "appmeta", "settings.json"), "utf8")),
  };
}

/** The defaults of the app's settings.json, as the Bar materialises them on the first GET /api/apps/settings. */
export function defaultSettings(settingsSchema) {
  const values = {};
  for (const [key, field] of Object.entries(settingsSchema.fields ?? {})) values[key] = field.default;
  return values;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Starts the app on the fake Bar.
 * @param {object} o
 * @param {object} o.bar         a fake Bar from startFakeBar()
 * @param {object} [o.app]       unpackApp() result (unpacked once per call when left out)
 * @param {object} [o.settings]  values for the app's settings page; the defaults fill the rest
 * @param {number} [o.timeScale] app timers run this many times faster than asked (1: real time)
 * @param {boolean} [o.scaleClock] Date.now runs timeScale times faster too (never start a block with it on)
 * @param {number} [o.fetchTimeoutMs] the firmware's inactivity timeout (5000)
 */
export async function startHeadlessApp({ bar, app = unpackApp(), settings = {}, timeScale = 1, scaleClock = false, fetchTimeoutMs = 5000 }) {
  const appId = app.manifest.id;
  bar.setAppSettings(appId, { ...defaultSettings(app.settings), ...settings });
  const logs = [];
  const errors = [];
  const timers = [];
  let exited = null;
  let resolveExit;
  const exitPromise = new Promise((r) => (resolveExit = r));
  const worker = new Worker(new URL("./headless-bar-worker.mjs", import.meta.url), {
    workerData: { scriptsDir: app.scriptsDir, barUrl: bar.url, timeScale, fetchTimeoutMs, storage: { ...bar.storageOf(appId) }, scaleClock },
    stdout: true,
    stderr: true,
  });
  worker.stdout.on("data", (d) => logs.push({ level: "stdout", text: String(d) }));
  worker.stderr.on("data", (d) => logs.push({ level: "stderr", text: String(d) }));
  let listening = false;
  let listenWaiters = [];
  worker.on("message", (m) => {
    if (m.type === "log") logs.push({ level: m.level, text: m.text });
    else if (m.type === "error") errors.push(m.text);
    else if (m.type === "storage") {
      const kept = bar.storageOf(appId);
      if (m.value === null) delete kept[m.key];
      else kept[m.key] = m.value;
    } else if (m.type === "timer") timers.push({ kind: m.kind, ms: m.ms, at: Date.now() });
    else if (m.type === "listen") {
      listening = m.bound;
      if (listening) for (const w of listenWaiters.splice(0)) w();
    }
  });
  worker.on("error", (err) => errors.push(`worker error: ${err?.stack ?? err}`));
  worker.on("exit", (code) => {
    exited ??= { reason: "quit", code };
    resolveExit(exited);
  });
  // The firmware replaces the app with the BUSY program when a block starts.
  const onStopped = () => {
    exited ??= { reason: "replaced by BUSY", code: null };
    void worker.terminate();
  };
  bar.events.on("appStopped", onStopped);
  void exitPromise.then(() => bar.events.off("appStopped", onStopped));

  await Promise.race([new Promise((r) => (listening ? r() : listenWaiters.push(r))), exitPromise]);

  const input = (event) => {
    if (!exited) worker.postMessage({ type: "input", event });
  };

  const h = {
    appId,
    worker,
    logs,
    errors,
    timers,
    get exited() {
      return exited;
    },
    exit: exitPromise,
    /** A button: "ok" | "start" | "back"; "short" (press, short, release) or "long" (press, long, repeat, release). */
    press(key, kind = "short") {
      if (key === "back" && kind === "short") bar.clearApp(appId);
      input({ key, action: "press" });
      input({ key, action: kind });
      if (kind === "long") input({ key, action: "repeat" });
      input({ key, action: "release" });
    },
    /** The wheel: +1 is up (clockwise), -1 is down. */
    turn(delta) {
      const step = delta > 0 ? 1 : -1;
      for (let i = 0; i < Math.abs(delta); i++) input({ key: "encoder", action: step > 0 ? "clockwise" : "counterclockwise", delta: step });
    },
    up: (n = 1) => h.turn(n),
    down: (n = 1) => h.turn(-n),
    /** What the app has on the Bar's screens now. */
    screen: () => bar.screen(appId),
    /** Texts on one display, top to bottom then left to right. */
    texts(display = "back") {
      return bar
        .screen(appId)
        [display].filter((e) => e.type === "text")
        .sort((a, b) => a.y - b.y || a.x - b.x)
        .map((e) => e.text);
    },
    /** Waits until `check(screen)` is truthy; returns its value. Throws with the screen and logs after `timeoutMs`. */
    async waitFor(check, timeoutMs = 4000, what = "condition") {
      const end = Date.now() + timeoutMs;
      for (;;) {
        const s = bar.screen(appId);
        let v;
        try {
          v = check(s, h);
        } catch {
          v = false;
        }
        if (v) return v;
        if (Date.now() > end) {
          const dump = JSON.stringify({ front: s.front.map((e) => e.text ?? e.type), back: s.back.map((e) => e.text ?? e.type) });
          throw new Error(`timed out waiting for ${what}; screen ${dump}; logs ${JSON.stringify(logs.slice(-6))}; errors ${JSON.stringify(errors)}`);
        }
        await sleep(15);
      }
    },
    /** Waits for a text matching `re` on `display`. */
    waitText(re, display = "back", timeoutMs = 4000) {
      return h.waitFor((s) => s[display].find((e) => e.type === "text" && re.test(e.text)), timeoutMs, `${re} on the ${display}`);
    },
    /** Quiet time: waits until no draw arrived for `ms`. */
    async settle(ms = 80, timeoutMs = 3000) {
      const end = Date.now() + timeoutMs;
      let last = bar.drawn.length;
      let since = Date.now();
      while (Date.now() < end) {
        await sleep(10);
        if (bar.drawn.length !== last) {
          last = bar.drawn.length;
          since = Date.now();
        } else if (Date.now() - since >= ms) return;
      }
    },
    async stop() {
      if (!exited) {
        exited = { reason: "stopped by test", code: null };
        await worker.terminate();
      }
      await exitPromise;
    },
  };
  return h;
}
