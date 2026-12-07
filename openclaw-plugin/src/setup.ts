// First-run help: which listener addresses the Bar app could use, and the text busybar_status gives the owner.
//
// Nothing here guesses which network the Bar is on. Every non-internal IPv4 address of this machine is listed with
// the name of its interface, and the user picks the one the Bar can reach (Wi-Fi/LAN for a real Bar; a VPN address
// works for the emulator only). IPv6 is left out: the Bar app is configured with an IPv4 URL.
import { networkInterfaces, type NetworkInterfaceInfo } from "node:os";

export interface Candidate {
  url: string;
  label: string;
}

type Interfaces = NodeJS.Dict<NetworkInterfaceInfo[]>;

const WILDCARD = new Set(["0.0.0.0", "::", "[::]", ""]);
const LOOPBACK = /^(127\.|localhost$|::1$|\[::1\]$)/i;

export const isLoopback = (host: string) => LOOPBACK.test(host.trim());

/** Addresses of this machine the listener can be reached on, labelled, in the order the system lists them. */
export function candidateAddresses(host: string, port: number, ifaces: Interfaces = networkInterfaces()): Candidate[] {
  if (!WILDCARD.has(host)) {
    const label = isLoopback(host) ? "loopback: this computer only" : "listen.host";
    return [{ url: `http://${host}:${port}`, label }];
  }
  const out: Candidate[] = [];
  for (const [name, list] of Object.entries(ifaces)) {
    for (const info of list ?? []) {
      // Node reports family as "IPv4" (or 4 on some older releases).
      const v4 = info.family === "IPv4" || (info.family as unknown) === 4;
      if (v4 && !info.internal) out.push({ url: `http://${info.address}:${port}`, label: name });
    }
  }
  return out;
}

/** The ready-to-paste block for the owner: token, candidate addresses, the emulator hint and the scripts' post token. */
export function setupText(token: string, port: number, candidates: Candidate[], postToken = ""): string {
  const lines = ["Connect the Clawback app on the BUSY Bar (the Bar's web page, Apps, Clawback settings):", `  Token: ${token}`];
  if (candidates.length === 0) {
    lines.push("  Listener address: this machine has no network address besides loopback; the Bar can't reach it yet.");
  } else if (candidates.length === 1) {
    lines.push(`  Listener address: ${candidates[0]!.url}  (${candidates[0]!.label})`);
  } else {
    lines.push("  Listener address: use the one on the Bar's network (Wi-Fi/LAN for a real Bar; a VPN address works only for the emulator):");
    for (const c of candidates) lines.push(`    ${c.url}  (${c.label})`);
  }
  lines.push(`  Emulator on this same computer: run \`busy-emulator allow-local ${port}\` first.`);
  lines.push("  Check from another device: open the address in a browser; it shows a page saying the plugin is running.");
  if (postToken) {
    lines.push(
      "Scripts, CI and agent hooks: use the post token, not the Bar's. It can only post notes, ask questions and read the answers to its own questions;",
      "  the Bar's token above also reads every held message and answers questions, so keep it on the Bar.",
      `  Post token: ${postToken}`,
    );
  }
  return lines.join("\n");
}

/** The bits of a tool call's context that say who else can read the reply. */
export interface ChatContext {
  sessionKey?: string;
  /** OpenClaw sets kind "owner-private" (with a native memory provider) only for the owner's own direct chat. */
  memoryAudience?: { kind?: string };
}

const DIRECT = new Set(["direct", "dm"]);

/**
 * Whether this conversation is one-to-one, so a secret shown in it does not land in a group's transcript. OpenClaw's
 * session keys say it: agent:<id>:main (DMs with the default dmScope, the web UI, the CLI), agent:<id>:direct:<peer>,
 * agent:<id>:<channel>:direct:<peer> and agent:<id>:<channel>:<account>:direct:<peer>. Groups and channels are
 * <channel>:group:<id> and <channel>:channel:<id>, or merged into main when session.groupScope is "main". Anything
 * unknown (no key, subagents, cron, a key shape this doesn't know) is not direct.
 */
export function isDirectChat(ctx: ChatContext, openclawConfig?: unknown): boolean {
  if (ctx.memoryAudience?.kind === "owner-private") return true;
  const key = ctx.sessionKey?.trim().toLowerCase() ?? "";
  const thread = key.lastIndexOf(":thread:");
  const parts = (thread === -1 ? key : key.slice(0, thread)).split(":");
  if (parts.length < 3 || parts[0] !== "agent" || !parts[1]) return false;
  const rest = parts.slice(2);
  if (rest.length === 1 && rest[0] === "main") return !groupsMergeIntoMain(openclawConfig);
  const at = rest.findIndex((part) => DIRECT.has(part));
  return at >= 0 && at <= 2 && !!rest[at + 1] &&!rest.some((part) => part === "group" || part === "channel");
}

/** session.groupScope "main" (globally or on a binding) puts rooms into the main session, so main is not one-to-one. */
function groupsMergeIntoMain(openclawConfig: unknown): boolean {
  const cfg = (openclawConfig ?? {}) as { session?: { groupScope?: unknown }; bindings?: unknown };
  if (cfg.session?.groupScope === "main") return true;
  return Array.isArray(cfg.bindings) && cfg.bindings.some((b) => (b as { session?: { groupScope?: unknown } } | null)?.session?.groupScope === "main");
}
