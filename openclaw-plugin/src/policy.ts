// Decides whether an outgoing agent message is held while the user is focused.
//
// A break-through is simply a message that is not held: it reaches the user's phone or chat as usual, and the Bar
// stays a pure BUSY sign. Nothing is ever drawn on the Bar during focus (the firmware would refuse it anyway).
import type { BarState } from "./bar.js";
import type { BusybarConfig, Preset } from "./config.js";
import { hasKeyword, matchesRecipient, ruleMatches, type Rule } from "./rules.js";

export interface Outgoing {
  channel: string;
  to: string;
  content: string;
  /** The sending agent, from the session key, for agent rules. */
  agent?: string;
}

export type Decision = { hold: false; reason: string } | { hold: true; preset: Preset };

export function presetFor(state: BarState, config: BusybarConfig): Preset {
  switch (state) {
    case "busy":
      return config.presets.busy;
    case "custom":
      return config.presets.custom;
    case "on_call":
      return config.presets.onCall;
    default:
      return "off";
  }
}

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** A rule matches the recipient exactly, or as a suffix after a channel prefix such as "telegram:12345". */
function matchesTo(rules: string[], to: string): boolean {
  return rules.some((rule) => matchesRecipient(rule, to));
}

/**
 * `extra`: rules recorded through busybar_rules and turned-on packs, merged with the config's lists. An allow rule
 * breaks through in every preset; an urgent rule only in Urgent only. Rules only ever let a message through; they
 * never make a free Bar or a slot set to off hold anything.
 */
export function decide(state: BarState, config: BusybarConfig, msg: Outgoing, extra: Rule[] = []): Decision {
  const preset = presetFor(state, config);
  if (preset === "off") return { hold: false, reason: state === "free" ? "free" : "preset off" };
  if (config.allow.channels.some((c) => same(c, msg.channel))) return { hold: false, reason: "allowed channel" };
  if (matchesTo(config.allow.to, msg.to)) return { hold: false, reason: "allowed recipient" };
  const allow = extra.find((r) => r.level === "allow" && ruleMatches(r, msg));
  if (allow) return { hold: false, reason: `rule ${allow.id}` };
  if (preset === "urgent_only") {
    if (matchesTo(config.urgent.to, msg.to)) return { hold: false, reason: "urgent recipient" };
    if (config.urgent.keywords.some((k) => hasKeyword(msg.content, k))) return { hold: false, reason: "urgent keyword" };
    const urgent = extra.find((r) => r.level === "urgent" && ruleMatches(r, msg));
    if (urgent) return { hold: false, reason: `rule ${urgent.id}` };
  }
  return { hold: true, preset };
}
