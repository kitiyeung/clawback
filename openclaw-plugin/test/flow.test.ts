// Drives the whole plugin through a fake OpenClaw API and a fake Bar: a block starts, an agent message is held,
// the Bar app reads the debrief and answers, the block ends and the message goes out where it was headed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import entry from "../src/index.js";
import { fakeDurableDelivery, fakeRuntimeState } from "./fake-host.js";

const BUSY_ID = "11111111-1111-1111-1111-111111111111";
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

test("hold during BUSY, debrief, answer, release after the block", async () => {
  const bar = fakeBar();
  const hooks = new Map<string, (event: any, ctx: any) => any>();
  let factory: ((ctx: any) => any[]) | null = null;
  let service: any = null;
  const sent: any[] = [];
  const events: any[] = [];
  const logs: string[] = [];
  const api: any = {
    pluginConfig: { bar: { address: await bar.url, pollSeconds: 1 }, listen: { host: "127.0.0.1", port: 0, token: "test-token-0123456789" } },
    config: {},
    logger: { info: (m: string) => logs.push(m), warn: (m: string) => logs.push(m) },
    on: (name: string, h: any) => hooks.set(name, h),
    registerTool: (f: any) => (factory = f),
    registerHttpRoute: () => undefined,
    registerService: (s: any) => (service = s),
    runtime: {
      channel: { outbound: { loadAdapter: async () => ({ sendText: async (ctx: any) => sent.push(ctx) }) } },
      state: fakeRuntimeState(() => stateDir),
      system: { enqueueSystemEvent: (text: string, opts: any) => events.push({ text, opts }), requestHeartbeat: () => undefined },
    },
  };
  (entry as any).register(api);
  fakeDurableDelivery(api, hooks);
  const stateDir = await mkdtemp(join(tmpdir(), "busybar-"));
  await service.start({ stateDir, config: {}, logger: api.logger });
  const listenUrl = /listener for the Bar app on (\S+)/.exec(logs.join("\n"))![1]!;
  const auth = { authorization: "Bearer test-token-0123456789" };

  const sending = hooks.get("message_sending")!;
  const ctx = { channelId: "telegram", accountId: "default", sessionKey: "agent:main:telegram:direct:42" };
  assert.equal(sending({ to: "telegram:42", content: "hello" }, ctx), undefined, "free: nothing held");

  bar.set({ type: "SIMPLE", card_id: BUSY_ID, time_left_ms: 1_500_000, is_paused: false, busy_bar_settings: { theme: "busy" } });
  await sleep(1300);
  const held = sending({ to: "telegram:42", content: "PR #31 is green" }, ctx);
  assert.equal(held?.cancel, true, "BUSY: held");
  const prompt = hooks.get("before_prompt_build")!({}, {});
  assert.match(prompt.prependContext, /in a focus block until about/);
  assert.doesNotMatch(prompt.prependContext, /Deep work/, "the private block title is not in every agent's prompt");

  const tools = factory!({ sessionKey: "agent:main:telegram:direct:42", agentId: "main" });
  const askTool = tools.find((t) => t.name === "busybar_ask");
  await askTool.execute("call1", { question: "Ship v1 today?", choices: ["Yes", "No"] });
  await tools.find((t) => t.name === "busybar_suggest_block").execute("call2", { title: "Review PR #31", minutes: 25 });

  assert.equal((await fetch(`${listenUrl}/busybar/v1/debrief`)).status, 401);
  assert.equal((await fetch(`${listenUrl}/busybar/v1/health`)).status, 200);
  const doc: any = await (await fetch(`${listenUrl}/busybar/v1/debrief`, { headers: auth })).json();
  assert.equal(doc.state, "busy");
  assert.equal(doc.items[0].kind, "ask");
  assert.equal(doc.items[1].text, "PR #31 is green");
  assert.equal(doc.next.title, "Review PR #31");

  bar.set({ type: "NOT_STARTED" });
  await sleep(1300);
  assert.equal(sent.length, 1, "released after the block");
  assert.equal(sent[0].to, "telegram:42");
  assert.equal(sent[0].text, "PR #31 is green");

  const answer = await fetch(`${listenUrl}/busybar/v1/answer`, { method: "POST", headers: { ...auth, "content-type": "application/json" }, body: JSON.stringify({ id: doc.items[0].id, choice: 0 }) });
  assert.equal(answer.status, 200);
  assert.match(events[0].text, /"Yes"/);
  assert.equal(events[0].opts.sessionKey, "agent:main:telegram:direct:42");

  const after: any = await (await fetch(`${listenUrl}/busybar/v1/debrief`, { headers: auth })).json();
  assert.equal(after.ledger.blocks, 1);
  assert.equal(after.block.held, 1);

  await service.stop();
  bar.server.close();
});
