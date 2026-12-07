// Pairing with a code, the Bar's half. See docs/pairing.md.
//
// The app makes a short code, shows it, and writes it to its own storage. The OpenClaw plugin, told the code by the
// user, finds this Bar, reads the code back over the Bar's HTTP API and writes its listener address and token into
// this app's settings. The app watches its settings and moves on as soon as they change. The app never needs to know
// where the gateway runs: the plugin tells it.
import { device } from "@shared/device";
import type { Element } from "./screen";
import { BACK, FRONT } from "./art";

/** No 0, 1, I, L or O: nothing that reads two ways on a small screen or over the phone. Same as the plugin's. */
export const CODE_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
export const CODE_LENGTH = 6;
/** A code works for ten minutes; the app makes a new one after that. */
export const CODE_TTL_MS = 10 * 60 * 1000;
/** The plugin reads this as /ext/apps_data/js_apps/<app id>/pair.json. */
export const PAIR_FILE = "/ext/data/pair.json";

export interface Pairing {
  code: string;
  /** On the Bar's clock. */
  expiresMs: number;
  /** The Bar's own address, for when the gateway can't find it on its own (other subnet, VPN, container). */
  barAddress: string;
}

export interface Link {
  address: string;
  token: string;
}

/**
 * A fresh code. The app runtime seeds Math.random the same way on every launch (the emulator gave the same code twice),
 * so the clock is mixed in through a small xorshift. The code is not a secret (docs/pairing.md), it only must differ.
 */
export function newCode(now = Date.now(), random: () => number = Math.random): string {
  let x = (Math.floor(now) ^ Math.floor(random() * 0x7fffffff) ^ 0x5bd1e995) | 0 || 1;
  let code = "";
  for (let i = 0; i < CODE_LENGTH; i++) {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    code += CODE_ALPHABET[(x >>> 0) % CODE_ALPHABET.length];
  }
  return code;
}

/** "4K7Q9M" as "4K7 Q9M": two groups of three are easier to read out. */
export function spaced(code: string): string {
  return `${code.slice(0, 3)} ${code.slice(3)}`;
}

/** Makes a fresh code and publishes it where the plugin can read it. Null when the Bar refused the write. */
export async function startPairing(now = Date.now()): Promise<Pairing | null> {
  const code = newCode(now);
  const expiresMs = now + CODE_TTL_MS;
  try {
    await device.StorageWrite(PAIR_FILE, JSON.stringify({ v: 1, code, expires_ms: expiresMs }));
  } catch (err) {
    console.error(`pairing: can't write the code: ${err instanceof Error ? err.message : String(err)}`);
    return null;
  }
  let barAddress = "";
  try {
    const wifi = await device.WifiStatusGet();
    barAddress = wifi.ip_config?.address ?? "";
  } catch {
    // Shown without an address; discovery usually finds the Bar anyway.
  }
  return { code, expiresMs, barAddress };
}

/** Takes the code down, so it can't be used once the app has moved on. */
export async function stopPairing(): Promise<void> {
  try {
    await device.StorageRemove(PAIR_FILE);
  } catch {
    // Already gone.
  }
}

/** The new link once the plugin has written one that differs from `before`, else null. */
export function changedLink(values: Record<string, unknown> | null, before: Link): Link | null {
  const address = typeof values?.address === "string" ? values.address.trim() : "";
  const token = typeof values?.token === "string" ? values.token.trim() : "";
  if (!address || !token) return null;
  return address !== before.address || token !== before.token ? { address, token } : null;
}

/**
 * Whether the back screen may show private text, from the settings as read. Fails closed (#119): when the settings
 * couldn't be read (null) or `screens` holds a value this build doesn't know, the back counts as public. A document
 * read without `screens` was never saved with it, so the settings page's own default applies: back private.
 */
export function backPrivateOf(values: Record<string, unknown> | null): boolean {
  if (!values) return false;
  const screens = values.screens;
  return screens === undefined || screens === "back_private";
}

/** FNV-1a, as 8 hex digits: enough to tell one token from another without keeping the token. */
function fingerprint(token: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < token.length; i++) {
    h ^= token.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return ("0000000" + (h >>> 0).toString(16)).slice(-8);
}

function normalAddress(address: string): string {
  return address.trim().replace(/\/+$/, "").toLowerCase();
}

/** What the app remembers of the link it trusts: the address, and a fingerprint of the token sent there. */
export function linkBinding(link: Link): string {
  return `${normalAddress(link.address)}\n${fingerprint(link.token)}`;
}

/**
 * True when the settings send a token the app already knows to another address (#151): someone who can edit the
 * settings, but not read the token, would otherwise have it sent to a host of their choosing. A new token is trusted
 * on first use; a new address for a known token needs pairing again. `stored` is a linkBinding(), or null.
 */
export function movedLink(stored: string | null, link: Link): boolean {
  if (!stored) return false;
  const cut = stored.indexOf("\n");
  if (cut < 0) return false;
  return stored.slice(cut + 1) === fingerprint(link.token) && stored.slice(0, cut) !== normalAddress(link.address);
}

/** "http://192.168.1.20:18790/x" as "192.168.1.20:18790": what the user needs to recognise a listener. */
export function hostOf(address: string): string {
  return address.trim().replace(/^[a-z][a-z0-9+.-]*:\/\//i, "").split("/")[0]!.replace(/^[^@]*@/, "");
}

const WHITE = BACK.text;
const DIM = BACK.dim;
const AMBER = BACK.text;

function text(id: string, value: string, font: string, x: number, y: number, color: string, display: "front" | "back"): Element {
  return { id, type: "text", text: value, font, x, y, align: "top_left", color, display };
}

/**
 * The back screen while pairing. The code is only ever drawn on a private back: whoever reads it first can pair a
 * gateway of their own. `p` is null when the code couldn't be made, `publicBack` when the screen faces the room.
 * `backTo` labels where Back goes: the demo, or out of the app when pairing was opened from an error screen (#120).
 */
export function pairingBack(p: Pairing | null, now = Date.now(), publicBack = false, backTo: "demo" | "quit" = "demo"): Element[] {
  const back = `Back: ${backTo}`;
  const els: Element[] = [text("p_head", "Connect your agents", "small", 2, 0, WHITE, "back")];
  if (publicBack) {
    els.push(text("p_l1", "This screen is set to public,", "small", 2, 14, AMBER, "back"));
    els.push(text("p_l2", "so it won't show a code. Set", "small", 2, 25, DIM, "back"));
    els.push(text("p_l3", "the back to private in the", "small", 2, 34, DIM, "back"));
    els.push(text("p_l4", "app's settings, then try again.", "small", 2, 43, DIM, "back"));
    els.push(text("p_hint", back, "tiny", 2, 73, DIM, "back"));
    return els;
  }
  if (!p) {
    els.push(text("p_l1", "Couldn't make a code.", "small", 2, 14, AMBER, "back"));
    els.push(text("p_hint", `Start: try again   ${back}`, "tiny", 2, 73, DIM, "back"));
    return els;
  }
  const minutes = Math.max(0, Math.ceil((p.expiresMs - now) / 60000));
  els.push(text("p_l1", "Tell your OpenClaw agent:", "small", 2, 12, DIM, "back"));
  els.push(text("p_code", `pair ${spaced(p.code)}`, "large", 2, 22, WHITE, "back"));
  els.push(text("p_l2", p.barAddress ? `Bar address: ${p.barAddress}` : "Bar address: not on Wi-Fi", "small", 2, 45, DIM, "back"));
  els.push(text("p_l3", minutes > 0 ? `Code works for ${minutes} min` : "New code...", "small", 2, 56, DIM, "back"));
  els.push(text("p_hint", `Start: new code   ${back}`, "tiny", 2, 73, DIM, "back"));
  return els;
}

/** The front while pairing: the room only learns that the Bar is being set up. Never the code. */
export function pairingFront(): Element[] {
  return [text("f_l1", "Pairing", "bold", 2, -1, FRONT.warn, "front"), text("f_l2", "see back", "small", 2, 8, FRONT.dim, "front")];
}
