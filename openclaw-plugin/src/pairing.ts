// Pairing with a code: the Clawback app shows a short code, the user tells their agent, and the plugin finds that
// Bar and writes its own listener address and token into the app's settings. See docs/pairing.md.
//
// Only one direction has to work for this: the gateway must reach the Bar's HTTP API, which it needs anyway to watch
// the focus timer. The Bar never has to find the gateway; the plugin tells it where to call back.
import { connect } from "node:net";

/** The Clawback app on the Bar. Its id is permanent once published. */
export const APP_ID = "io.github.kitiyeung.clawback";
/** Where the app's own `/ext/data/pair.json` lives, seen from outside the app (firmware js_app_common.h). */
export const PAIR_FILE = `/ext/apps_data/js_apps/${APP_ID}/pair.json`;
/** No 0, 1, I, L or O: nothing that reads two ways on a small screen or over the phone. */
export const CODE_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
export const CODE_LENGTH = 6;

/** The code as the app stores it, or null when `input` can't be one. Spaces, dashes and case don't matter. */
export function normalizeCode(input: string): string | null {
  const code = input.toUpperCase().replace(/[\s\-_.]/g, "");
  if (code.length !== CODE_LENGTH) return null;
  for (const c of code) if (!CODE_ALPHABET.includes(c)) return null;
  return code;
}

/**
 * The address without a `user:pass@` part. It would only end up in logs and messages: the Bar's API takes a token
 * header, and fetch refuses URLs with credentials anyway.
 */
export function withoutUserinfo(address: string): string {
  return address.replace(/^([a-z][a-z0-9+.-]*:\/\/)?[^/?#]*@/i, "$1");
}

/** A Bar address as a base URL: `192.168.1.30` becomes `http://192.168.1.30`. Empty stays empty. */
export function normalizeBarAddress(input: string): string {
  const trimmed = withoutUserinfo(input.trim()).replace(/\/+$/, "");
  if (!trimmed) return "";
  return /^https?:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
}

/**
 * True for an address on a local network: private, link-local, loopback or CGNAT (VPNs such as Tailscale) IPs, IPv6
 * ULA and link-local, and names that only resolve locally. A Bar lives on such a network; an address on the internet
 * that reaches the tool through a message is far more likely to be someone fishing for the listener token.
 */
export function isLocalAddress(baseUrl: string): boolean {
  let host: string;
  try {
    host = new URL(baseUrl).hostname.toLowerCase().replace(/^\[|\]$/g, "");
  } catch {
    return false;
  }
  const v4 = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(host);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    return a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127);
  }
  if (host.includes(":")) return host === "::1" || /^f[cd]/.test(host) || /^fe[89ab]/.test(host);
  return host === "localhost" || !host.includes(".") || /\.(local|lan|home\.arpa|internal)$/.test(host);
}

/** The base URL the Bar should call: the configured public URL, else this machine's address on the Bar's network. */
export function listenerUrlFor(publicUrl: string, listenHost: string, localAddress: string, port: number): string {
  if (publicUrl.trim()) return publicUrl.trim().replace(/\/+$/, "");
  const wildcard = listenHost === "" || listenHost === "0.0.0.0" || listenHost === "::";
  let host = wildcard ? localAddress : listenHost;
  // An IPv4 peer reached over a dual-stack socket shows up as ::ffff:a.b.c.d.
  host = host.replace(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i, "$1");
  if (host.includes(":")) host = `[${host}]`;
  return `http://${host}:${port}`;
}

/** The local address this machine uses to reach `baseUrl`: the one the Bar can answer to. */
export function localAddressTo(baseUrl: string, timeoutMs = 3000): Promise<string> {
  const url = new URL(baseUrl);
  const port = url.port ? Number(url.port) : url.protocol === "https:" ? 443 : 80;
  const host = url.hostname.replace(/^\[|\]$/g, "");
  return new Promise((resolve, reject) => {
    const socket = connect({ host, port, timeout: timeoutMs });
    socket.once("connect", () => {
      const address = socket.localAddress ?? "";
      socket.destroy();
      if (address) resolve(address);
      else reject(new Error("no local address"));
    });
    socket.once("timeout", () => {
      socket.destroy();
      reject(new Error("timed out"));
    });
    socket.once("error", (err) => {
      socket.destroy();
      reject(err);
    });
  });
}

export interface PairRequest {
  /** What the user read off the Bar. */
  code: string;
  /** An address the user gave for the Bar, if any. */
  bar?: string;
  /** The plugin's configured Bar address, if any. */
  configuredBar: string;
  /** Token for a Bar whose HTTP API is locked (sent as X-API-Token). */
  barToken: string;
  listenerToken: string;
  listenerPort: number;
  listenHost: string;
  /** Set when the Bar reaches the listener through a relay or another name. */
  publicUrl: string;
}

export interface PairDeps {
  fetch: typeof fetch;
  /** Bars found on the local network. */
  discover: () => Promise<string[]>;
  localAddressTo: (baseUrl: string) => Promise<string>;
}

export type PairResult =
  | { ok: true; bar: string; listener: string }
  | {
      ok: false;
      reason: "bad_code" | "not_found" | "expired" | "locked" | "unreachable" | "refused" | "ambiguous" | "not_local";
      message: string;
    };

/** The app's pair.json is a few dozen bytes; anything much larger is not a Bar. */
const PAIR_FILE_MAX = 4096;

/** The body as text, or an error past `max` bytes, so a device that answers with a huge body can't fill memory. */
async function limitedText(res: Response, max: number): Promise<string> {
  if (Number(res.headers.get("content-length") ?? 0) > max) throw new Error("too large");
  const reader = res.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => undefined);
      throw new Error("too large");
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

type Probe = { found: "match" | "expired" | "other" | "none" | "locked" | "unreachable" };

function obj(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

export async function pair(req: PairRequest, deps: PairDeps): Promise<PairResult> {
  const code = normalizeCode(req.code);
  if (!code) {
    return { ok: false, reason: "bad_code", message: `A pairing code is ${CODE_LENGTH} letters and digits, like 4K7 Q9M.` };
  }
  // The Bar's API token only ever goes to the configured Bar: an address in a chat message or an mDNS answer can
  // come from someone else.
  const configured = normalizeBarAddress(req.configuredBar);
  const given = normalizeBarAddress(req.bar ?? "");
  if (given && given !== configured && !isLocalAddress(given)) {
    return {
      ok: false,
      reason: "not_local",
      message: `${given} is not on a local network. To pair a Bar there, set plugins.entries.busybar.config.bar.address to it first.`,
    };
  }
  let headers: Record<string, string> = {};
  const timeout = () => AbortSignal.timeout(5000);
  // A redirect is a failure (a 3xx is not ok): following it would send the tokens to wherever it points.
  const fetch: typeof deps.fetch = (url, init) => deps.fetch(url, { ...init, redirect: "manual" });

  async function probe(bar: string): Promise<Probe> {
    let res: Response;
    try {
      res = await fetch(`${bar}/api/storage/read?path=${encodeURIComponent(PAIR_FILE)}`, { headers, signal: timeout() });
    } catch {
      return { found: "unreachable" };
    }
    if (res.status === 401 || res.status === 403) return { found: "locked" };
    if (!res.ok) return { found: "none" };
    let file: Record<string, unknown>;
    try {
      file = obj(JSON.parse(await limitedText(res, PAIR_FILE_MAX)));
    } catch {
      return { found: "none" };
    }
    if (file.code !== code) return { found: "other" };
    // The expiry is on the Bar's clock, so it is compared with the Bar's clock.
    const expires = typeof file.expires_ms === "number" ? file.expires_ms : 0;
    let now = Date.now();
    try {
      const t = await fetch(`${bar}/api/time`, { headers, signal: timeout() });
      const parsed = Date.parse(String(obj(await t.json()).timestamp));
      if (Number.isFinite(parsed)) now = parsed;
    } catch {
      // Fall back to this machine's clock.
    }
    return { found: expires > now ? "match" : "expired" };
  }

  async function write(bar: string): Promise<PairResult> {
    let local: string;
    try {
      local = await deps.localAddressTo(bar);
    } catch (err) {
      return { ok: false, reason: "unreachable", message: `Found the Bar at ${bar} but couldn't open a connection to it: ${String(err)}` };
    }
    const listener = listenerUrlFor(req.publicUrl, req.listenHost, local, req.listenerPort);
    const path = `${bar}/api/apps/settings?app_id=${encodeURIComponent(APP_ID)}`;
    const read = async () => {
      const current = await fetch(path, { headers, signal: timeout() });
      if (!current.ok) throw new Error(`reading settings: HTTP ${current.status}`);
      return obj(await current.json());
    };
    const save = (doc: Record<string, unknown>, keep: Record<string, unknown>) => {
      // Only fields the document has: the firmware wants every field of the schema and drops unknown ones.
      const values = obj(doc.values);
      for (const key of Object.keys(values)) if (key in keep) values[key] = keep[key];
      Object.assign(values, { address: listener, token: req.listenerToken, demo: false });
      return fetch(path, {
        method: "PUT",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ version: doc.version, values }),
        signal: timeout(),
      });
    };
    try {
      const doc = await read();
      const kept = { ...obj(doc.values) };
      let put = await save(doc, kept);
      if (put.status === 400) {
        // A document saved by an older version of the app can lack newer fields, and the firmware refuses it as a
        // whole. Reset it to the schema's defaults, then carry the user's own values over.
        const reset = await fetch(path, { method: "DELETE", headers, signal: timeout() });
        if (!reset.ok) throw new Error(`resetting settings: HTTP ${reset.status}`);
        put = await save(await read(), kept);
      }
      if (!put.ok) throw new Error(`saving settings: HTTP ${put.status}`);
    } catch (err) {
      return { ok: false, reason: "refused", message: `The Bar at ${bar} showed the code but didn't take the settings (${err instanceof Error ? err.message : String(err)}).` };
    }
    return { ok: true, bar, listener };
  }

  const tried = new Set<string>();
  let expired = false;
  let locked = false;
  const unreachable: string[] = [];
  /** Every Bar in `bars` that shows the code. */
  const matching = async (bars: string[]): Promise<string[]> => {
    const matches: string[] = [];
    for (const raw of bars) {
      const bar = normalizeBarAddress(raw);
      if (!bar || tried.has(bar)) continue;
      tried.add(bar);
      headers = req.barToken && bar === configured ? { "X-API-Token": req.barToken } : {};
      const result = await probe(bar);
      if (result.found === "match") matches.push(bar);
      if (result.found === "expired") expired = true;
      if (result.found === "locked") locked = true;
      if (result.found === "unreachable") unreachable.push(bar);
    }
    return matches;
  };

  // A Bar the user named wins. Otherwise every Bar discovery finds is asked, and exactly one may show the code:
  // anyone on the network can answer mDNS, so two answers mean someone is pretending.
  const named = await matching([given, configured]);
  const candidates = named.length > 0 ? named : await matching(await deps.discover().catch(() => []));
  if (candidates.length > 1) {
    return {
      ok: false,
      reason: "ambiguous",
      message: `More than one device answered with that code (${candidates.join(", ")}). Give me the Bar's address, shown under the code.`,
    };
  }
  if (candidates.length === 1) {
    headers = req.barToken && candidates[0] === configured ? { "X-API-Token": req.barToken } : {};
    return write(candidates[0]!);
  }

  if (expired) {
    return { ok: false, reason: "expired", message: "That code has expired. Open Connect on the Bar again for a fresh one." };
  }
  if (locked) {
    return {
      ok: false,
      reason: "locked",
      message: "The Bar's HTTP API is locked. Set plugins.entries.busybar.config.bar.token to one of its API tokens, then try again.",
    };
  }
  if (req.bar && unreachable.includes(normalizeBarAddress(req.bar))) {
    return { ok: false, reason: "unreachable", message: `Can't reach a Bar at ${normalizeBarAddress(req.bar)} from this gateway.` };
  }
  return {
    ok: false,
    reason: "not_found",
    message:
      tried.size === 0
        ? "No Bar found on this network. Give me the Bar's address: it is shown under the code."
        : "No Bar is showing that code. Check it, or give me the Bar's address (shown under the code).",
  };
}
