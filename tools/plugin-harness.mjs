// Loads the BUILT OpenClaw plugin (openclaw-plugin/dist/index.js) with a fake OpenClaw `api`, so the e2e tests run
// the real hooks, tools, service and listener in-process. The fake models only what the plugin touches; every surface
// is listed in FAKE_API_SURFACE so it can be checked against a real gateway.
import { mkdtemp } from "node:fs/promises";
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
    "api.runtime.channel.outbound.loadAdapter(channel) -> { sendText({ cfg, to, text, accountId, threadId, replyToId, sessionKey }) } | undefined",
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
  const entry = (await import(pathToFileURL(PLUGIN_DIST).href)).default;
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
      channel: {
        outbound: {
          loadAdapter: async (channel) => (adapters.has(channel) ? { sendText: async (ctx) => void sent.push({ channel, ...ctx }) } : undefined),
        },
      },
      system: {
        enqueueSystemEvent: (text, opts) => events.push({ text, opts }),
        requestHeartbeat: (opts) => heartbeats.push(opts),
      },
    },
  };
  entry.register(api);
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
