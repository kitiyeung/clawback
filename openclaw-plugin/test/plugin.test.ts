// The plugin as a whole (src/index.ts) through a fake OpenClaw API and a fake Bar: CUSTOM and ON CALL, a Bar that
// drops out mid-block, release edge cases, the Bar app's actions, settings that switch features off, and a restart.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import entry, { answerEvent } from "../src/index.js";
import { fakeDurableDelivery, fakeRuntimeState, readState, writeState } from "./fake-host.js";

const BUSY_ID = "11111111-1111-1111-1111-111111111111";
const CUSTOM_ID = "22222222-2222-2222-2222-222222222222";
const POLL_WAIT = 1300;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function fakeBar() {
  let snapshot: Record<string, unknown> = { type: "NOT_STARTED" };
  let down = false;
  const server = createServer((req, res) => {
    res.setHeader("content-type", "application/json");
    if (down) {
      res.statusCode = 503;
      return res.end("{}");
    }
    if (req.url === "/api/busy/snapshot") return res.end(JSON.stringify({ snapshot, snapshot_timestamp_ms: Date.now() }));
    if (req.url === "/api/busy/profiles/busy") return res.end(JSON.stringify({ id: BUSY_ID, title: "Deep work" }));
    if (req.url === "/api/busy/profiles/custom") return res.end(JSON.stringify({ id: CUSTOM_ID, title: "Urgent only" }));
    res.statusCode = 404;
    res.end("{}");
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const a = server.address();
  return {
    url: `http://127.0.0.1:${typeof a === "object" && a ? a.port : 0}`,
    block: (card: string, theme: string) =>
      (snapshot = { type: "SIMPLE", card_id: card, time_left_ms: 1_500_000, is_paused: false, busy_bar_settings: { theme } }),
    free: () => (snapshot = { type: "NOT_STARTED" }),
    setDown: (d: boolean) => (down = d),
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}

interface Harness {
  sending(event: Record<string, unknown>, ctx?: Record<string, unknown>): any;
  hook(name: string): (event: any, ctx: any) => any;
  dispatch(event: Record<string, unknown>, ctx?: Record<string, unknown>): any;
  prompt(): any;
  tools(ctx?: Record<string, unknown>): any[];
  tool(name: string, params: Record<string, unknown>, ctx?: Record<string, unknown>): Promise<string>;
  bar(method: string, path: string, body?: unknown): Promise<{ status: number; json: any }>;
  start(): Promise<void>;
  stop(): Promise<void>;
  sent: any[];
  events: any[];
  heartbeats: any[];
  logs: string[];
  stateDir: string;
  adapters: Set<string>;
}

const TOKEN = "plugin-test-token-0123456789";
const CTX = { channelId: "telegram", accountId: "default", sessionKey: "agent:main:telegram:direct:42" };
const TOOL_CTX = { sessionKey: "agent:main:telegram:direct:42", agentId: "main", senderIsOwner: true };

async function harness(pluginConfig: Record<string, unknown>, stateDir?: string): Promise<Harness> {
  const hooks = new Map<string, (event: any, ctx: any) => any>();
  let factory: ((ctx: any) => any[]) | null = null;
  let service: any = null;
  const sent: any[] = [];
  const events: any[] = [];
  const heartbeats: any[] = [];
  const logs: string[] = [];
  const adapters = new Set(["telegram", "slack"]);
  let flaked = 0;
  const api: any = {
    pluginConfig,
    config: {},
    logger: { info: (m: string) => logs.push(m), warn: (m: string) => logs.push(`WARN ${m}`) },
    on: (name: string, h: any) => hooks.set(name, h),
    registerTool: (f: any) => (factory = f),
    registerHttpRoute: () => undefined,
    registerService: (s: any) => (service = s),
    runtime: {
      channel: {
        outbound: {
          loadAdapter: async (channel: string) => {
            if (channel === "broken") return { sendText: async () => Promise.reject(new Error("network down")) };
            const text = async (ctx: any) => sent.push({ channel, ...ctx });
            // Channels that can send attachments: one by one (the second fails once), or as one payload.
            if (channel === "whatsapp")
              return {
                sendText: text,
                sendMedia: async (ctx: any) => {
                  if (ctx.mediaUrl === "file:///b.pdf" && !flaked++) throw new Error("upload failed");
                  sent.push({ channel, kind: "media", ...ctx });
                },
              };
            if (channel === "discord") return { sendText: text, sendPayload: async (ctx: any) => sent.push({ channel, kind: "payload", ...ctx }) };
            return adapters.has(channel) ? { sendText: async (ctx: any) => sent.push({ channel, ...ctx }) } : undefined;
          },
        },
      },
      system: {
        enqueueSystemEvent: (text: string, opts: any) => events.push({ text, opts }),
        requestHeartbeat: (opts: any) => heartbeats.push(opts),
      },
      state: fakeRuntimeState(() => dir),
    },
  };
  (entry as any).register(api);
  fakeDurableDelivery(api, hooks);
  const dir = stateDir ?? (await mkdtemp(join(tmpdir(), "busybar-plugin-")));
  let listenUrl = "";
  let token: string = (pluginConfig.listen as any)?.token ?? "";
  const h: Harness = {
    sending: (event, ctx = CTX) => hooks.get("message_sending")!(event, ctx),
    hook: (name) => hooks.get(name)!,
    dispatch: (event, ctx = {}) => hooks.get("before_dispatch")!(event, ctx),
    prompt: () => hooks.get("before_prompt_build")!({}, {}),
    tools: (ctx = TOOL_CTX) => factory!(ctx),
    async tool(name, params, ctx = TOOL_CTX) {
      const result = await factory!(ctx).find((t) => t.name === name).execute("call", params);
      return result.content[0].text as string;
    },
    async bar(method, path, body) {
      const res = await fetch(`${listenUrl}${path}`, {
        method,
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      return { status: res.status, json: await res.json() };
    },
    async start() {
      const before = logs.length;
      await service.start({ stateDir: dir, config: {}, logger: api.logger });
      listenUrl = /listener for the Bar app on (\S+)/.exec(logs.slice(before).join("\n"))?.[1] ?? "";
      // A generated token is only shown to the owner through busybar_status, as in real use.
      if (!token && listenUrl) token = /Token: (\S+)/.exec(await h.tool("busybar_status", {}))![1]!;
    },
    stop: () => service.stop(),
    sent,
    events,
    heartbeats,
    logs,
    stateDir: dir,
    adapters,
  };
  return h;
}

const listen = { host: "127.0.0.1", port: 0, token: TOKEN };

test("CUSTOM is Urgent only, ON CALL is Deep work, a Bar blip keeps holding and doesn't end the block", async () => {
  const bar = await fakeBar();
  const p = await harness({ bar: { address: bar.url, pollSeconds: 1 }, listen, urgent: { keywords: ["prod down"] } });
  try {
    await p.start();

    // CUSTOM: urgent words get through, the rest is held.
    bar.block(CUSTOM_ID, "keep_out");
    await sleep(POLL_WAIT);
    assert.match(await p.tool("busybar_status", {}), /^Bar: custom \(Urgent only\) until about \d\d:\d\d \(25 min left\)/);
    assert.equal(p.sending({ to: "telegram:42", content: "PROD DOWN in eu-west" }), undefined, "urgent keyword breaks through");
    const held = p.sending({ to: "telegram:42", content: "lint fixed", threadId: 7, replyToId: 99 });
    assert.deepEqual(held, { cancel: true, cancelReason: "busybar: held during focus (urgent_only)" });
    assert.equal(p.sending({ to: "telegram:42", content: "" }), undefined, "empty messages are never held");
    assert.equal(p.sending({ to: "telegram:42", content: "", metadata: { mediaUrls: [] } }), undefined, "nor with an empty media list");
    assert.match(p.prompt().prependContext, /in a focus block until about/);

    // ON CALL during the same block: Deep work holds even urgent words, and the prompt says so.
    bar.block(CUSTOM_ID, "on_call");
    await sleep(POLL_WAIT);
    assert.equal(p.sending({ to: "telegram:42", content: "prod down again" })?.cancel, true);
    assert.match(p.prompt().prependContext, /^The user is on a call until about/);

    // The Bar drops out mid-block: a blip keeps holding as last seen (#111), and the block is not over.
    bar.setDown(true);
    await sleep(POLL_WAIT);
    assert.equal(p.sending({ to: "telegram:42", content: "while the Bar is unreachable" })?.cancel, true, "a failed read doesn't open the gate");
    assert.match(p.prompt().prependContext, /^The user is on a call/, "agents are still told");
    assert.ok(p.logs.some((l) => /WARN busybar: can't read the Bar/.test(l)));
    assert.equal(p.sent.length, 0, "a blip doesn't release");
    const during = await p.bar("GET", "/busybar/v1/debrief");
    assert.equal(during.json.block.ended_at, 0, "block still running");

    // Back, then the block ends: one block, held messages go out with their thread and reply ids.
    bar.setDown(false);
    bar.block(CUSTOM_ID, "keep_out");
    await sleep(POLL_WAIT);
    assert.ok(p.logs.some((l) => /Bar reachable again/.test(l)));
    bar.free();
    await sleep(POLL_WAIT);
    assert.deepEqual(
      p.sent.map((s) => [s.text, s.to, s.threadId, s.replyToId, s.accountId]),
      [
        ["lint fixed", "telegram:42", 7, "99", "default"],
        ["prod down again", "telegram:42", null, null, "default"],
        ["while the Bar is unreachable", "telegram:42", null, null, "default"],
      ],
    );
    const after = await p.bar("GET", "/busybar/v1/debrief");
    assert.equal(after.json.state, "free");
    assert.equal(after.json.ledger.blocks, 1, "the blip didn't split the block");
    assert.equal(after.json.block.held, 3);
    assert.equal(p.sending({ to: "telegram:42", content: "free again" }), undefined);
  } finally {
    await p.stop();
    await bar.close();
  }
});

test("a Bar gone past its block's end plus grace releases what was held (#113)", async (t) => {
  const bar = await fakeBar();
  const p = await harness({ bar: { address: bar.url, pollSeconds: 1 }, listen });
  try {
    await p.start();
    bar.block(BUSY_ID, "keep_out");
    await sleep(POLL_WAIT);
    assert.equal(p.sending({ to: "telegram:42", content: "held before the outage" })?.cancel, true);
    bar.setDown(true);
    await sleep(POLL_WAIT);
    assert.equal(p.sent.length, 0, "still inside the block: nothing released");
    // Jump past the block's end plus the grace: the next failed read closes the block.
    const real = Date.now;
    const ahead = real() + 4 * 60 * 60 * 1000;
    Date.now = () => ahead;
    t.after(() => (Date.now = real));
    await sleep(POLL_WAIT);
    Date.now = real;
    assert.deepEqual(p.sent.map((s) => s.text), ["held before the outage"]);
    assert.ok(p.logs.some((l) => /unreachable past the end of its last block/.test(l)));
    assert.equal(p.sending({ to: "telegram:42", content: "after" }), undefined, "no block, unknown: messages flow");
  } finally {
    await p.stop();
    await bar.close();
  }
});

test("101 messages in one block: the first 100 are held, the 101st goes now with a warning, none is lost (#123)", async () => {
  const bar = await fakeBar();
  const p = await harness({ bar: { address: bar.url, pollSeconds: 1 }, listen });
  try {
    await p.start();
    bar.block(BUSY_ID, "keep_out");
    await sleep(POLL_WAIT);
    for (let i = 0; i < 100; i++) assert.equal(p.sending({ to: "telegram:42", content: `m${i}` })?.cancel, true, `m${i} held`);
    assert.equal(p.sending({ to: "telegram:42", content: "m100" }), undefined, "the 101st is let through, not held");
    assert.ok(p.logs.some((l) => /WARN busybar: already holding the most undelivered messages/.test(l)));
    bar.free();
    await sleep(POLL_WAIT);
    assert.deepEqual(
      p.sent.map((s) => s.text),
      Array.from({ length: 100 }, (_, i) => `m${i}`),
      "every held message goes out at the end, the oldest included",
    );
  } finally {
    await p.stop();
    await bar.close();
  }
});

test("release: what OpenClaw doesn't take stays and is offered again; a failed send is its queue's; notes are never sent", async () => {
  const bar = await fakeBar();
  const p = await harness({ bar: { address: bar.url, pollSeconds: 1 }, listen });
  try {
    await p.start();
    bar.block(BUSY_ID, "busy");
    await sleep(POLL_WAIT);
    p.sending({ to: "x:1", content: "to nowhere" }, { ...CTX, channelId: "pigeon" });
    p.sending({ to: "x:2", content: "will fail" }, { ...CTX, channelId: "broken" });
    p.sending({ to: "slack:c1", content: "to slack" }, { ...CTX, channelId: "slack", sessionKey: "agent:research:slack:c1" });
    assert.match(await p.tool("busybar_post", { text: "3 papers found" }), /^Posted to the debrief as h\d+\.$/);
    bar.free();
    await sleep(POLL_WAIT);
    assert.deepEqual(p.sent.map((s) => [s.channel, s.text]), [["slack", "to slack"]]);
    assert.ok(p.logs.some((l) => /OpenClaw did not take a message for pigeon: no outbound adapter for pigeon/.test(l)));
    const doc = await p.bar("GET", "/busybar/v1/debrief");
    const byText = Object.fromEntries(doc.json.items.map((i: any) => [i.text, i]));
    assert.equal(byText["to slack"].agent, "research", "agent comes from the session key");
    assert.equal(byText["3 papers found"].channel, "debrief");
    assert.equal(byText["to nowhere"].released, undefined, "not taken: still waiting");
    assert.equal(byText["will fail"].released, true, "taken by OpenClaw's queue, which retries it; never sent twice by the plugin");

    // The next block's end retries what didn't go out.
    p.adapters.add("pigeon");
    bar.block(BUSY_ID, "busy");
    await sleep(POLL_WAIT);
    bar.free();
    await sleep(POLL_WAIT);
    assert.deepEqual(p.sent.map((s) => s.text), ["to slack", "to nowhere"]);
  } finally {
    await p.stop();
    await bar.close();
  }
});

test("Bar app actions: answer goes back to the asking session, dismiss and next work end to end", async () => {
  const bar = await fakeBar();
  const p = await harness({ bar: { address: bar.url, pollSeconds: 1 }, listen });
  try {
    await p.start();
    assert.match(await p.tool("busybar_ask", { question: "Pick?", choices: ["是", "否"] }), /^Not asked: Choice "是" can't be shown on the Bar/, "#149");
    await p.tool("busybar_ask", { question: "Merge #31?", choices: ["Yes", "Later"] });
    await p.tool("busybar_ask", { question: "Orphan?", choices: ["A", "B"] }, { agentId: "cron" });
    await p.tool("busybar_post", { text: "FYI" });
    assert.match(await p.tool("busybar_suggest_block", { title: "Review PR #31", minutes: 25 }), /Suggested "Review PR #31" for 25 min/);
    const doc = (await p.bar("GET", "/busybar/v1/debrief")).json;
    const [orphan, merge, note] = doc.items;
    assert.deepEqual([orphan.text, merge.text, note.text], ["Orphan?", "Merge #31?", "FYI"]);
    assert.equal(orphan.agent, "cron");

    assert.equal((await p.bar("POST", "/busybar/v1/answer", { id: merge.id, choice: 2 })).status, 404, "choice out of range");
    assert.equal((await p.bar("POST", "/busybar/v1/answer", { id: merge.id, choice: 1 })).status, 200);
    assert.deepEqual(p.events, [{ text: answerEvent("Merge #31?", "Later"), opts: { sessionKey: TOOL_CTX.sessionKey, agentId: "main" } }]);
    assert.match(p.events[0].text, /^BUSY Bar: the user picked "Later" for your question "Merge #31\?"\. .*not as an approval/, "an answer is never an approval");
    assert.equal(p.heartbeats[0].reason, "busybar-answer");
    assert.equal(p.heartbeats[0].sessionKey, TOOL_CTX.sessionKey);
    assert.equal((await p.bar("POST", "/busybar/v1/answer", { id: merge.id, choice: 1 })).status, 404, "answered once");

    // An ask with no session still clears, and says so in the log.
    assert.equal((await p.bar("POST", "/busybar/v1/answer", { id: orphan.id, choice: 0 })).status, 200);
    assert.equal(p.events.length, 1);
    assert.ok(p.logs.some((l) => /answer to a\d+ has no session to go back to/.test(l)));

    assert.equal((await p.bar("POST", "/busybar/v1/dismiss", { id: note.id })).status, 200);
    assert.equal((await p.bar("POST", "/busybar/v1/next", { id: "n999" })).status, 404);
    assert.equal((await p.bar("POST", "/busybar/v1/next", { id: doc.next.id })).status, 200);
    const empty = (await p.bar("GET", "/busybar/v1/debrief")).json;
    assert.deepEqual([empty.items, empty.next], [[], null]);

    // The accepted title names the block the Bar starts next.
    bar.block(BUSY_ID, "busy");
    await sleep(POLL_WAIT);
    assert.equal((await p.bar("GET", "/busybar/v1/debrief")).json.block.title, "Review PR #31");
    assert.doesNotMatch(p.prompt().prependContext, /Deep work/, "the prompt never names the private block title");
  } finally {
    await p.stop();
    await bar.close();
  }
});

test("scripts post and ask over HTTP: kept for the debrief during focus, never sent, answers fetched back", async () => {
  const bar = await fakeBar();
  const p = await harness({ bar: { address: bar.url, pollSeconds: 1 }, listen });
  try {
    await p.start();
    bar.block(BUSY_ID, "busy");
    await sleep(POLL_WAIT);
    const posted = await p.bar("POST", "/busybar/v1/post", { text: "Nightly build failed", from: "ci" });
    assert.equal(posted.status, 200);
    assert.equal(posted.json.state, "busy", "the script learns the user is focused");
    const asked = (await p.bar("POST", "/busybar/v1/ask", { text: "Deploy v2?", choices: ["Deploy", "Wait"], from: "deploy" })).json;
    assert.deepEqual((await p.bar("GET", `/busybar/v1/ask?id=${asked.id}`)).json, { id: asked.id, status: "waiting" });

    const doc = (await p.bar("GET", "/busybar/v1/debrief")).json;
    const byText = Object.fromEntries(doc.items.map((i: any) => [i.text, i]));
    assert.equal(byText["Nightly build failed"].agent, "ci");
    assert.deepEqual(byText["Deploy v2?"].choices, ["Deploy", "Wait"]);
    assert.equal(doc.block.held, 1, "counts as held in this block");

    bar.free();
    await sleep(POLL_WAIT);
    assert.deepEqual([p.sent, p.events], [[], []], "nothing is pushed anywhere, even after the block");

    assert.equal((await p.bar("POST", "/busybar/v1/answer", { id: asked.id, choice: 0 })).status, 200);
    assert.deepEqual((await p.bar("GET", `/busybar/v1/ask?id=${asked.id}`)).json, { id: asked.id, status: "answered", choice: 0, answer: "Deploy" });
    assert.ok(!p.logs.some((l) => /no session to go back to/.test(l)), "a script's ask is not an orphan");
  } finally {
    await p.stop();
    await bar.close();
  }
});

test("asks at the cap: scripts get 429, the agent tool says so, and the oldest ask still waits (#147)", async () => {
  const bar = await fakeBar();
  const p = await harness({ bar: { address: bar.url, pollSeconds: 1 }, listen });
  try {
    await p.start();
    const first = (await p.bar("POST", "/busybar/v1/ask", { text: "q0", choices: ["a", "b"], from: "ci" })).json;
    for (let i = 1; i < 20; i++) assert.equal((await p.bar("POST", "/busybar/v1/ask", { text: `q${i}`, choices: ["a", "b"], from: "ci" })).status, 200);
    const refused = await p.bar("POST", "/busybar/v1/ask", { text: "q20", choices: ["a", "b"], from: "ci" });
    assert.deepEqual([refused.status, refused.json], [429, { error: "too_many_asks" }]);
    assert.match(await p.tool("busybar_ask", { question: "One more?", choices: ["Yes", "No"] }), /Not asked: 20 questions in all, or 3 from this session, are already waiting/);
    assert.deepEqual((await p.bar("GET", `/busybar/v1/ask?id=${first.id}`)).json, { id: first.id, status: "waiting" });
  } finally {
    await p.stop();
    await bar.close();
  }
});

test("settings: release and focus context can be switched off; a slot set to off holds nothing", async () => {
  const bar = await fakeBar();
  const p = await harness({ bar: { address: bar.url, pollSeconds: 1 }, listen, releaseOnEnd: false, focusContext: false, presets: { custom: "off" } });
  try {
    await p.start();
    bar.block(CUSTOM_ID, "keep_out");
    await sleep(POLL_WAIT);
    assert.equal(p.sending({ to: "telegram:42", content: "custom is off" }), undefined);
    bar.block(BUSY_ID, "busy");
    await sleep(POLL_WAIT);
    assert.equal(p.sending({ to: "telegram:42", content: "held" })?.cancel, true);
    assert.equal(p.prompt(), undefined);
    bar.free();
    await sleep(POLL_WAIT);
    assert.equal(p.sent.length, 0, "kept for the debrief, not sent");
    assert.equal((await p.bar("GET", "/busybar/v1/debrief")).json.items[0].text, "held");
  } finally {
    await p.stop();
    await bar.close();
  }
});

test("no Bar address: nothing is held, status says how to fix it, the listener still runs", async () => {
  const p = await harness({ listen });
  try {
    await p.start();
    assert.ok(p.logs.some((l) => /WARN busybar: no Bar yet: pair it with a code/.test(l)));
    assert.equal(p.sending({ to: "telegram:42", content: "hi" }), undefined);
    const status = await p.tool("busybar_status", {});
    assert.match(status, /^Bar: unknown\nToday: 0 blocks, 0 min focused, 0 messages held\nStreak: 0 days; last 7 days: 0 blocks, 0 min\nPublic label on the front: none\nNo break-through rules added through busybar_rules.\nNot paired: on the Bar, open Clawback/);
    assert.match(status, new RegExp(`  Token: ${TOKEN}\\n  Listener address: http://127\\.0\\.0\\.1:(\\d+)  \\(loopback: this computer only\\)\\n`));
    const port = /127\.0\.0\.1:(\d+)/.exec(status)![1];
    assert.match(status, new RegExp(`busy-emulator allow-local ${port}\``), "the exact emulator command, with the bound port");
    const guest = await p.tool("busybar_status", {}, { ...TOOL_CTX, senderIsOwner: false });
    assert.ok(!guest.includes(TOKEN) && !guest.includes("127.0.0.1"), "only the owner sees the token and addresses");
    assert.match(guest, /shown only in a direct chat with the owner\. If that is you, set commands\.ownerAllowFrom/, "says how to get them");
    const unproven = await p.tool("busybar_status", {}, { sessionKey: "agent:main:discord:group:7", agentId: "main" });
    assert.ok(!unproven.includes(TOKEN), "a sender not proven to be the owner never sees the token");
    assert.match(unproven, /shown only in a direct chat with the owner/);
    // The owner in a group, or somewhere the plugin can't tell (#146): the token would land in a shared transcript.
    for (const sessionKey of ["agent:main:discord:group:7", "agent:main:slack:channel:c1:thread:9", "agent:main:subagent:x", undefined]) {
      const shared = await p.tool("busybar_status", {}, { sessionKey, agentId: "main", senderIsOwner: true });
      assert.ok(!shared.includes(TOKEN) && !shared.includes("Post token") && !shared.includes("127.0.0.1"), `no token for the owner in ${sessionKey}`);
      assert.match(shared, /shown only in a direct chat with the owner, never in a group\. Ask me there, or read the Bar's token on the gateway machine from plugins\.entries\.busybar\.config\.listen\.token/);
    }
    assert.match(await p.tool("busybar_status", {}, { ...TOOL_CTX, sessionKey: "agent:main:main" }), new RegExp(`Token: ${TOKEN}`), "the owner's main session");
    const merged = await p.tool("busybar_status", {}, { ...TOOL_CTX, sessionKey: "agent:main:main", config: { session: { groupScope: "main" } } });
    assert.ok(!merged.includes(TOKEN), "main is shared when rooms merge into it");
    assert.equal((await p.bar("GET", "/busybar/v1/health")).status, 200);
    // The human page at / needs no token and never shows it.
    const page = await fetch(`http://127.0.0.1:${port}/`);
    assert.equal(page.status, 200);
    const html = await page.text();
    assert.match(html, /BUSY Bar plugin for OpenClaw is running/);
    assert.ok(!html.includes(TOKEN));
  } finally {
    await p.stop();
  }
});

test("restart: a generated token is kept, and held messages survive", async () => {
  const bar = await fakeBar();
  const config = { bar: { address: bar.url, pollSeconds: 1 }, listen: { host: "127.0.0.1", port: 0, token: "" } };
  const first = await harness(config);
  let token = "";
  let postToken = "";
  try {
    await first.start();
    token = (await readFile(join(first.stateDir, "busybar", "listener-token"), "utf8")).trim();
    assert.ok(token.length >= 16);
    postToken = (await readFile(join(first.stateDir, "busybar", "listener-post-token"), "utf8")).trim();
    assert.ok(postToken.length >= 16 && postToken !== token, "a separate post token is generated too");
    const owner = await first.tool("busybar_status", {});
    assert.match(owner, new RegExp(`Token: ${token}`));
    assert.match(owner, new RegExp(`Post token: ${postToken}`), "the owner sees the scripts' post token");
    const guest = await first.tool("busybar_status", {}, { ...TOOL_CTX, senderIsOwner: false });
    assert.ok(!guest.includes(token) && !guest.includes(postToken));
    assert.ok(!guest.includes(first.stateDir), "a non-owner is not told where the tokens are kept");
    assert.ok(!first.logs.some((l) => l.includes(token) || l.includes(postToken)), "neither token is ever logged");
    // The post token gets past auth on post (an empty body is then a 400), but can't read the debrief.
    const port = /127\.0\.0\.1:(\d+)/.exec(owner)![1];
    const asPost = (method: string, path: string, body?: unknown) =>
      fetch(`http://127.0.0.1:${port}${path}`, {
        method,
        headers: { authorization: `Bearer ${postToken}`, "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      }).then((r) => r.status);
    assert.equal(await asPost("POST", "/busybar/v1/post", {}), 400);
    assert.equal(await asPost("GET", "/busybar/v1/debrief"), 403);
    bar.block(BUSY_ID, "busy");
    await sleep(POLL_WAIT);
    first.sending({ to: "telegram:42", content: "survive me" });
  } finally {
    await first.stop();
  }
  const second = await harness(config, first.stateDir);
  try {
    await second.start();
    const again = await second.tool("busybar_status", {});
    assert.match(again, new RegExp(`Token: ${token}`), "same token after restart");
    assert.match(again, new RegExp(`Post token: ${postToken}`), "same post token after restart");
    const doc = (await second.bar("GET", "/busybar/v1/debrief")).json;
    assert.equal(doc.items[0].text, "survive me");
    // After a restart mid-block the block carries on (one block, not two), and the held message goes out at the end.
    bar.free();
    await sleep(POLL_WAIT);
    assert.deepEqual(second.sent.map((s) => s.text), ["survive me"]);
    const after = (await second.bar("GET", "/busybar/v1/debrief")).json;
    assert.equal(after.ledger.blocks, 1);
    assert.equal(after.block.held, 1, "the resumed block kept its count");
  } finally {
    await second.stop();
    await bar.close();
  }
});

test("restart: a block that ended while the gateway was down is closed and released on the first reading", async () => {
  const bar = await fakeBar();
  const config = { bar: { address: bar.url, pollSeconds: 1 }, listen };
  const first = await harness(config);
  try {
    await first.start();
    bar.block(BUSY_ID, "busy");
    await sleep(POLL_WAIT);
    first.sending({ to: "telegram:42", content: "held across a restart" });
  } finally {
    await first.stop();
  }
  bar.free();
  const second = await harness(config, first.stateDir);
  try {
    await second.start();
    assert.deepEqual(second.sent.map((s) => s.text), ["held across a restart"], "sent without waiting for another block");
    const doc = (await second.bar("GET", "/busybar/v1/debrief")).json;
    assert.equal(doc.ledger.blocks, 1);
    assert.notEqual(doc.block.ended_at, 0);
  } finally {
    await second.stop();
    await bar.close();
  }
});

test("release: a failed send is retried while free, with a growing wait, without another block", async () => {
  const bar = await fakeBar();
  const p = await harness({ bar: { address: bar.url, pollSeconds: 1 }, listen });
  try {
    await p.start();
    bar.block(BUSY_ID, "busy");
    await sleep(POLL_WAIT);
    p.sending({ to: "x:1", content: "late channel" }, { ...CTX, channelId: "pigeon" });
    bar.free();
    await sleep(POLL_WAIT);
    assert.equal(p.sent.length, 0);
    p.adapters.add("pigeon");
    await sleep(2600);
    assert.deepEqual(p.sent.map((s) => s.text), ["late channel"], "retried after about 2 polls");
    await sleep(POLL_WAIT);
    assert.equal(p.sent.length, 1, "sent once");
  } finally {
    await p.stop();
    await bar.close();
  }
});

test("dismiss before release: the message leaves the debrief but is still sent (#115)", async () => {
  const bar = await fakeBar();
  const p = await harness({ bar: { address: bar.url, pollSeconds: 1 }, listen });
  try {
    await p.start();
    bar.block(BUSY_ID, "busy");
    await sleep(POLL_WAIT);
    p.sending({ to: "x:1", content: "PR is green" }, { ...CTX, channelId: "pigeon" });
    bar.free();
    await sleep(POLL_WAIT);
    assert.equal(p.sent.length, 0, "the send failed");
    const [item] = (await p.bar("GET", "/busybar/v1/debrief")).json.items;
    assert.equal(item.released, undefined, "not sent yet");
    assert.equal((await p.bar("POST", "/busybar/v1/dismiss", { id: item.id })).status, 200);
    assert.deepEqual((await p.bar("GET", "/busybar/v1/debrief")).json.items, [], "hidden from the debrief");
    p.adapters.add("pigeon");
    await sleep(2600);
    assert.deepEqual(p.sent.map((s) => s.text), ["PR is green"], "still delivered");
    assert.deepEqual((await p.bar("GET", "/busybar/v1/debrief")).json.items, []);
  } finally {
    await p.stop();
    await bar.close();
  }
});

test("restart after a long outage: the old block closes at its last-seen time; a new block starts fresh", async () => {
  const bar = await fakeBar();
  const config = { bar: { address: bar.url, pollSeconds: 1 }, listen };
  const closeBar = setTimeout(() => void bar.close(), 25_000);
  closeBar.unref();
  const first = await harness(config);
  try {
    await first.start();
    bar.block(BUSY_ID, "busy");
    await sleep(POLL_WAIT);
    first.sending({ to: "telegram:42", content: "from the old block" });
  } finally {
    await first.stop();
  }
  // Pretend the gateway was down for two hours after the Bar was last seen in focus.
  const rows = await readState(first.stateDir);
  const state = rows.state;
  const t = Math.round(Date.now() / 1000) - 7200;
  state.block.startedAt = t - 600;
  state.block.lastSeen = t;
  await writeState(first.stateDir, rows);

  // The Bar is in a new focus block now: the old one counts 10 min, and its message waits for this block's end.
  const second = await harness(config, first.stateDir);
  try {
    await second.start();
    assert.ok(second.logs.some((l) => /closed a focus block left open/.test(l)));
    let doc = (await second.bar("GET", "/busybar/v1/debrief")).json;
    assert.equal(doc.ledger.focus_min, 10, "the outage is not counted as focus");
    assert.equal(doc.ledger.blocks, 1, "the old block is closed; the new one counts when it ends");
    assert.equal(second.sent.length, 0, "nothing is sent during the new block");
    bar.free();
    await sleep(POLL_WAIT);
    assert.deepEqual(second.sent.map((s) => s.text), ["from the old block"]);
    doc = (await second.bar("GET", "/busybar/v1/debrief")).json;
    assert.equal(doc.ledger.blocks, 1, "the new block lasted seconds and held nothing, so it doesn't count (#49)");
  } finally {
    await second.stop();
  }

  // Same outage, but the Bar is free on restart: released on the first reading.
  const third = await harness(config);
  try {
    await third.start();
    bar.block(BUSY_ID, "busy");
    await sleep(POLL_WAIT);
    third.sending({ to: "telegram:42", content: "stale and free" });
  } finally {
    await third.stop();
  }
  const rows3 = await readState(third.stateDir);
  const s3 = rows3.state;
  s3.block.startedAt = t - 60;
  delete s3.block.lastSeen;
  await writeState(third.stateDir, rows3);
  bar.free();
  const fourth = await harness(config, third.stateDir);
  try {
    await fourth.start();
    assert.deepEqual(fourth.sent.map((s) => s.text), ["stale and free"]);
    assert.equal((await fourth.bar("GET", "/busybar/v1/debrief")).json.ledger.focus_min, 1);
  } finally {
    await fourth.stop();
    await bar.close();
  }
});

test("a failed send is tried once per reading, even when a retry is due as the block ends", async () => {
  const bar = await fakeBar();
  const p = await harness({ bar: { address: bar.url, pollSeconds: 1 }, listen });
  try {
    await p.start();
    bar.block(BUSY_ID, "busy");
    await sleep(POLL_WAIT);
    p.sending({ to: "x:1", content: "nowhere" }, { ...CTX, channelId: "pigeon" });
    bar.free();
    await sleep(POLL_WAIT); // attempt 1
    bar.block(BUSY_ID, "busy");
    await sleep(2600); // the retry comes due during the block, but nothing is sent in focus
    bar.free();
    await sleep(POLL_WAIT); // retry pass and block end in the same reading: one attempt, not two
    const logs = p.logs.filter((l) => /no outbound adapter for pigeon/.test(l));
    assert.equal(logs.length, 2);
    await p.stop();
    const state = (await readState(p.stateDir)).state;
    assert.equal(state.held.find((h: any) => h.text === "nowhere").attempts, 2);
  } finally {
    await p.stop();
    await bar.close();
  }
});

test("listener port in use: a clear warning, and agents still go quiet", async () => {
  const blocker = createServer();
  await new Promise<void>((r) => blocker.listen(0, "127.0.0.1", r));
  const a = blocker.address();
  const port = typeof a === "object" && a ? a.port : 0;
  const bar = await fakeBar();
  const p = await harness({ bar: { address: bar.url, pollSeconds: 1 }, listen: { host: "127.0.0.1", port, token: TOKEN }, timeZone: "Mars/Olympus" });
  try {
    await p.start();
    assert.ok(p.logs.some((l) => l.includes(`could not start on 127.0.0.1:${port} (port ${port} is in use)`)), p.logs.join("\n"));
    assert.ok(p.logs.some((l) => /WARN busybar: timeZone "Mars\/Olympus" is not a time zone/.test(l)));
    assert.match(await p.tool("busybar_status", {}), /listener for the Bar app is not running/);
    bar.block(BUSY_ID, "busy");
    await sleep(POLL_WAIT);
    assert.equal(p.sending({ to: "telegram:42", content: "still held" })?.cancel, true);
  } finally {
    await p.stop();
    await bar.close();
    await new Promise<void>((r) => blocker.close(() => r()));
  }
});

const DM = "agent:main:telegram:direct:77";
const dm = (sender: string, extra: Record<string, unknown> = {}) => ({ content: "hi, got a minute?", channel: "telegram", sessionKey: DM, senderId: sender, isGroup: false, ...extra });

test("auto-reply: off by default; on, once per sender per block, in place of the held reply, never while free", async () => {
  const bar = await fakeBar();
  const off = await harness({ bar: { address: bar.url, pollSeconds: 1 }, listen });
  const p = await harness({ bar: { address: bar.url, pollSeconds: 1 }, listen: { ...listen, port: 0 }, autoReply: { enabled: true, except: ["99"] } });
  const ctx = { ...CTX, sessionKey: DM };
  try {
    await off.start();
    await p.start();
    // Free: observed nothing, nothing rewritten.
    assert.equal(p.dispatch(dm("77")), undefined);
    assert.equal(p.sending({ to: "telegram:77", content: "sure" }, ctx), undefined);

    bar.block(BUSY_ID, "busy");
    await sleep(POLL_WAIT);
    // Off by default: the reply is just held.
    off.dispatch(dm("77"));
    assert.equal(off.sending({ to: "telegram:77", content: "sure" }, ctx)?.cancel, true);

    assert.equal(p.dispatch(dm("77")), undefined, "before_dispatch never claims the message");
    const first = p.sending({ to: "telegram:77", content: "Sure, the deploy is at 3." }, ctx);
    assert.match(first.content, /^Focused until \d\d:\d\d\. I'll pass this on after\.$/);
    assert.equal(first.cancel, undefined);
    assert.doesNotMatch(first.content, /Deep work/, "the block title stays private by default");
    assert.equal(p.sending({ to: "telegram:77", content: "second chunk" }, ctx)?.cancel, true, "only once");
    p.dispatch(dm("77"));
    assert.equal(p.sending({ to: "telegram:77", content: "again" }, ctx)?.cancel, true, "once per sender per block");

    // Groups, exempt senders, and agent messages nobody asked for get no auto-reply.
    p.dispatch(dm("55", { isGroup: true }));
    assert.equal(p.sending({ to: "telegram:55", content: "x" }, ctx)?.cancel, true);
    p.dispatch(dm("99"));
    assert.equal(p.sending({ to: "telegram:99", content: "x" }, ctx)?.cancel, true);
    assert.equal(p.sending({ to: "telegram:12", content: "proactive" }, { ...CTX, sessionKey: "agent:main:telegram:direct:12" })?.cancel, true);
    assert.equal(p.dispatch({ content: "no session", isGroup: false }), undefined);

    // The real reply goes out after the block.
    bar.free();
    await sleep(POLL_WAIT);
    assert.ok(p.sent.some((s) => s.text === "Sure, the deploy is at 3."));
    // A new block: the same sender gets one again.
    bar.block(BUSY_ID, "busy");
    await sleep(POLL_WAIT);
    p.dispatch(dm("77"));
    assert.ok(p.sending({ to: "telegram:77", content: "new block" }, ctx)?.content);
  } finally {
    await off.stop();
    await p.stop();
    await bar.close();
  }
});

test("auto-reply: custom text with name, minutes and title only when revealTitle is set; no end time reads 'the block ends'", async () => {
  const bar = await fakeBar();
  const p = await harness({
    bar: { address: bar.url, pollSeconds: 1 },
    listen,
    autoReply: { enabled: true, name: "Kit", text: "{name} is focused on {title} for {minutes} more min, until {until}.", revealTitle: true },
  });
  try {
    await p.start();
    bar.block(BUSY_ID, "busy");
    await sleep(POLL_WAIT);
    p.dispatch(dm("77"));
    assert.match(p.sending({ to: "telegram:77", content: "x" }, { ...CTX, sessionKey: DM }).content, /^Kit is focused on Deep work for 25 more min, until \d\d:\d\d\.$/);
  } finally {
    await p.stop();
    await bar.close();
  }
});

test("attachments are held and released whole (#112): handed to OpenClaw as one payload with the caption", async () => {
  const bar = await fakeBar();
  const p = await harness({ bar: { address: bar.url, pollSeconds: 1 }, listen });
  const media = (...mediaUrls: string[]) => ({ mediaUrls });
  try {
    await p.start();
    bar.block(BUSY_ID, "busy");
    await sleep(POLL_WAIT);
    assert.equal(p.sending({ to: "wa:1", content: "", metadata: media("file:///a.png") }, { ...CTX, channelId: "whatsapp" })?.cancel, true, "media alone is held");
    assert.equal(p.sending({ to: "dc:1", content: "see chart", metadata: media("file:///c.png", "file:///d.png") }, { ...CTX, channelId: "discord" })?.cancel, true);
    const items = (await p.bar("GET", "/busybar/v1/debrief")).json.items;
    assert.deepEqual(items.map((i: any) => [i.text, i.media]), [["see chart [2 attachments]", 2], ["[1 attachment]", 1]], "newest first");
    await p.stop();
    const state = (await readState(p.stateDir)).state;
    assert.deepEqual(state.held.map((h: any) => h.media).sort(), [["file:///a.png"], ["file:///c.png", "file:///d.png"]], "kept with its attachments across a restart");
    await p.start();
    bar.free();
    await sleep(POLL_WAIT);
    assert.deepEqual(
      p.sent.map((s) => [s.channel, s.kind, s.text, s.mediaUrl, s.payload?.mediaUrls]),
      [
        ["whatsapp", "media", "", "file:///a.png", undefined],
        ["discord", "payload", "see chart", "file:///c.png", ["file:///c.png", "file:///d.png"]],
      ],
    );
  } finally {
    await p.stop();
    await bar.close();
  }
});

test("auto-reply never carries the held message's attachments (#112)", async () => {
  const bar = await fakeBar();
  const p = await harness({ bar: { address: bar.url, pollSeconds: 1 }, listen, autoReply: { enabled: true } });
  const ctx = { ...CTX, sessionKey: DM };
  try {
    await p.start();
    bar.block(BUSY_ID, "busy");
    await sleep(POLL_WAIT);
    p.dispatch(dm("77"));
    const result = p.sending({ to: "telegram:77", content: "here's the chart", metadata: { mediaUrls: ["file:///c.png"] } }, ctx);
    assert.equal(result.cancel, true, "the original is cancelled, not rewritten");
    // The auto-reply goes out through OpenClaw's delivery during focus: the plugin's own message is not held again.
    assert.equal(result.content, undefined);
    await sleep(50);
    assert.equal(p.sent.length, 1);
    assert.match(p.sent[0].text, /^Focused until \d\d:\d\d\. I'll pass this on after\.$/);
    assert.equal(p.sent[0].mediaUrl, undefined);
    assert.equal(p.sent[0].to, "telegram:77");
    // A channel with no adapter: the auto-reply can't go out, said in the log, and the message is still held.
    p.dispatch(dm("78", { channel: "nowhere" }));
    assert.equal(p.sending({ to: "nowhere:78", content: "", metadata: { mediaUrls: ["file:///d.png"] } }, { ...ctx, channelId: "nowhere" })?.cancel, true);
    await sleep(50);
    assert.ok(p.logs.some((l) => /OpenClaw did not take a message for nowhere: no outbound adapter for nowhere/.test(l)));
  } finally {
    await p.stop();
    await bar.close();
  }
});

test("busybar_rules: the owner adds, lists and removes rules; they break through, persist and show in status", async () => {
  const bar = await fakeBar();
  const p = await harness({ bar: { address: bar.url, pollSeconds: 1 }, listen, packs: { approvals: "urgent" }, allow: { channels: ["sms"] } });
  try {
    await p.start();
    bar.block(BUSY_ID, "busy");
    await sleep(POLL_WAIT);
    assert.equal(p.sending({ to: "telegram:555", content: "dinner?" })?.cancel, true);
    const added = await p.tool("busybar_rules", { action: "add", level: "allow", match: "to", value: "555", note: "my partner" });
    assert.match(added, /^Rule r\d+ allow to 555 \(my partner\) is in place\.$/);
    assert.equal(p.sending({ to: "telegram:555", content: "dinner?" }), undefined, "the partner gets through in Deep work");
    assert.equal(await p.tool("busybar_rules", { action: "add", level: "allow", match: "to", value: "555" }), added, "no duplicate");
    await p.tool("busybar_rules", { action: "add", level: "allow", match: "agent", value: "pager" });
    assert.equal(p.sending({ to: "telegram:1", content: "page" }, { ...CTX, sessionKey: "agent:pager:telegram:direct:1" }), undefined, "agent rule");
    await p.tool("busybar_rules", { action: "add", level: "urgent", match: "keyword", value: "server on fire" });
    assert.equal(p.sending({ to: "telegram:1", content: "server on fire" })?.cancel, true, "urgent rules don't apply in Deep work");
    assert.equal(p.sending({ to: "telegram:1", content: "approval needed for #31" })?.cancel, true, "packs at urgent don't either");
    assert.match(await p.tool("busybar_rules", { action: "add", level: "allow" }), /give level/);

    const list = await p.tool("busybar_rules", { action: "list" });
    assert.match(list, /Rules from the config: allow channel sms; urgent keyword urgent/);
    assert.match(list, /r\d+ allow agent pager/);
    assert.match(list, /approvals = urgent/);
    const status = await p.tool("busybar_status", {});
    assert.match(status, /Break-through rules added through busybar_rules:\n {2}r\d+ allow to 555 \(my partner\)/);
    assert.match(status, /Keyword packs on: approvals \(urgent\)/);
    const guest = await p.tool("busybar_status", {}, { ...TOOL_CTX, senderIsOwner: false });
    assert.match(guest, /3 break-through rules added through busybar_rules \(shown to the owner\)/);
    assert.doesNotMatch(guest, /555/);
    assert.match(await p.tool("busybar_rules", { action: "add", level: "allow", match: "to", value: "1" }, { ...TOOL_CTX, senderIsOwner: false }), /Only the owner/);

    // CUSTOM is Urgent only: urgent rules and packs now break through.
    bar.block(CUSTOM_ID, "keep_out");
    await sleep(POLL_WAIT);
    assert.equal(p.sending({ to: "telegram:1", content: "server on fire" }), undefined);
    assert.equal(p.sending({ to: "telegram:1", content: "Approval needed for #31" }), undefined);

    const id = /Rule (r\d+)/.exec(added)![1]!;
    assert.equal(await p.tool("busybar_rules", { action: "remove", id }), `Removed rule ${id}.`);
    assert.equal(await p.tool("busybar_rules", { action: "remove", id }), `No rule ${id}.`);
    assert.match(await p.tool("busybar_rules", { action: "remove" }), /Give the id/);
    assert.equal(p.sending({ to: "telegram:555", content: "dinner?" })?.cancel, true);
  } finally {
    await p.stop();
  }
  // Rules survive a restart.
  const again = await harness({ bar: { address: bar.url, pollSeconds: 1 }, listen }, p.stateDir);
  try {
    await again.start();
    assert.match(await again.tool("busybar_rules", { action: "list" }), /allow agent pager/);
    assert.match(await again.tool("busybar_rules", { action: "list" }), /Rules from the config: urgent keyword urgent, asap/);
  } finally {
    await again.stop();
    await bar.close();
  }
});

test("busybar_label: the owner sets, shows and clears a public label; guests can't; it reaches the debrief, block titles don't", async () => {
  const bar = await fakeBar();
  const p = await harness({ bar: { address: bar.url, pollSeconds: 1 }, listen, timeZone: "UTC" });
  try {
    await p.start();
    const tool = p.tools(TOOL_CTX).find((t) => t.name === "busybar_label");
    assert.match(tool.description, /PUBLIC/);
    assert.equal(await p.tool("busybar_label", { action: "show" }), "No label is set.");
    assert.equal(await p.tool("busybar_label", { action: "clear" }), "No label was set.");
    assert.match(await p.tool("busybar_label", { action: "set" }), /give action set and text/);
    assert.match(await p.tool("busybar_label", { action: "set", text: "是" }), /needs printable ASCII/);
    assert.match(await p.tool("busybar_label", { action: "set", text: "Writing the Q4 report" }, { ...TOOL_CTX, senderIsOwner: false }), /Only the owner/);
    assert.equal((await p.bar("GET", "/busybar/v1/debrief")).json.label, null);

    const set = await p.tool("busybar_label", { action: "set", text: "Writing the Q4 report" });
    assert.match(set, /^The front of the Bar will show "Writing the Q4 report"\. It is public/);
    assert.match(await p.tool("busybar_label", { action: "set", text: "Writing the Q4 report for the board" }), /show "Writing the Q4 report f~" \(shortened or cleaned/);
    assert.match(await p.tool("busybar_label", { action: "set", text: "Deep work:  API design", minutes: 30 }), /show "Deep work: API design", until about \d\d:\d\d\./);
    // The suggestion's title stays private: only the label is the public line.
    await p.tool("busybar_suggest_block", { title: "Client X layoffs memo", minutes: 25 });
    const doc = (await p.bar("GET", "/busybar/v1/debrief")).json;
    assert.equal(doc.label, "Deep work: API design");
    assert.equal(doc.v, 1);
    assert.match(await p.tool("busybar_label", { action: "show" }, { ...TOOL_CTX, senderIsOwner: false }), /shows "Deep work: API design" \(set by main\)/);
    assert.match(await p.tool("busybar_status", {}), /Public label on the front: "Deep work: API design"/);
    assert.equal(await p.tool("busybar_label", { action: "clear" }), "Label cleared.");
    assert.equal((await p.bar("GET", "/busybar/v1/debrief")).json.label, null);
  } finally {
    await p.stop();
    await bar.close();
  }
});

/** A Bar that runs Clawback and shows a pairing code, on top of the usual focus endpoints. */
async function pairingBar(code = "4K7Q9M") {
  const base = await fakeBar();
  const puts: any[] = [];
  const settings = { version: 1, values: { address: "", token: "", screens: "back_private", demo: false } };
  const server = createServer((req, res) => {
    res.setHeader("content-type", "application/json");
    const url = new URL(req.url ?? "/", "http://bar");
    if (url.pathname === "/api/storage/read") return res.end(JSON.stringify({ v: 1, code, expires_ms: Date.now() + 60_000 }));
    if (url.pathname === "/api/time") return res.end(JSON.stringify({ timestamp: new Date().toISOString() }));
    if (url.pathname === "/api/apps/settings" && req.method === "PUT") {
      let body = "";
      req.on("data", (c) => (body += c)).on("end", () => {
        puts.push(JSON.parse(body));
        res.end('{"result":"OK"}');
      });
      return;
    }
    if (url.pathname === "/api/apps/settings") return res.end(JSON.stringify(settings));
    // Everything else is the focus watcher's: pass it on to the plain fake Bar.
    fetch(`${base.url}${req.url}`).then(async (r) => res.end(await r.text()));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const a = server.address();
  return { ...base, url: `http://127.0.0.1:${typeof a === "object" && a ? a.port : 0}`, puts, close: async () => {
    await new Promise<void>((r) => server.close(() => r()));
    await base.close();
  } };
}

test("pairing: a code connects both ways, the Bar is remembered, and focus is watched from then on", async () => {
  const bar = await pairingBar();
  const p = await harness({ bar: { pollSeconds: 1 }, listen });
  try {
    await p.start();
    assert.match(await p.tool("busybar_pair", { code: "abc" }), /6 letters and digits/);
    const answer = await p.tool("busybar_pair", { code: "4k7-q9m", bar: bar.url });
    assert.match(answer, /^Paired\. The Bar at http:\/\/127\.0\.0\.1:\d+ now calls this gateway at http:\/\/127\.0\.0\.1:\d+/);
    assert.equal(bar.puts.length, 1);
    assert.equal(bar.puts[0].values.token, TOKEN);
    assert.equal(bar.puts[0].values.demo, false);
    assert.equal((await readState(p.stateDir))["bar-address"], bar.url);
    assert.doesNotMatch(await p.tool("busybar_status", {}), /Not paired/);
    bar.block(BUSY_ID, "busy");
    await sleep(POLL_WAIT);
    assert.equal(p.sending({ to: "telegram:42", content: "later" })?.cancel, true);
  } finally {
    await p.stop();
  }
  // After a restart the paired Bar is watched without any config.
  const again = await harness({ bar: { pollSeconds: 1 }, listen }, p.stateDir);
  try {
    await again.start();
    await sleep(POLL_WAIT);
    assert.equal(again.sending({ to: "telegram:42", content: "still later" })?.cancel, true, "the paired Bar is watched after a restart");
  } finally {
    await again.stop();
    await bar.close();
  }
});

test("pairing: only the owner gets the tool, and a configured Bar address is not overwritten", async () => {
  const bar = await pairingBar();
  const p = await harness({ bar: { address: bar.url, pollSeconds: 1 }, listen });
  try {
    assert.equal(p.tools({ ...TOOL_CTX, senderIsOwner: false }).some((t: any) => t.name === "busybar_pair"), false);
    assert.match(await p.tool("busybar_pair", { code: "4K7Q9M" }), /isn't running yet/);
    await p.start();
    assert.match(await p.tool("busybar_pair", { code: "4K7Q9M" }), /^Paired/);
    assert.equal((await readState(p.stateDir))["bar-address"], undefined);
    assert.match(await p.tool("busybar_pair", { code: "ZZZZZZ" }), /No Bar is showing that code/);
  } finally {
    await p.stop();
    await bar.close();
  }
});

test("state from before 0.3: state.json and bar-address move into OpenClaw's plugin state once, then the files are deleted", async () => {
  const bar = await fakeBar();
  const dir = await mkdtemp(join(tmpdir(), "busybar-plugin-"));
  const old = join(dir, "busybar");
  const { mkdir } = await import("node:fs/promises");
  await mkdir(old, { recursive: true });
  await writeFile(join(old, "state.json"), JSON.stringify({ seq: 7, held: [{ id: "h7", kind: "held", agent: "main", channel: "telegram", to: "telegram:42", text: "from 0.2", at: 1, released: false }] }), "utf8");
  await writeFile(join(old, "bar-address"), `${bar.url}\n`, "utf8");
  const p = await harness({ bar: { pollSeconds: 1 }, listen }, dir);
  try {
    await p.start();
    assert.ok(p.logs.some((l) => /moved state\.json into OpenClaw's plugin state/.test(l)));
    await assert.rejects(readFile(join(old, "state.json"), "utf8"), "the old file with private text is gone");
    await assert.rejects(readFile(join(old, "bar-address"), "utf8"));
    const rows = await readState(dir);
    assert.equal(rows["bar-address"], bar.url);
    assert.equal(rows.state.held[0].text, "from 0.2");
    assert.deepEqual((await p.bar("GET", "/busybar/v1/debrief")).json.items.map((i: any) => i.text), ["from 0.2"]);
    // The paired Bar from the old file is watched.
    bar.block(BUSY_ID, "busy");
    await sleep(POLL_WAIT);
    assert.equal(p.sending({ to: "telegram:42", content: "held" })?.cancel, true);
  } finally {
    await p.stop();
    await bar.close();
  }
});


test("security: one session can't fill the Bar with asks", async () => {
  const p = await harness({ bar: { pollSeconds: 1 }, listen });
  try {
    await p.start();
    for (let i = 0; i < 3; i++) assert.match(await p.tool("busybar_ask", { question: `q${i}?`, choices: ["Yes", "No"] }), /^Asked as a\d+/);
    assert.match(await p.tool("busybar_ask", { question: "q3?", choices: ["Yes", "No"] }), /^Not asked: .* 3 from this session/);
    assert.match(await p.tool("busybar_ask", { question: "other?", choices: ["Yes", "No"] }, { ...TOOL_CTX, sessionKey: "agent:ops:cron:nightly" }), /^Asked as/, "another session still can");
  } finally {
    await p.stop();
  }
});

test("security: pairing and break-through rules wait for OpenClaw's approval; other tools don't", async () => {
  const p = await harness({ bar: { pollSeconds: 1 }, listen });
  const gate = p.hook("before_tool_call");
  const pair = gate({ toolName: "busybar_pair", params: { code: "4K7Q9M", bar: "http://192.168.1.30" } }, {});
  assert.equal(pair.requireApproval.title, "Pair a BUSY Bar");
  assert.match(pair.requireApproval.description, /to http:\/\/192\.168\.1\.30, with pairing code 4K7Q9M\. Approve only if you read this code off your own Bar/);
  assert.deepEqual(pair.requireApproval.allowedDecisions, ["allow-once", "deny"], "never allowed for good");
  assert.match(gate({ toolName: "busybar_pair", params: { code: "4K7Q9M" } }, {}).requireApproval.description, /the Bar found on this network/);
  const rule = gate({ toolName: "busybar_rules", params: { action: "add", level: "allow", match: "to", value: "555" } }, {});
  assert.match(rule.requireApproval.description, /\(allow\) when to is "555"/);
  assert.equal(gate({ toolName: "busybar_rules", params: { action: "list" } }, {}), undefined);
  assert.equal(gate({ toolName: "busybar_ask", params: {} }, {}), undefined);
});

test("security: tokens can be replaced; each pairing gives the Bar a new token", async () => {
  const bar = await pairingBar();
  const p = await harness({ bar: { pollSeconds: 1 }, listen: { host: "127.0.0.1", port: 0 } });
  try {
    await p.start();
    const first = /Token: (\S+)/.exec(await p.tool("busybar_status", {}))![1]!;
    assert.match(await p.tool("busybar_pair", { code: "4K7Q9M", bar: bar.url }), /^Paired/);
    const given = bar.puts[0].values.token;
    assert.notEqual(given, first, "pairing sends a new token, not the old one");
    assert.ok(given.length >= 40);
    assert.equal((await readFile(join(p.stateDir, "busybar", "listener-token"), "utf8")).trim(), given, "kept for restarts");
    const status = await p.tool("busybar_status", {});
    assert.match(status, new RegExp(`Token: ${given}`));

    // The post token: replaced at once, the old one refused.
    const oldPost = /Post token: (\S+)/.exec(status)![1]!;
    const url = /listener for the Bar app on (\S+)/.exec(p.logs.join("\n"))![1]!;
    const post = (token: string) => fetch(`${url}/busybar/v1/post`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: '{"text":"hi"}' });
    assert.equal((await post(oldPost)).status, 200);
    const rotated = await p.tool("busybar_rotate", { token: "post" });
    const newPost = /New post token: (\S+)/.exec(rotated)![1]!;
    assert.equal((await post(oldPost)).status, 401, "the old post token stops working");
    assert.equal((await post(newPost)).status, 200);

    // The Bar token: replaced, and the Bar has to pair again.
    assert.match(await p.tool("busybar_rotate", { token: "bar" }), /Pair the Bar again/);
    const debrief = (token: string) => fetch(`${url}/busybar/v1/debrief`, { headers: { authorization: `Bearer ${token}` } });
    assert.equal((await debrief(given)).status, 401, "the old Bar token stops working");
    assert.ok(!p.logs.some((l) => l.includes(newPost) || l.includes(given)), "no token is logged");

    // Only the owner, only in a direct chat.
    assert.match(await p.tool("busybar_rotate", { token: "post" }, { ...TOOL_CTX, senderIsOwner: false }), /Only the owner/);
    assert.match(await p.tool("busybar_rotate", { token: "post" }, { ...TOOL_CTX, sessionKey: "agent:main:telegram:group:-100" }), /Only the owner/);
  } finally {
    await p.stop();
    await bar.close();
  }
});

test("security: a token set in openclaw.json is not replaced by the plugin, and a short one is not used", async () => {
  const p = await harness({ bar: { pollSeconds: 1 }, listen: { ...listen, postToken: "short" } });
  try {
    await p.start();
    assert.match(await p.tool("busybar_rotate", { token: "bar" }), /set in openclaw\.json/);
    assert.ok(p.logs.some((l) => /listen\.postToken is shorter than 16 characters, so it is ignored/.test(l)));
    assert.match(await p.tool("busybar_rotate", { token: "post" }), /^New post token: /, "the short one was replaced by a generated one");
  } finally {
    await p.stop();
  }
});
