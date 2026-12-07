// Runs src/main.ts as the Bar would, against a fake Bar: `listen` hands the tests the input handler, `fetch` answers
// the Bar's HTTP API from `routes`, and the test's mock timers stand in for the Bar's clock.
//
// A route is keyed "METHOD path" (path after /api/, without the query) and returns the JSON body, or throws for an
// HTTP 500; it may return a promise the test resolves later, to hold a request in flight.
let runs = 0;

const flushOnce = () => new Promise((resolve) => setImmediate(resolve));

/** Lets every pending promise settle. */
export async function flush() {
  for (let i = 0; i < 20; i++) await flushOnce();
}

/**
 * Starts the app. `t` is the test context (its mock timers must be enabled for setTimeout and Date); `routes`
 * overrides the default answers. Returns the controls the tests use.
 */
export async function boot(t, { settings = { values: { story: false } }, routes = {} } = {}) {
  let handler = null;
  let unbound = false;
  const shown = new Map();
  const requests = [];
  const files = new Map();
  const defaults = {
    "POST display/draw": (body) => {
      for (const e of body.elements) shown.set(e.id, e);
      return {};
    },
    "DELETE display/draw": (body) => {
      if (body.element_ids) for (const id of body.element_ids) shown.delete(id);
      else shown.clear();
      return {};
    },
    "GET apps/settings": () => (typeof settings === "function" ? settings() : settings),
    "POST storage/write": (body, query) => {
      files.set(query.get("path"), body);
      return null;
    },
    "DELETE storage/remove": (_body, query) => {
      files.delete(query.get("path"));
      return {};
    },
    "GET wifi/status": () => ({ ip_config: { address: "10.0.0.2" } }),
    "POST audio/play": () => ({}),
    "GET busy/snapshot": () => ({}),
  };
  const all = { ...defaults, ...routes };
  t.mock.method(globalThis, "fetch", async (url, init = {}) => {
    const u = new URL(String(url));
    const method = init.method ?? "GET";
    const path = u.pathname.replace(/^\/api\//, "");
    const key = `${method} ${path}`;
    const body = typeof init.body === "string" && init.body.startsWith("{") ? JSON.parse(init.body) : init.body;
    requests.push(key);
    const route = all[key];
    if (!route) throw "Failed to connect to server";
    try {
      const out = await route(body, u.searchParams, files);
      const raw = out === null || out === undefined ? "" : JSON.stringify(out);
      return { ok: true, status: 200, headers: new Headers(), text: async () => raw, json: async () => out };
    } catch (err) {
      const raw = String(err);
      return { ok: false, status: 500, headers: new Headers(), text: async () => raw, json: async () => ({}) };
    }
  });
  t.mock.method(console, "error", () => undefined);
  globalThis.listen = (_type, h) => {
    handler = h;
    return () => {
      unbound = true;
    };
  };
  await import(`../src/main.ts?run=${++runs}`);
  await flush();
  const app = {
    requests,
    files,
    /** Every text drawn on the given display now. */
    texts(display) {
      return [...shown.values()].filter((e) => e.type === "text" && (!display || e.display === display)).map((e) => e.text);
    },
    get unbound() {
      return unbound;
    },
    async press(key, action = "short") {
      handler(key === "encoder" ? { key, action: action === "short" ? "clockwise" : action, delta: action === "counterclockwise" ? -1 : 1 } : { key, action });
      await flush();
    },
    async turn(delta) {
      handler({ key: "encoder", action: delta > 0 ? "clockwise" : "counterclockwise", delta });
      await flush();
    },
    async tick(ms) {
      t.mock.timers.tick(ms);
      await flush();
    },
  };
  return app;
}

/** A promise with its resolve and reject, to hold a request open. */
export function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}
