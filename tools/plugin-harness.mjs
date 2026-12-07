// Loads the BUILT OpenClaw plugin (openclaw-plugin/dist/index.js) with a fake OpenClaw `api`, so the e2e tests run
// the real hooks, tools, service and listener in-process. The fake models only what the plugin touches; every surface
// is listed in FAKE_API_SURFACE so it can be checked against a real gateway.
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { REPO } from "./headless-bar.mjs";

/** What the fake `api` provides. Keep in step with the object below. */
export const FAKE_API_SURFACE = {
  properties: ["api.pluginConfig", "api.config", "api.logger.info", "api.logger.warn"],
  methods: ["api.on(hookName, handler)", "api.registerTool(factory, { names })", "api.registerHttpRoute({ path, auth, match, handler })", "api.registerService({ id, start(ctx), stop() })"],
  hooks: ["message_sending (event: { to, content, threadId?, replyToId? }, ctx: { channelId, accountId, sessionKey }) -> { cancel, cancelReason } | undefined", "before_prompt_build () -> { prependContext } | undefined"],
  runtime: [
    "sendDurableMessageBatch({ cfg, channel, to, accountId, threadId, replyToId, payloads, session }) from openclaw/plugin-sdk/channel-outbound (replaced through the module's `host` export)",
    "api.runtime.state.openKeyedStoreV2({ namespace, maxEntries, overflowPolicy }) -> { lookup(key), register(key, value) }",
    "api.runtime.system.enqueueSystemEvent(text, { sessionKey, agentId })",
    "api.runtime.system.requestHeartbeat({ source, intent, reason, sessionKey, agentId })",
  ],
  toolContext: ["sessionKey", "agentId", "senderIsOwner"],
  serviceContext: ["stateDir", "config", "logger"],
};

export const PLUGIN_DIST = join(REPO, "openclaw-plugin", "dist", "index.js");

/**
 * Registers the plugin with a fake api. Call start() to run its service (Bar watcher + listener).
 * @param {object} pluginConfig  plugins.entries.busybar.config
 * @param {object} [o]
 * @param {string} [o.stateDir]
 * @param {string[]} [o.channels] channels with an outbound adapter (default telegram, slack)
 */
export async function loadPlugin(pluginConfig, { stateDir, channels = ["telegram", "slack"] } = {}) {
  const mod = await import(pathToFileURL(PLUGIN_DIST).href);
  const entry = mod.default;
  const hooks = new Map();
  const routes = [];
  let factory = null;
  let service = null;
  const sent = [];
  const events = [];
  const heartbeats = [];
  const logs = [];
  const adapters = new Set(channels);
  const api = {
    pluginConfig,
    config: {},
    logger: { info: (m) => logs.push(m), warn: (m) => logs.push(`WARN ${m}`), error: (m) => logs.push(`ERROR ${m}`), debug: () => {} },
    on: (name, handler) => hooks.set(name, handler),
    registerTool: (f) => (factory = f),
    registerHttpRoute: (route) => routes.push(route),
    registerService: (s) => (service = s),
    runtime: {
      // Plugin state as rows in one JSON file in the state folder, so a restart with the same folder finds them.
      state: {
        openKeyedStoreV2: () => {
          const file = () => join(dir, "plugin-state.json");
          const rows = async () => JSON.parse(await readFile(file(), "utf8").catch(() => "{}"));
          return {
            lookup: async (key) => (await rows())[key],
            register: async (key, value) => writeFile(file(), JSON.stringify({ ...(await rows()), [key]: value })),
          };
        },
      },
      system: {
        enqueueSystemEvent: (text, opts) => events.push({ text, opts }),
        requestHeartbeat: (opts) => heartbeats.push(opts),
      },
    },
  };
  entry.register(api);
  // OpenClaw's durable delivery: it runs message_sending (the plugin's own hook too), then the channel.
  mod.host.sendDurableMessageBatch = async (p) => {
    const text = p.payloads[0].text;
    const hooked = hooks.get("message_sending")?.({ to: p.to, content: text }, { channelId: p.channel, accountId: p.accountId, sessionKey: p.session?.key });
    if (hooked?.cancel) return { status: "suppressed", results: [], receipt: {}, reason: "cancelled_by_message_sending_hook" };
    if (!adapters.has(p.channel)) return { status: "failed", stage: "queue", error: new Error(`no outbound adapter for ${p.channel}`) };
    sent.push({ channel: p.channel, cfg: p.cfg, to: p.to, text, accountId: p.accountId ?? null, threadId: p.threadId, replyToId: p.replyToId, sessionKey: p.session?.key });
    return { status: "sent", results: [], receipt: {} };
  };
  const dir = stateDir ?? (await mkdtemp(join(tmpdir(), "busybar-e2e-")));
  const p = {
    api,
    hooks,
    routes,
    sent,
    events,
    heartbeats,
    logs,
    stateDir: dir,
    listenerUrl: "",
    token: pluginConfig.listen?.token ?? "",
    /** An agent sends a message: runs the message_sending hook as the gateway would. */
    sending(event, ctx = { channelId: "telegram", accountId: "default", sessionKey: "agent:main:telegram:direct:42" }) {
      return hooks.get("message_sending")?.(event, ctx);
    },
    prompt: () => hooks.get("before_prompt_build")?.({}, {}),
    async tool(name, params, ctx = { sessionKey: "agent:main:telegram:direct:42", agentId: "main", senderIsOwner: true }) {
      const tool = factory(ctx).find((t) => t.name === name);
      if (!tool) throw new Error(`no tool ${name}`);
      return (await tool.execute("call", params)).content[0].text;
    },
    async start() {
      const before = logs.length;
      await service.start({ stateDir: dir, config: {}, logger: api.logger });
      const line = logs.slice(before).find((l) => /listener for the Bar app on /.test(l));
      p.listenerUrl = /listener for the Bar app on (\S+)/.exec(line ?? "")?.[1] ?? "";
      if (!p.token) p.token = /token (\S+)/.exec(await p.tool("busybar_status", {}))?.[1] ?? "";
    },
    stop: () => service.stop(),
    /** GET/POST on the plugin's listener, as the Bar app would. */
    async listener(method, path, body, token = p.token) {
      const res = await fetch(`${p.listenerUrl}${path}`, {
        method,
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      return { status: res.status, json: await res.json() };
    },
    async debrief() {
      return (await p.listener("GET", "/busybar/v1/debrief")).json;
    },
  };
  return p;
}
