// The plugin's own small HTTP listener (docs/contract.md), so the gateway itself stays on loopback. The Bar app reads
// the debrief from it with its token. Scripts, CI jobs and agent hooks post to that debrief with a second, post-only
// token: it can post a note, ask a question and fetch the answer to its own questions, nothing else.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { createHash, timingSafeEqual } from "node:crypto";
import { networkInterfaces } from "node:os";
import { choiceProblem } from "./store.js";

export interface ListenerHandlers {
  debrief(): Record<string, unknown>;
  answer(id: string, choice: number): Promise<boolean>;
  dismiss(id: string): boolean;
  acceptNext(id: string): boolean;
  /** A note for the debrief from a script. Answers with the new item's id and what the Bar is doing now. */
  post(from: string, text: string): { id: string; state: string };
  /** A question from a script, answered on the Bar and fetched back with `outcome`. Null when too many asks wait. */
  ask(from: string, text: string, choices: string[]): { id: string; state: string } | null;
  outcome(id: string): Record<string, unknown> | null;
}

/** Limits for what scripts send: the same ones the agent tools have. */
export const POST_TEXT_MAX = 300;
export const FROM_MAX = 16;
export const CHOICE_MAX = 16;

/** `from` names the sender on the Bar; a script that gives none is "script". */
function sender(value: unknown): string | null {
  if (value === undefined) return "script";
  return typeof value === "string" && value.trim() && value.length <= FROM_MAX ? value.trim() : null;
}

function message(value: unknown): string | null {
  return typeof value === "string" && value.trim() && value.length <= POST_TEXT_MAX ? value : null;
}

function choices(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.length < 2 || value.length > 4) return null;
  const out = value.map((c) => (typeof c === "string" && c.trim() && c.length <= CHOICE_MAX ? c.trim() : null));
  return out.every((c) => c !== null) ? (out as string[]) : null;
}

const MAX_BODY = 2048;
/** Slow or stuck clients are cut off; the Bar's own requests finish well within this. */
const REQUEST_TIMEOUT_MS = 10_000;

function send(res: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json",
    "content-length": Buffer.byteLength(text),
    "cache-control": "no-store",
    // The Bar speaks HTTP/1.0 and reads to the end of the body.
    connection: "close",
  });
  res.end(text);
}

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/**
 * A tiny page for a human at GET /: proof that the plugin runs and is reachable from where the browser is, and how
 * to connect the Bar app. It never shows the token, the Bar's state or anything from the debrief.
 */
function page(host: string): string {
  const address = host ? `http://${escapeHtml(host)}` : "this page's address";
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>BUSY Bar plugin</title><style>body{font:16px/1.5 system-ui,sans-serif;max-width:36rem;margin:2rem auto;padding:0 1rem}code{background:#8882;padding:0 .3em;border-radius:4px}</style></head>
<body><h1>BUSY Bar plugin for OpenClaw is running</h1>
<p>This is its listener for the BUSY Bar app. If you can read this page on a device on the Bar's network, the Bar can reach it too.</p>
<p>To connect: open the Bar's web page, then Apps, then the Clawback settings, and set</p>
<ul><li><b>Listener address</b>: <code>${address}</code></li>
<li><b>Token</b>: ask your OpenClaw agent for <code>busybar_status</code>. Only the owner sees it.</li></ul>
<p>Emulator on the same computer as this gateway: run <code>busy-emulator allow-local &lt;port&gt;</code> first.</p>
</body></html>`;
}

function sendPage(res: ServerResponse, host: string): void {
  const text = page(host);
  res.writeHead(200, {
    "content-type": "text/html; charset=utf-8",
    "content-length": Buffer.byteLength(text),
    "cache-control": "no-store",
    "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'",
    "x-content-type-options": "nosniff",
    connection: "close",
  });
  res.end(text);
}

const digest = (value: string) => createHash("sha256").update(value, "utf8").digest();

function bearer(req: IncomingMessage): string {
  const header = req.headers.authorization ?? "";
  return header.startsWith("Bearer ") ? header.slice(7).trim() : "";
}

/**
 * Compares fixed-length digests, so neither the token's characters nor its length leak through timing.
 * No CORS headers are ever sent: a web page can't read the answers, and a browser's request with an Authorization
 * header fails its preflight, so nothing here needs CORS.
 */
function matches(given: string, token: string): boolean {
  return given !== "" && token !== "" && timingSafeEqual(digest(given), digest(token));
}

/** Who is calling: the Bar's token reaches every route, the post token only post, ask and its own asks' answers. */
type Caller = "bar" | "post" | null;

function caller(req: IncomingMessage, token: string, postToken: string): Caller {
  const given = bearer(req);
  // Read at each request: a rotated token works at once and the old one stops.
  // Both are always compared, so the timing doesn't say which one (if any) matched.
  const bar = matches(given, token);
  const post = matches(given, postToken);
  return bar ? "bar" : post ? "post" : null;
}

/** How many asks made with the post token are remembered for GET /ask: the store keeps as many outcomes. */
const POST_ASKS_KEPT = 50;

/** The parsed JSON object, null for anything else, or "too_large" past MAX_BODY (checked up front when declared). */
function readBody(req: IncomingMessage): Promise<Record<string, unknown> | null | "too_large"> {
  return new Promise((resolve) => {
    if (Number(req.headers["content-length"] ?? 0) > MAX_BODY) return resolve("too_large");
    let size = 0;
    const chunks: Buffer[] = [];
    const onData = (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        // Stop buffering and drain the rest; the answer closes the connection.
        chunks.length = 0;
        req.off("data", onData);
        req.resume();
        resolve("too_large");
        return;
      }
      chunks.push(chunk);
    };
    req.on("data", onData);
    req.on("end", () => {
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
        resolve(parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null);
      } catch {
        resolve(null);
      }
    });
    req.on("error", () => resolve(null));
  });
}

/**
 * `token` is the Bar's and reaches every route. `postToken` (empty: none) reaches only POST /post, POST /ask and
 * GET /ask for the asks it made itself; everything else answers it 403.
 */
export function createListener(token: string | (() => string), handlers: ListenerHandlers, log: (msg: string) => void, postToken: string | (() => string) = ""): Server {
  const barToken = typeof token === "function" ? token : () => token;
  const scriptToken = typeof postToken === "function" ? postToken : () => postToken;
  /** Ask ids made with the post token, newest last; only these can be read back with it. Kept in memory only. */
  const postAsks = new Set<string>();
  const server = createServer((req, res) => {
    void (async () => {
      const path = (req.url ?? "/").split("?")[0];
      if (req.method === "GET" && path === "/busybar/v1/health") return send(res, 200, { ok: true, v: 1 });
      if (req.method === "GET" && path === "/") return sendPage(res, req.headers.host ?? "");
      if (!path?.startsWith("/busybar/v1/")) return send(res, 404, { error: "not_found" });
      const who = caller(req, barToken(), scriptToken());
      if (who === null) return send(res, 401, { error: "unauthorized" });
      const scriptRoute =
        (req.method === "POST" && (path === "/busybar/v1/post" || path === "/busybar/v1/ask")) ||
        (req.method === "GET" && path === "/busybar/v1/ask");
      if (who === "post" && !scriptRoute) return send(res, 403, { error: "forbidden" });

      if (req.method === "GET" && path === "/busybar/v1/debrief") return send(res, 200, handlers.debrief());
      if (req.method === "GET" && path === "/busybar/v1/ask") {
        const id = new URLSearchParams((req.url ?? "").split("?")[1] ?? "").get("id") ?? "";
        if (!id) return send(res, 400, { error: "bad_request" });
        // The post token reads only its own asks; someone else's is not found rather than forbidden, so ids don't leak.
        if (who === "post" && !postAsks.has(id)) return send(res, 404, { error: "not_found" });
        const outcome = handlers.outcome(id);
        return outcome ? send(res, 200, { id, ...outcome }) : send(res, 404, { error: "not_found" });
      }
      if (req.method !== "POST") return send(res, 404, { error: "not_found" });

      const body = await readBody(req);
      if (body === "too_large") return send(res, 400, { error: "bad_request" });
      if (path === "/busybar/v1/post" || path === "/busybar/v1/ask") {
        const from = sender(body?.from);
        const what = message(body?.text);
        if (!from || !what) return send(res, 400, { error: "bad_request" });
        if (path === "/busybar/v1/post") return send(res, 200, { ok: true, ...handlers.post(from, what) });
        const picks = choices(body?.choices);
        if (!picks) return send(res, 400, { error: "bad_request" });
        const problem = choiceProblem(picks);
        if (problem) return send(res, 400, { error: "bad_request", message: problem });
        const asked = handlers.ask(from, what, picks);
        // Refused, not queued: the oldest ask is never dropped to make room. Retry once the user has answered some.
        if (!asked) return send(res, 429, { error: "too_many_asks" });
        if (who === "post") {
          postAsks.add(asked.id);
          if (postAsks.size > POST_ASKS_KEPT) postAsks.delete(postAsks.values().next().value!);
        }
        return send(res, 200, { ok: true, ...asked });
      }

      const id = typeof body?.id === "string" ? body.id : "";
      if (!id) return send(res, 400, { error: "bad_request" });
      let ok = false;
      if (path === "/busybar/v1/answer") {
        if (typeof body?.choice !== "number") return send(res, 400, { error: "bad_request" });
        ok = await handlers.answer(id, body.choice);
      } else if (path === "/busybar/v1/dismiss") {
        ok = handlers.dismiss(id);
      } else if (path === "/busybar/v1/next") {
        ok = handlers.acceptNext(id);
      } else {
        return send(res, 404, { error: "not_found" });
      }
      return ok ? send(res, 200, { ok: true }) : send(res, 404, { error: "not_found" });
    })().catch((err: unknown) => {
      log(`listener error: ${err instanceof Error ? err.message : String(err)}`);
      if (!res.headersSent) send(res, 500, { error: "internal" });
    });
  });
  server.requestTimeout = REQUEST_TIMEOUT_MS;
  server.headersTimeout = REQUEST_TIMEOUT_MS;
  return server;
}

/**
 * Addresses the Bar app could use to reach the listener. A wildcard bind ("0.0.0.0", "::") is not an address anyone
 * can dial, so it is expanded to this machine's non-internal IPv4 addresses. Nothing here assumes a network: every
 * interface is offered and the user picks the one their Bar is on.
 */
export function listenerAddresses(host: string, port: number, nets = networkInterfaces()): string[] {
  if (host !== "0.0.0.0" && host !== "::" && host !== "") return [`http://${host.includes(":") ? `[${host}]` : host}:${port}`];
  const out: string[] = [];
  for (const list of Object.values(nets)) {
    for (const net of list ?? []) {
      if (net.family === "IPv4" && !net.internal) out.push(`http://${net.address}:${port}`);
    }
  }
  return out.length > 0 ? out : [`http://127.0.0.1:${port}`];
}
