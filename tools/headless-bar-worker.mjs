// The firmware's JS globals for one run of the built Bar app, inside a worker thread (see headless-bar.mjs).
import { parentPort, workerData } from "node:worker_threads";
import { pathToFileURL } from "node:url";
import { join } from "node:path";

const { scriptsDir, barUrl, timeScale, fetchTimeoutMs, storage: initialStorage, scaleClock } = workerData;
const post = (m) => parentPort.postMessage(m);
const realSetTimeout = globalThis.setTimeout;
const realClearTimeout = globalThis.clearTimeout;
const realSetInterval = globalThis.setInterval;
const realClearInterval = globalThis.clearInterval;
const realFetch = globalThis.fetch;

// ---- console ----
const fmt = (args) => args.map((a) => (typeof a === "string" ? a : a instanceof Error ? a.message : JSON.stringify(a))).join(" ");
globalThis.console = {
  log: (...a) => post({ type: "log", level: "log", text: fmt(a) }),
  info: (...a) => post({ type: "log", level: "info", text: fmt(a) }),
  warn: (...a) => post({ type: "log", level: "warn", text: fmt(a) }),
  error: (...a) => post({ type: "log", level: "error", text: fmt(a) }),
  debug: (...a) => post({ type: "log", level: "debug", text: fmt(a) }),
};

// ---- timers: real ones, `timeScale` times faster; every requested delay is reported ----
globalThis.setTimeout = (fn, ms = 0, ...args) => {
  post({ type: "timer", kind: "timeout", ms });
  return realSetTimeout(fn, Math.max(0, ms / timeScale), ...args);
};
globalThis.setInterval = (fn, ms = 0, ...args) => {
  post({ type: "timer", kind: "interval", ms });
  return realSetInterval(fn, Math.max(1, ms / timeScale), ...args);
};
globalThis.clearTimeout = (t) => realClearTimeout(t);
globalThis.clearInterval = (t) => realClearInterval(t);

// ---- Date.now: optionally as fast as the timers, for behaviour that compares times (the character falls asleep after
// 5 min without input). Off by default: a fast clock would stamp a block start in the Bar's future.
if (scaleClock) {
  const realNow = Date.now;
  const start = realNow();
  Date.now = () => Math.round(start + (realNow() - start) * timeScale);
}

// ---- localStorage: what the Bar kept for this app; every write is reported so the next run sees it ----
const store = new Map(Object.entries(initialStorage ?? {}));
globalThis.localStorage = {
  getItem: (k) => (store.has(String(k)) ? store.get(String(k)) : null),
  setItem: (k, v) => {
    store.set(String(k), String(v));
    post({ type: "storage", key: String(k), value: String(v) });
  },
  removeItem: (k) => {
    store.delete(String(k));
    post({ type: "storage", key: String(k), value: null });
  },
  clear: () => {
    for (const k of store.keys()) post({ type: "storage", key: k, value: null });
    store.clear();
  },
};

// ---- fetch ----
const BAR_SELF = /^https?:\/\/(localhost|127\.0\.0\.1)(:80)?\//i;
globalThis.fetch = (input, init = {}) => {
  // The firmware's fetch is a promise that rejects with a string, never throws synchronously.
  return (async () => {
    if (init && Object.prototype.hasOwnProperty.call(init, "headers") && init.headers === undefined) throw "Headers is not an object";
    let url = typeof input === "string" ? input : String(input?.url ?? input);
    if (BAR_SELF.test(url)) url = url.replace(BAR_SELF, `${barUrl}/`);
    const headers = new Headers(init.headers ?? {});
    headers.set("X-busybar-fetch", "js");
    try {
      return await realFetch(url, { method: init.method ?? "GET", headers, body: init.body, redirect: "manual", signal: AbortSignal.timeout(fetchTimeoutMs) });
    } catch (err) {
      if (err?.name === "TimeoutError" || err?.name === "AbortError") throw "Inactivity timeout";
      throw "Failed to connect to server";
    }
  })();
};

// ---- listen("input") ----
let handler = null;
let keepAlive = null;
globalThis.listen = (type, fn) => {
  if (type !== "input") throw new TypeError(`unknown event type ${type}`);
  if (typeof fn !== "function") throw new TypeError("handler must be a function");
  if (handler) throw new TypeError("a handler is already attached");
  handler = fn;
  // A bound listener keeps the app alive, as on the Bar.
  keepAlive = realSetInterval(() => {}, 1 << 30);
  post({ type: "listen", bound: true });
  let done = false;
  return () => {
    if (done) return;
    done = true;
    handler = null;
    realClearInterval(keepAlive);
    keepAlive = null;
    post({ type: "listen", bound: false });
  };
};

parentPort.on("message", (m) => {
  if (m.type !== "input" || !handler) return;
  try {
    handler(m.event);
  } catch (err) {
    post({ type: "error", text: `input handler threw: ${err?.stack ?? err}` });
  }
});
// The port does not keep the app alive; only the app's own listener, timers and fetches do.
parentPort.unref();

process.on("unhandledRejection", (reason) => post({ type: "error", text: `unhandled rejection: ${reason?.stack ?? reason}` }));
process.on("uncaughtException", (err) => post({ type: "error", text: `uncaught: ${err?.stack ?? err}` }));

await import(pathToFileURL(join(scriptsDir, "main.js")).href);
