// Stand-ins for the OpenClaw host parts the plugin uses beyond the `api` object: durable outbound delivery
// (sendDurableMessageBatch from openclaw/plugin-sdk/channel-outbound) and keyed plugin state (api.runtime.state).
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { host } from "../src/index.js";

/** Where the fake plugin state lives in a test's state folder; tests read and edit it like the real SQLite rows. */
export const stateFile = (stateDir: string) => join(stateDir, "plugin-state.json");

/** The fake plugin-state rows; none yet is an empty object. */
export async function readState(stateDir: string): Promise<Record<string, any>> {
  try {
    return JSON.parse(await readFile(stateFile(stateDir), "utf8"));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw err;
  }
}

export async function writeState(stateDir: string, rows: Record<string, any>): Promise<void> {
  await mkdir(stateDir, { recursive: true });
  await writeFile(stateFile(stateDir), JSON.stringify(rows), "utf8");
}

/** api.runtime.state with openKeyedStoreV2, kept in a JSON file so a "restart" (a new harness) finds it. */
export function fakeRuntimeState(stateDir: () => string) {
  return {
    openKeyedStoreV2: () => ({
      async lookup(key: string) {
        try {
          return (await readState(stateDir()))[key];
        } catch {
          return undefined;
        }
      },
      async register(key: string, value: unknown) {
        const rows = await readState(stateDir());
        rows[key] = value;
        await writeState(stateDir(), rows);
      },
    }),
  };
}

/**
 * Durable delivery as the plugin sees it: OpenClaw runs message_sending (the plugin's own hook included), then the
 * channel's adapter. A channel with no adapter fails before the queue took it; an adapter that throws after the queue
 * took it is the queue's to retry, so it counts as handed over.
 */
export function fakeDurableDelivery(api: any, hooks: Map<string, (event: any, ctx: any) => any>) {
  host.sendDurableMessageBatch = (async (p: any) => {
    const payload = p.payloads[0];
    const media: string[] = payload.mediaUrls ?? [];
    const ctx = { channelId: p.channel, accountId: p.accountId, sessionKey: p.session?.key };
    const hooked = hooks.get("message_sending")?.({ to: p.to, content: payload.text, threadId: p.threadId ?? undefined, replyToId: p.replyToId ?? undefined, metadata: media.length ? { mediaUrls: media } : {} }, ctx);
    if (hooked?.cancel) return { status: "suppressed", results: [], receipt: {}, reason: "cancelled_by_message_sending_hook" };
    const adapter = await api.runtime.channel.outbound.loadAdapter(p.channel);
    if (!adapter) return { status: "failed", stage: "queue", error: new Error(`no outbound adapter for ${p.channel}`) };
    const base = { cfg: p.cfg, to: p.to, text: payload.text, accountId: p.accountId ?? null, threadId: p.threadId, replyToId: p.replyToId, sessionKey: p.session?.key };
    try {
      if (!media.length || (!adapter.sendPayload && !adapter.sendMedia)) await adapter.sendText(base);
      else if (adapter.sendPayload) await adapter.sendPayload({ ...base, mediaUrl: media[0], payload: { text: payload.text, mediaUrls: media } });
      else for (let i = 0; i < media.length; i++) await adapter.sendMedia({ ...base, text: i === 0 ? payload.text : "", mediaUrl: media[i] });
    } catch (error) {
      return { status: "failed", stage: "platform_send", error };
    }
    return { status: "sent", results: [], receipt: {} };
  }) as typeof host.sendDurableMessageBatch;
}
