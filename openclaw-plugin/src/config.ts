// Plugin settings with their defaults. The schema the gateway validates is in openclaw.plugin.json; this file reads
// the resolved values defensively, so a missing block still gives a working plugin.
import { withoutUserinfo } from "./pairing.js";
import { PACKS, type PackLevel } from "./rules.js";

/** What a focus slot on the Bar means for agents. */
export type Preset = "deep_work" | "urgent_only" | "off";

export interface BusybarConfig {
  bar: {
    /** The Bar's address on its network, e.g. http://192.168.1.30. Empty: no watcher, state stays unknown. */
    address: string;
    /** Optional token for a Bar whose HTTP API is locked (sent as X-API-Token). */
    token: string;
    pollSeconds: number;
  };
  listen: {
    host: string;
    port: number;
    /** The Bar app's token: reaches every route. Empty: generated once and kept in the plugin's state folder. */
    token: string;
    /** For scripts, CI and hooks: only post, ask and the answers to its own asks. Empty: generated like `token`. */
    postToken: string;
    /** The address the Bar should call, when it reaches the listener through a relay or proxy. Empty: worked out. */
    publicUrl: string;
  };
  presets: {
    busy: Preset;
    custom: Preset;
    onCall: Preset;
  };
  /** Gets through in every preset: what you told an agent to allow. */
  allow: {
    to: string[];
    channels: string[];
  };
  /** Also gets through in Urgent only. */
  urgent: {
    to: string[];
    keywords: string[];
  };
  /** Send held messages where they were headed when the block ends. */
  releaseOnEnd: boolean;
  /** Tell agents about the focus block in their prompt. */
  focusContext: boolean;
  /** Minutes after the user (commands.ownerAllowFrom) writes to an agent during which its reply there is not held; 0 holds it. */
  engagedMinutes: number;
  /** IANA time zone for the ledger's day and the times agents and auto-replies see. Empty: the gateway's own. */
  timeZone: string;
  /** Opt-in keyword packs (rules.ts PACKS): off, or the level their words break through at. */
  packs: Record<string, PackLevel>;
  /** A short reply to people who write directly while you focus. Off by default: it speaks to others for you. */
  autoReply: {
    enabled: boolean;
    /** Placeholders: {name}, {until} (10:25, or "the block ends"), {minutes}, {title} (only with revealTitle). */
    text: string;
    name: string;
    /** Put the block's title in {title}. Off: {title} is empty, so the title never leaves the Bar. */
    revealTitle: boolean;
    /** Sender ids never auto-replied to, such as your own ids on each channel. */
    except: string[];
  };
}

export const DEFAULTS: BusybarConfig = {
  bar: { address: "", token: "", pollSeconds: 10 },
  listen: { host: "0.0.0.0", port: 18790, token: "", postToken: "", publicUrl: "" },
  presets: { busy: "deep_work", custom: "urgent_only", onCall: "deep_work" },
  allow: { to: [], channels: [] },
  urgent: { to: [], keywords: ["urgent", "asap", "emergency", "blocked", "approval needed"] },
  releaseOnEnd: true,
  focusContext: true,
  engagedMinutes: 10,
  timeZone: "",
  packs: Object.fromEntries(Object.keys(PACKS).map((name) => [name, "off" as PackLevel])),
  autoReply: { enabled: false, text: "Focused until {until}. I'll pass this on after.", name: "", revealTitle: false, except: [] },
};

function validTimeZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat("en", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

/** Shortest listener token used from the config. */
export const MIN_TOKEN = 16;

const PRESETS: readonly Preset[] = ["deep_work", "urgent_only", "off"];

function obj(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function str(value: unknown, fallback: string): string {
  return typeof value === "string" ? value.trim() : fallback;
}

function num(value: unknown, fallback: number, min: number, max: number): number {
  return typeof value === "number" && Number.isFinite(value) ? Math.min(max, Math.max(min, Math.round(value))) : fallback;
}

function list(value: unknown, fallback: string[]): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string" && v.trim() !== "").map((v) => v.trim()) : fallback;
}

function preset(value: unknown, fallback: Preset): Preset {
  return PRESETS.includes(value as Preset) ? (value as Preset) : fallback;
}

function packLevel(value: unknown): PackLevel {
  return value === "allow" || value === "urgent" ? value : "off";
}

function bool(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

export function readConfig(raw: unknown): BusybarConfig {
  return checkConfig(raw).config;
}

/** The resolved settings, and plain-language warnings about values that were fixed or ignored (logged once at start). */
export function checkConfig(raw: unknown): { config: BusybarConfig; warnings: string[] } {
  const warnings: string[] = [];
  const o = obj(raw);
  let timeZone = str(o.timeZone, DEFAULTS.timeZone);
  if (timeZone && !validTimeZone(timeZone)) {
    warnings.push(`timeZone "${timeZone}" is not a time zone this system knows (use an IANA name such as "Europe/Berlin"); using the gateway's own`);
    timeZone = "";
  }
  const config = { ...baseConfig(o), timeZone };
  config.bar.address = checkAddress(config.bar.address, warnings);
  // A short token could be guessed by anyone on the network, so it is not used: a generated one takes its place.
  if (config.listen.token && config.listen.token.length < MIN_TOKEN) {
    warnings.push(`listen.token is shorter than ${MIN_TOKEN} characters, so it is ignored and a generated token is used. Leave it empty, or set a longer one.`);
    config.listen.token = "";
  }
  if (config.listen.postToken && config.listen.postToken.length < MIN_TOKEN) {
    warnings.push(`listen.postToken is shorter than ${MIN_TOKEN} characters, so it is ignored and a generated token is used. Leave it empty, or set a longer one.`);
    config.listen.postToken = "";
  }
  if (config.listen.postToken && config.listen.postToken === config.listen.token) {
    warnings.push("listen.postToken is the same as listen.token, so scripts get the Bar's full access; leave listen.postToken empty to get a separate one.");
  }
  if (/^(127\.|localhost$|::1$)/i.test(config.listen.host)) {
    warnings.push(`listen.host is ${config.listen.host}: only this computer can reach the listener (the emulator here, after busy-emulator allow-local). A real Bar needs 0.0.0.0 or this machine's LAN address.`);
  }
  return { config, warnings };
}

/** "192.168.1.30" becomes "http://192.168.1.30"; something that isn't an http(s) URL is ignored with a warning. */
function checkAddress(given: string, warnings: string[]): string {
  if (!given) return "";
  // A user:pass@ part would be logged with every warning and Bar problem; the Bar takes a token instead.
  const address = withoutUserinfo(given);
  if (address !== given) warnings.push(`bar.address had a user name or password in it; dropped (use bar.token for a locked Bar)`);
  let fixed = address;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(fixed)) {
    fixed = `http://${fixed}`;
    warnings.push(`bar.address "${address}" has no scheme; using ${fixed}`);
  }
  try {
    const url = new URL(fixed);
    if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("scheme");
  } catch {
    warnings.push(`bar.address "${address}" is not an http(s) address such as http://192.168.1.30; the Bar is not watched until it is fixed`);
    return "";
  }
  // barClient builds `${address}/api/...`, so no trailing slash.
  return fixed.replace(/\/+$/, "");
}

function baseConfig(o: Record<string, unknown>): Omit<BusybarConfig, "timeZone"> {
  const bar = obj(o.bar);
  const listen = obj(o.listen);
  const presets = obj(o.presets);
  const allow = obj(o.allow);
  const urgent = obj(o.urgent);
  return {
    bar: {
      address: str(bar.address, DEFAULTS.bar.address).replace(/\/+$/, ""),
      token: str(bar.token, DEFAULTS.bar.token),
      pollSeconds: num(bar.pollSeconds, DEFAULTS.bar.pollSeconds, 1, 300),
    },
    listen: {
      host: str(listen.host, DEFAULTS.listen.host) || DEFAULTS.listen.host,
      port: num(listen.port, DEFAULTS.listen.port, 0, 65535),
      token: str(listen.token, DEFAULTS.listen.token),
      postToken: str(listen.postToken, DEFAULTS.listen.postToken),
      publicUrl: str(listen.publicUrl, DEFAULTS.listen.publicUrl).replace(/\/+$/, ""),
    },
    presets: {
      busy: preset(presets.busy, DEFAULTS.presets.busy),
      custom: preset(presets.custom, DEFAULTS.presets.custom),
      onCall: preset(presets.onCall, DEFAULTS.presets.onCall),
    },
    allow: { to: list(allow.to, DEFAULTS.allow.to), channels: list(allow.channels, DEFAULTS.allow.channels) },
    urgent: { to: list(urgent.to, DEFAULTS.urgent.to), keywords: list(urgent.keywords, DEFAULTS.urgent.keywords) },
    releaseOnEnd: bool(o.releaseOnEnd, DEFAULTS.releaseOnEnd),
    focusContext: bool(o.focusContext, DEFAULTS.focusContext),
    packs: Object.fromEntries(Object.keys(PACKS).map((name) => [name, packLevel(obj(o.packs)[name])])),
    autoReply: {
      enabled: bool(obj(o.autoReply).enabled, DEFAULTS.autoReply.enabled),
      text: str(obj(o.autoReply).text, DEFAULTS.autoReply.text) || DEFAULTS.autoReply.text,
      name: str(obj(o.autoReply).name, DEFAULTS.autoReply.name),
      revealTitle: bool(obj(o.autoReply).revealTitle, DEFAULTS.autoReply.revealTitle),
      except: list(obj(o.autoReply).except, DEFAULTS.autoReply.except),
    },
    engagedMinutes: num(o.engagedMinutes, DEFAULTS.engagedMinutes, 0, 120),
  };
}
