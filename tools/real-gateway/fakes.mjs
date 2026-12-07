// Test doubles for a real-gateway run: a fake Telegram Bot API and a scripted OpenAI-compatible model.
// Everything else (OpenClaw gateway, Telegram channel plugin, busybar plugin, emulator) is real.
// Usage: node fakes.mjs <telegramPort> <modelPort> <logDir>   (see docs/real-gateway-run.md)
//   POST /inject {"text": "..."} on the Telegram port sends a user DM to the bot.
//   GET /sent on the Telegram port lists what the bot sent.
import http from "node:http";
import { appendFileSync, writeFileSync } from "node:fs";

const [tgPort = "8081", llmPort = "8082", logDir = "."] = process.argv.slice(2);
const log = (file, obj) => appendFileSync(`${logDir}/${file}`, JSON.stringify({ t: new Date().toISOString(), ...obj }) + "\n");

// ---------- fake Telegram Bot API ----------
const USER = { id: 4242, is_bot: false, first_name: "Kit", username: "kit_test" };
const CHAT = { id: 4242, type: "private", first_name: "Kit", username: "kit_test" };
let updateId = Math.floor(Date.now() / 1000), messageId = Math.floor(Date.now() / 1000) % 100000;
const updates = [];
const waiters = [];
const sent = [];

function body(req) {
  return new Promise((resolve) => {
    let b = "";
    req.on("data", (c) => (b += c));
    req.on("end", () => {
      if (!b) return resolve({});
      const ct = req.headers["content-type"] ?? "";
      try {
        if (ct.includes("json")) return resolve(JSON.parse(b));
        if (ct.includes("x-www-form-urlencoded")) return resolve(Object.fromEntries(new URLSearchParams(b)));
        if (ct.includes("multipart")) {
          const out = {};
          for (const m of b.matchAll(/name="([^"]+)"\r\n\r\n([\s\S]*?)\r\n--/g)) out[m[1]] = m[2];
          return resolve(out);
        }
        resolve(JSON.parse(b));
      } catch {
        resolve({ raw: b });
      }
    });
  });
}
const json = (res, code, obj) => {
  res.writeHead(code, { "content-type": "application/json" });
  res.end(JSON.stringify(obj));
};
function flush() {
  while (waiters.length && updates.length) {
    const w = waiters.shift();
    clearTimeout(w.timer);
    const out = updates.filter((u) => u.update_id >= w.offset);
    updates.length = 0;
    json(w.res, 200, { ok: true, result: out });
  }
}

http
  .createServer(async (req, res) => {
    const url = new URL(req.url, "http://x");
    const p = await body(req);
    const params = { ...Object.fromEntries(url.searchParams), ...p };
    if (url.pathname === "/inject") {
      const msg = { message_id: messageId++, from: USER, chat: CHAT, date: Math.floor(Date.now() / 1000), text: params.text };
      updates.push({ update_id: updateId++, message: msg });
      log("telegram.jsonl", { dir: "in", text: params.text });
      flush();
      return json(res, 200, { ok: true });
    }
    if (url.pathname === "/sent") return json(res, 200, sent);
    const m = /^\/bot[^/]+\/(\w+)$/.exec(url.pathname);
    if (!m) return json(res, 404, { ok: false, description: "Not Found" });
    const method = m[1];
    if (method !== "getUpdates") log("telegram-api.jsonl", { method, params });
    switch (method) {
      case "getMe":
        return json(res, 200, { ok: true, result: { id: 777, is_bot: true, first_name: "Claw", username: "claw_test_bot", can_join_groups: true, can_read_all_group_messages: false, supports_inline_queries: false } });
      case "getUpdates": {
        const offset = Number(params.offset ?? 0);
        const ready = updates.filter((u) => u.update_id >= offset);
        if (ready.length) {
          updates.length = 0;
          return json(res, 200, { ok: true, result: ready });
        }
        const timeout = Math.min(Number(params.timeout ?? 0), 25) * 1000;
        const w = { res, offset, timer: setTimeout(() => { waiters.splice(waiters.indexOf(w), 1); json(res, 200, { ok: true, result: [] }); }, timeout) };
        waiters.push(w);
        return;
      }
      case "sendMessage":
      case "editMessageText": {
        const msg = { message_id: messageId++, from: { id: 777, is_bot: true, first_name: "Claw" }, chat: CHAT, date: Math.floor(Date.now() / 1000), text: params.text };
        sent.push({ at: new Date().toISOString(), method, chat_id: params.chat_id, text: params.text });
        log("telegram.jsonl", { dir: "out", method, chat_id: params.chat_id, text: params.text });
        return json(res, 200, { ok: true, result: msg });
      }
      case "getChat":
        return json(res, 200, { ok: true, result: CHAT });
      default:
        return json(res, 200, { ok: true, result: true });
    }
  })
  .listen(Number(tgPort), "127.0.0.1", () => console.log(`fake telegram on ${tgPort}`));

// ---------- scripted model (OpenAI chat completions) ----------
// The "model" is a small script keyed on the last user message, so the run is repeatable.
function textOf(m) {
  return typeof m.content === "string" ? m.content : (m.content ?? []).map((c) => c.text ?? "").join("\n");
}
// Index of the start of the current turn: the last user message (not runtime context) after the last plain assistant reply.
function turnStart(messages) {
  let i = messages.length - 1;
  while (i >= 0 && !(messages[i].role === "assistant" && !messages[i].tool_calls?.length)) i--;
  return i + 1;
}
function lastUserText(messages) {
  const from = turnStart(messages);
  const users = messages.slice(from).filter((m) => m.role === "user");
  const own = users.filter((m) => !textOf(m).startsWith("OpenClaw runtime context"));
  return (own.length ? own : users).map(textOf).join("\n");
}
let callId = 1;
const call = (name, args) => ({ tool: { id: `call_${callId++}`, name, arguments: JSON.stringify(args) } });
function intent(u) {
  const lines = u.split("\n").filter((l) => l.trim());
  const cmd = (re) => re.exec(lines[lines.length - 1] ?? "") ?? re.exec(u);
  let m;
  if ((m = cmd(/run:\s*(.+)$/))) return { name: "exec", args: { command: m[1] } };
  if (cmd(/bar status/i)) return { name: "busybar_status", args: {} };
  if ((m = cmd(/post:\s*(.+)$/))) return { name: "busybar_post", args: { text: m[1] } };
  if ((m = cmd(/ask:\s*([^|]+)\|(.+)$/))) return { name: "busybar_ask", args: { question: m[1].trim(), choices: m[2].split("/").map((s) => s.trim()) } };
  if ((m = cmd(/suggest:\s*(.+?)\s+(\d+)$/))) return { name: "busybar_suggest_block", args: { title: m[1], minutes: Number(m[2]) } };
  if ((m = cmd(/notify:\s*(.+)$/))) return { name: "message", args: { action: "send", channel: "telegram", target: "4242", message: m[1] } };
  if ((m = cmd(/say:\s*(.+)$/))) return { text: m[1] };
  if (/BUSY Bar: the user answered/.test(u)) return { text: `Thanks, going with "${/with "([^"]+)"/.exec(u)?.[1] ?? "?"}".` };
  return { text: `ok (${u.slice(-80).replace(/\s+/g, " ")})` };
}
// A Workboard worker (started by Start or dispatch): the prompt carries "Card id:" and "Claim token:". The script
// heartbeats twice, then completes the card with a summary, the way the worker protocol in the prompt asks.
// A card whose notes say "finish: reply" ends its run with a plain answer instead, without workboard_complete.
// WORKER_STEP_MS (default 20000) is how long each step "works" before answering, so the card stays running.
const WORKER_STEPS = (id, token, reply) => [
  { name: "workboard_heartbeat", args: { id, token, note: "Started: reading the card" } },
  { name: "workboard_heartbeat", args: { id, token, note: "Halfway: checks running" } },
  { name: "workboard_complete", args: { id, token, summary: "Done by the scripted worker: 3 checks passed, nothing left to do.", proof: { status: "passed", label: "scripted checks" } } },
].slice(0, reply ? 2 : 3);
function workerPlan(messages, tools) {
  const turn = messages.slice(turnStart(messages));
  const prompt = turn.filter((m) => m.role === "user").map(textOf).join("\n");
  const id = /Card id:\s*(\S+)/.exec(prompt)?.[1];
  const token = /Claim token:\s*(\S+)/.exec(prompt)?.[1];
  if (!id || !token) return null;
  const steps = WORKER_STEPS(id, token, /finish:\s*reply/i.test(prompt));
  // Count the worker steps already taken in this turn (each is one direct call, or tool_search + dispatch_action).
  const calls = turn.filter((m) => m.role === "assistant").flatMap((m) => m.tool_calls ?? []).map((c) => c.function?.name);
  const done = calls.filter((n) => n?.startsWith("workboard_") || n === "dispatch_action").length;
  if (done >= steps.length) return { text: "Card complete: 3 checks passed." };
  const step = steps[done];
  const work = done > 0; // the first heartbeat goes out right away, later steps after some "work"
  if (tools.includes(step.name)) return { ...call(step.name, step.args), work };
  const searched = calls.filter((n) => n === "tool_search").length;
  if (searched <= done) return { ...call("tool_search", { query: step.name.replace(/_/g, " ") }), work };
  return call("dispatch_action", { id: step.name, args: step.args });
}

// A tiny agent loop: call the tool directly, or find it with tool_search and run it with dispatch_action.
function plan(messages, tools) {
  const worker = workerPlan(messages, tools);
  if (worker) return worker;
  const turn = messages.slice(turnStart(messages));
  const results = turn.filter((m) => m.role === "tool");
  const all = turn.filter((m) => m.role === "user").map(textOf).join("\n");
  const answered = /BUSY Bar: the user answered your question \\?"([^"\\]+)\\?" with \\?"([^"\\]+)/.exec(all);
  const want = answered ? { text: `Thanks, going with "${answered[2]}" on "${answered[1]}".` } : intent(lastUserText(messages));
  if (want.text) return { text: want.text };
  const direct = tools.includes(want.name);
  const steps = direct ? 1 : 2;
  if (results.length >= steps) {
    const out = textOf(results[results.length - 1]);
    return { text: `Done. ${out}`.slice(0, 900) };
  }
  if (direct) return call(want.name, want.args);
  if (results.length === 0) return call("tool_search", { query: want.name.replace(/_/g, " ") });
  return call("dispatch_action", { id: want.name, args: want.args });
}

http
  .createServer(async (req, res) => {
    const url = new URL(req.url, "http://x");
    const p = await body(req);
    if (req.method === "GET" && url.pathname.endsWith("/models")) return json(res, 200, { object: "list", data: [{ id: "scripted", object: "model" }] });
    if (!url.pathname.endsWith("/chat/completions")) return json(res, 404, { error: { message: "nope" } });
    const messages = p.messages ?? [];
    const out = plan(messages, (p.tools ?? []).map((t) => t.function?.name));
    log("model.jsonl", {
      user: lastUserText(messages).slice(-600), roles: messages.map((m) => m.role).join(","), last: messages.slice(-1).map((m) => ({ role: m.role, content: typeof m.content === "string" ? m.content.slice(-1500) : m.content })),
      system: messages.filter((m) => m.role === "system").map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content)).slice(0, 4000)).join("\n").match(/The user is [^\n]*/)?.[0],
      tools: (p.tools ?? []).map((t) => t.function?.name),
      out,
    });
    // DUMP=1 keeps the last request and the tool list, to see exactly what the gateway sent the model.
    if (process.env.DUMP) {
      writeFileSync(`${logDir}/lastreq.json`, JSON.stringify(messages, null, 1));
      writeFileSync(`${logDir}/tools.json`, JSON.stringify(p.tools, null, 1));
    }
    // A worker "works" between steps: hold the answer so the card is seen running and its heartbeat ages.
    if (out.work) {
      await new Promise((r) => setTimeout(r, Number(process.env.WORKER_STEP_MS ?? 20000)));
    }
    const id = `chatcmpl-${Date.now()}`;
    const created = Math.floor(Date.now() / 1000);
    const delta = out.tool
      ? { role: "assistant", tool_calls: [{ index: 0, id: out.tool.id, type: "function", function: { name: out.tool.name, arguments: out.tool.arguments } }] }
      : { role: "assistant", content: out.text };
    const finish = out.tool ? "tool_calls" : "stop";
    const usage = { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 };
    if (p.stream) {
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
      res.write(`data: ${JSON.stringify({ id, object: "chat.completion.chunk", created, model: "scripted", choices: [{ index: 0, delta, finish_reason: null }] })}\n\n`);
      res.write(`data: ${JSON.stringify({ id, object: "chat.completion.chunk", created, model: "scripted", choices: [{ index: 0, delta: {}, finish_reason: finish }], usage })}\n\n`);
      res.end("data: [DONE]\n\n");
    } else {
      const message = out.tool ? { role: "assistant", content: null, tool_calls: delta.tool_calls } : { role: "assistant", content: out.text };
      json(res, 200, { id, object: "chat.completion", created, model: "scripted", choices: [{ index: 0, message, finish_reason: finish }], usage });
    }
  })
  .listen(Number(llmPort), "127.0.0.1", () => console.log(`scripted model on ${llmPort}`));
