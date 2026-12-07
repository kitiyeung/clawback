#!/usr/bin/env node
// A stand-in for the plugin's listener (docs/contract.md), to try the Bar app against live HTTP without OpenClaw.
// No dependencies. Usage: node tools/mock-listener.mjs [--port 18790] [--token dev-token]
// Then set the app's address to http://<this machine's address>:<port> and its token. In the emulator on the same
// computer, run `busy-emulator allow-local <port>` first.
import { createServer } from "node:http";

const arg = (name, fallback) => {
  const i = process.argv.indexOf(name);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
};
const port = Number(arg("--port", "18790"));
const token = arg("--token", "dev-token");
const now = () => Math.round(Date.now() / 1000);

let seq = 0;
const items = [
  { id: "a1", kind: "ask", agent: "main", text: "Merge PR #31 now?", choices: ["Merge", "Wait"] },
  { id: "h1", kind: "held", agent: "main", channel: "telegram", text: "Live from the mock listener", at: now() - 120 },
];
let next = { id: "n1", title: "Mock block", minutes: 25, agent: "main" };

function send(res, status, body) {
  const text = JSON.stringify(body);
  res.writeHead(status, { "content-type": "application/json", "content-length": Buffer.byteLength(text), connection: "close" });
  res.end(text);
}

createServer((req, res) => {
  const path = (req.url ?? "/").split("?")[0];
  console.log(`${new Date().toISOString()} ${req.method} ${path}`);
  if (path === "/busybar/v1/health") return send(res, 200, { ok: true, v: 1 });
  if (req.headers.authorization !== `Bearer ${token}`) return send(res, 401, { error: "unauthorized" });
  if (req.method === "GET" && path === "/busybar/v1/debrief") {
    return send(res, 200, {
      v: 1,
      state: "free",
      block: { title: "Mock focus", minutes: 25, held: 1, asks: 1, ended_at: now() - 60 },
      ledger: { blocks: 2, held: 9, focus_min: 50 },
      items,
      next,
      poll_s: 15,
    });
  }
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    let parsed = {};
    try {
      parsed = JSON.parse(body || "{}");
    } catch {
      return send(res, 400, { error: "bad_request" });
    }
    console.log("  body", parsed);
    const drop = (id) => {
      const at = items.findIndex((i) => i.id === id);
      if (at >= 0) items.splice(at, 1);
      if (next && next.id === id) next = null;
      return at >= 0 || id === "n1";
    };
    if (path === "/busybar/v1/answer" || path === "/busybar/v1/dismiss" || path === "/busybar/v1/next") {
      const ok = drop(parsed.id);
      if (ok) items.push({ id: `h${(seq += 1) + 1}`, kind: "held", agent: "mock", channel: "debrief", text: `Got ${path.split("/").pop()} for ${parsed.id}`, at: now() });
      return ok ? send(res, 200, { ok: true }) : send(res, 404, { error: "not_found" });
    }
    send(res, 404, { error: "not_found" });
  });
}).listen(port, "0.0.0.0", () => console.log(`mock listener on 0.0.0.0:${port}, token ${token}`));
