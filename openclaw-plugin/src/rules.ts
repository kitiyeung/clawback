// Break-through rules that come on top of the allow and urgent lists in the config: ones the main agent records at
// the user's request (busybar_rules, kept in the state file), and opt-in keyword packs.
//
// Honest about signals: message_sending only exposes the recipient, the channel, the session (so the agent) and the
// text. So every rule matches one of those, and packs match words in the text, nothing more. There is no calendar
// or approval signal in the hook, so no pack pretends to read one.

export type RuleLevel = "allow" | "urgent";
export type RuleMatch = "to" | "channel" | "agent" | "keyword";

export interface Rule {
  id: string;
  /** allow: breaks through in every preset. urgent: only in Urgent only. */
  level: RuleLevel;
  match: RuleMatch;
  value: string;
  /** Why it exists, in the user's words ("my partner"). */
  note?: string;
  at?: number;
}

export interface RuleTarget {
  channel: string;
  to: string;
  content: string;
  agent?: string;
}

export const LEVELS: readonly RuleLevel[] = ["allow", "urgent"];
export const MATCHES: readonly RuleMatch[] = ["to", "channel", "agent", "keyword"];

/** Opt-in keyword packs. They match words in the message text only. */
export const PACKS: Record<string, { description: string; keywords: string[] }> = {
  approvals: {
    description: "messages that say an approval is blocking work",
    keywords: ["approval needed", "needs your approval", "waiting for your approval", "blocked on you", "please approve"],
  },
  incidents: {
    description: "messages that say something is down",
    keywords: ["outage", "incident", "is down", "prod down", "sev1", "sev 1", "p0"],
  },
  meetings: {
    description: "messages that say a meeting is starting (text only: no calendar is read)",
    keywords: ["meeting starts now", "meeting starting now", "starts in 5 min", "starts in 5 minutes", "you're late", "we're waiting for you"],
  },
};

export type PackLevel = "off" | RuleLevel;

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** A recipient rule matches exactly, or as a suffix after a channel prefix such as "telegram:12345". */
export function matchesRecipient(rule: string, to: string): boolean {
  return same(rule, to) || to.toLowerCase().endsWith(`:${rule.trim().toLowerCase()}`);
}

const WORD_CHAR = /[\p{L}\p{N}]/u;

/**
 * True when `keyword` appears in `text` as whole words, case-insensitive: "blocked" does not match "unblocked",
 * "p0" does not match "app01". Letters and digits (any script) are word characters; anything else, or either end
 * of the text, is a boundary. Spaces inside a phrase match any run of whitespace. A keyword that starts or ends
 * with punctuation ("#31") needs no boundary on that side. Negations ("not urgent") still match: words can't tell.
 */
export function hasKeyword(text: string, keyword: string): boolean {
  const k = keyword.trim();
  if (!k) return false;
  const body = k
    .split(/\s+/)
    .map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join("\\s+");
  const before = WORD_CHAR.test(k[0]!) ? "(?<![\\p{L}\\p{N}])" : "";
  const after = WORD_CHAR.test(k[k.length - 1]!) ? "(?![\\p{L}\\p{N}])" : "";
  return new RegExp(before + body + after, "iu").test(text);
}

export function ruleMatches(rule: Pick<Rule, "match" | "value">, msg: RuleTarget): boolean {
  if (!rule.value.trim()) return false;
  switch (rule.match) {
    case "to":
      return matchesRecipient(rule.value, msg.to);
    case "channel":
      return same(rule.value, msg.channel);
    case "agent":
      return msg.agent !== undefined && same(rule.value, msg.agent);
    case "keyword":
      return hasKeyword(msg.content, rule.value);
  }
}

/** The rules a pack setting turns on. */
export function packRules(packs: Record<string, PackLevel>): Rule[] {
  const out: Rule[] = [];
  for (const [name, level] of Object.entries(packs)) {
    const pack = PACKS[name];
    if (!pack || level === "off") continue;
    for (const keyword of pack.keywords) out.push({ id: `pack:${name}`, level, match: "keyword", value: keyword, note: pack.description });
  }
  return out;
}

/** One line for listings: "r3 allow to telegram:42 (my partner)". */
export function describeRule(rule: Rule): string {
  return `${rule.id} ${rule.level} ${rule.match} ${rule.value}${rule.note ? ` (${rule.note})` : ""}`;
}
