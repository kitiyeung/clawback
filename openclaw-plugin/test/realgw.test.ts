// Fixes from the real-gateway run (docs/real-gateway-run.md): issues #65, #66 and #67.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import entry, { isDeliveryFallback } from "../src/index.js";
import { fakeDurableDelivery, fakeRuntimeState } from "./fake-host.js";
import { Store } from "../src/store.js";

const BUSY_ID = "11111111-1111-1111-1111-111111111111";
const TOKEN = "test-token-0123456789";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function fakeBar(): { server: Server; url: Promise<string>; set(s: Record<string, unknown>): void } {
  let snapshot: Record<string, unknown> = { type: "NOT_STARTED" };
  const server = createServer((req, res) => {
    res.setHeader("content-type", "application/json");
    if (req.url === "/api/busy/snapshot") return res.end(JSON.stringify({ snapshot, snapshot_timestamp_ms: Date.now() }));
    if (req.url === "/api/busy/profiles/busy") return res.end(JSON.stringify({ id: BUSY_ID, title: "Deep work" }));
    if (req.url === "/api/busy/profiles/custom") return res.end(JSON.stringify({ id: "22222222-2222-2222-2222-222222222222", title: "Custom" }));
    res.statusCode = 404;
    res.end("{}");
  });
  const url = new Promise<string>((resolve) =>
    server.listen(0, "127.0.0.1", () => {
      const a = server.address();
      resolve(`http://127.0.0.1:${typeof a === "object" && a ? a.port : 0}`);
    }),
  );
  return { server, url, set: (s) => (snapshot = s) };
}

async function start(extra: Record<string, unknown> = {}, system: Record<string, unknown> = {}) {
  const bar = fakeBar();
  const hooks = new Map<string, (event: any, ctx: any) => any>();
  let factory: ((ctx: any) => any[]) | null = null;
  let service: any = null;
  const sent: any[] = [];
  const logs: string[] = [];
  const calls: { name: string; opts: any }[] = [];
  const api: any = {
    pluginConfig: { bar: { address: await bar.url, pollSeconds: 1 }, listen: { host: "127.0.0.1", port: 0, token: TOKEN }, ...extra },
    config: { commands: { ownerAllowFrom: ["telegram:4242"] } },
    logger: { info: (m: string) => logs.push(m), warn: (m: string) => logs.push(m) },
    on: (name: string, h: any) => hooks.set(name, h),
    registerTool: (f: any) => (factory = f),
    registerHttpRoute: () => undefined,
    registerService: (s: any) => (service = s),
    runtime: {
      channel: { outbound: { loadAdapter: async () => ({ sendText: async (ctx: any) => sent.push(ctx) }) } },
      state: fakeRuntimeState(() => stateDir),
      system: {
        enqueueSystemEvent: (text: string, opts: any) => calls.push({ name: "event", opts: { text, ...opts } }),
        requestHeartbeat: (opts: any) => calls.push({ name: "requestHeartbeat", opts }),
        ...system,
      },
    },
  };
  (entry as any).register(api);
  fakeDurableDelivery(api, hooks);
  const stateDir = await mkdtemp(join(tmpdir(), "busybar-"));
  await service.start({ stateDir, config: {}, logger: api.logger });
  const listenUrl = /listener for the Bar app on (\S+)/.exec(logs.join("\n"))?.[1] ?? "";
  const focus = async () => {
    bar.set({ type: "SIMPLE", card_id: BUSY_ID, time_left_ms: 1_500_000, is_paused: false, busy_bar_settings: { theme: "busy" } });
    await sleep(1300);
  };
  const free = async () => {
    bar.set({ type: "NOT_STARTED" });
    await sleep(1300);
  };
  const stop = async () => {
    await service.stop();
    bar.server.close();
  };
  return { hooks, sent, calls, logs, listenUrl, focus, free, stop, tools: (ctx: any) => factory!(ctx) };
}

const ctx = { channelId: "telegram", accountId: "default", sessionKey: "agent:main:main" };

test("#65: OpenClaw's no-reply fallback is recognised", () => {
  assert.equal(isDeliveryFallback("⚠️ OpenClaw couldn't produce or deliver a reply. Please try again."), true);
  assert.equal(isDeliveryFallback("I couldn't deliver the package, sorry"), false);
});

test("#65: the reply to the user's own message comes through during focus; other sends and the fallback stay held", async () => {
  const p = await start();
  await p.focus();
  const sending = p.hooks.get("message_sending")!;
  const replying = p.hooks.get("reply_payload_sending")!;
  // As OpenClaw 2026.11.4 sends them: message_sending has the session and conversation but no run id.
  const dm = { channelId: "telegram", accountId: "default", sessionKey: "agent:main:main", conversationId: "telegram:4242" };
  const cron = { channelId: "telegram", accountId: "default", sessionKey: "agent:main:nightly", conversationId: "telegram:4242" };
  assert.equal(sending({ to: "telegram:4242", content: "Proactive: PR 31 is green" }, dm)?.cancel, true, "nothing written yet: held");

  const friend = { ...dm, sessionKey: "agent:main:telegram:direct:77", conversationId: "telegram:77" };
  p.hooks.get("message_received")!({ from: "telegram:77", content: "are you free?" }, friend);
  replying({ payload: { text: "Sure!" }, kind: "final" }, friend);
  assert.equal(sending({ to: "telegram:77", content: "Sure!" }, friend)?.cancel, true, "someone else wrote in: the agent's reply to them is held");

  p.hooks.get("message_received")!({ from: "telegram:4242", content: "what's the build status?" }, dm);
  assert.equal(sending({ to: "telegram:4242", content: "Also: lint fixed" }, dm)?.cancel, true, "before its reply payload: held");
  assert.equal(replying({ payload: { text: "The build is green." }, kind: "final", runId: "r1", sessionKey: dm.sessionKey, channel: "telegram" }, dm), undefined);
  assert.equal(sending({ to: "telegram:4242", content: "The build is green." }, dm), undefined, "the reply to the user: comes through");
  assert.equal(sending({ to: "telegram:4242", content: "Nightly: 2 updates" }, cron)?.cancel, true, "another session, same chat: held");
  replying({ payload: { text: "x" }, kind: "final", runId: "r2" }, cron);
  assert.equal(sending({ to: "telegram:4242", content: "x" }, cron)?.cancel, true, "the user didn't write in that session: held");

  const fallback = sending({ to: "telegram:4242", content: "\u26a0\ufe0f OpenClaw couldn't produce or deliver a reply. Please try again." }, cron);
  assert.equal(fallback?.cancel, true, "fallback during focus: cancelled");

  await p.free();
  assert.deepEqual(
    p.sent.map((s) => s.text),
    ["Proactive: PR 31 is green", "Sure!", "Also: lint fixed", "Nightly: 2 updates", "x"],
    "released oldest first, never the fallback",
  );
  assert.equal(replying({ payload: { text: "free" }, kind: "final" }, dm), undefined, "free: nothing to do");
  await p.stop();
});

test("#65: engagedMinutes 0 holds replies too", async () => {
  const p = await start({ engagedMinutes: 0 });
  await p.focus();
  p.hooks.get("message_received")!({ from: "telegram:4242", content: "status?" }, ctx);
  p.hooks.get("reply_payload_sending")!({ payload: { text: "Green." }, kind: "final" }, ctx);
  assert.equal(p.hooks.get("message_sending")!({ to: "4242", content: "Green." }, ctx)?.cancel, true);
  await p.stop();
});

test("#66: held messages are released oldest first", async () => {
  const p = await start();
  await p.focus();
  const sending = p.hooks.get("message_sending")!;
  for (const text of ["first", "second", "third"]) sending({ to: "4242", content: text }, ctx);
  await p.free();
  assert.deepEqual(
    p.sent.map((s) => s.text),
    ["first", "second", "third"],
  );
  await p.stop();
});

test("#66: retries go out oldest first too", () => {
  const store = new Store(null);
  store.blockStarted("busy", "Deep work");
  const a = store.hold({ agent: "main", channel: "telegram", to: "1", text: "a" });
  const b = store.hold({ agent: "main", channel: "telegram", to: "1", text: "b" });
  store.markFailed(a.id);
  store.markFailed(b.id);
  const due = store.dueForRetry(0, 5, Number.MAX_SAFE_INTEGER);
  assert.deepEqual(
    due.map((h) => h.text),
    ["a", "b"],
  );
});

async function answer(listenUrl: string, tools: any[]) {
  await tools.find((t) => t.name === "busybar_ask").execute("c1", { question: "Ship?", choices: ["Yes", "No"] });
  const auth = { authorization: `Bearer ${TOKEN}` };
  const doc: any = await (await fetch(`${listenUrl}/busybar/v1/debrief`, { headers: auth })).json();
  const id = doc.items.find((i: any) => i.kind === "ask").id;
  const res = await fetch(`${listenUrl}/busybar/v1/answer`, { method: "POST", headers: { ...auth, "content-type": "application/json" }, body: JSON.stringify({ id, choice: 0 }) });
  assert.equal(res.status, 200);
}

test("#67: an answer runs the asking session right away", async () => {
  const runs: any[] = [];
  const p = await start({}, { runHeartbeatOnce: async (opts: any) => (runs.push(opts), { status: "ran", durationMs: 5 }) });
  await answer(p.listenUrl, p.tools({ sessionKey: "agent:main:main", agentId: "main" }));
  await sleep(10);
  assert.equal(runs.length, 1);
  assert.equal(runs[0].sessionKey, "agent:main:main");
  assert.equal(runs[0].agentId, "main");
  assert.equal(runs[0].heartbeat.target, "last");
  assert.equal(p.calls.filter((c) => c.name === "requestHeartbeat").length, 0, "no second wake");
  assert.match(p.calls.find((c) => c.name === "event")!.opts.text, /"Yes"/);
  await p.stop();
});

test("#67: a skipped run falls back to the event wake; hosts without runHeartbeatOnce use it directly", async () => {
  const skipped = await start({}, { runHeartbeatOnce: async () => ({ status: "skipped", reason: "busy" }) });
  await answer(skipped.listenUrl, skipped.tools({ sessionKey: "agent:main:main", agentId: "main" }));
  await sleep(10);
  assert.equal(skipped.calls.filter((c) => c.name === "requestHeartbeat").length, 1);
  assert.ok(skipped.logs.some((l) => /answer wake skipped/.test(l)));
  await skipped.stop();

  const failing = await start({}, { runHeartbeatOnce: async () => Promise.reject(new Error("boom")) });
  await answer(failing.listenUrl, failing.tools({ sessionKey: "agent:main:main", agentId: "main" }));
  await sleep(10);
  assert.ok(failing.logs.some((l) => /answer wake failed: boom/.test(l)));
  await failing.stop();

  const old = await start();
  await answer(old.listenUrl, old.tools({ sessionKey: "agent:main:main", agentId: "main" }));
  assert.equal(old.calls.filter((c) => c.name === "requestHeartbeat").length, 1);
  await old.stop();
});
