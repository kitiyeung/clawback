#!/usr/bin/env node
// The whole loop on the REAL BUSY Bar emulator: the built app runs in the emulator's firmware (WASM), the built plugin
// runs in this process against the emulated Bar's LAN API, and the script presses through BUSY -> held -> block ends
// -> released -> debrief -> answer -> dismiss -> next block, saving screenshots of both displays at every step.
//
// Optional and local: it needs a checkout of https://github.com/busy-app/busybar-emulator (prebuilt WASM firmware in
// the repo, no install step) and built packages (see docs/e2e.md).
//
//   node tools/emu-e2e.mjs --emulator <busybar-emulator checkout> [--port 8642] [--data <dir>] [--out <dir>]
//                          [--firmware 1.3.1|1.4.1|1.5.1] [--attach] [--screens back_private|both_public]
//
// --attach uses an emulator already running on --port with --data (its management key is read from the data folder).
// Exit code 0 when every step passed, 1 otherwise; the steps and their results are printed and written to <out>/run.txt.
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir, networkInterfaces } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createServer } from "node:net";
import { REPO, unpackApp, defaultSettings } from "./headless-bar.mjs";
import { loadPlugin } from "./plugin-harness.mjs";

const arg = (name, fallback) => {
  const i = process.argv.indexOf(name);
  return i > 0 && process.argv[i + 1] && !process.argv[i + 1].startsWith("--") ? process.argv[i + 1] : fallback;
};
const flag = (name) => process.argv.includes(name);

const EMU = resolve(arg("--emulator", process.env.BUSY_EMULATOR_DIR ?? ""));
if (!arg("--emulator", process.env.BUSY_EMULATOR_DIR)) {
  console.error("usage: node tools/emu-e2e.mjs --emulator <busybar-emulator checkout> [--port 8642] [--data <dir>] [--out <dir>]");
  process.exit(2);
}
const PORT = Number(arg("--port", "8642"));
const DATA = resolve(arg("--data", mkdtempSync(join(tmpdir(), "emu-e2e-"))));
const OUT = resolve(arg("--out", join(REPO, "docs", "e2e-emulator")));
const FIRMWARE = arg("--firmware", "");
const SCREENS = arg("--screens", "back_private");
const BAR = `http://127.0.0.1:${PORT}`;
const APP = unpackApp();
const APP_ID = APP.manifest.id;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const system = await import(pathToFileURL(join(EMU, "packages/server/cli/system.mjs")).href);
const { encodeScaledScreenPng } = await import(pathToFileURL(join(EMU, "packages/server/capture/png.mjs")).href);

const report = [];
let failed = 0;
function note(line) {
  console.log(line);
  report.push(line);
}
async function step(name, fn) {
  const started = Date.now();
  try {
    const detail = await fn();
    note(`PASS ${name}${detail ? `: ${detail}` : ""} (${Date.now() - started} ms)`);
  } catch (err) {
    failed++;
    note(`FAIL ${name}: ${err?.message ?? err}`);
  }
}
async function until(check, timeoutMs, what) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const v = await check();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(100);
  }
}

async function bar(method, path, body) {
  const res = await fetch(`${BAR}${path}`, { method, headers: body ? { "content-type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${path}: HTTP ${res.status} ${text.slice(0, 120)}`);
  return text ? JSON.parse(text) : null;
}
const input = (key) => bar("POST", `/api/input?key=${key}`);

let shot = 0;
async function screenshot(name) {
  mkdirSync(OUT, { recursive: true });
  for (const [display, index] of [["front", 0], ["back", 1]]) {
    const r = await system.screen(PORT, index);
    if (r.status !== 200) throw new Error(`screen ${display}: ${JSON.stringify(r).slice(0, 120)}`);
    const frame = Buffer.from(r.body, "base64");
    writeFileSync(join(OUT, `${String(++shot).padStart(2, "0")}-${name}-${display}.png`), encodeScaledScreenPng(display, frame, 8));
  }
}

function lanAddress() {
  for (const list of Object.values(networkInterfaces()))
    for (const a of list ?? []) if (a.family === "IPv4" && !a.internal) return a.address;
  return "127.0.0.1";
}
async function freePort() {
  const s = createServer();
  await new Promise((r) => s.listen(0, "0.0.0.0", r));
  const port = s.address().port;
  await new Promise((r) => s.close(r));
  return port;
}

// ---- the emulator ----
const listenPort = await freePort();
let emulator = null;
if (!flag("--attach")) {
  const args = [join(EMU, "packages/server/index.mjs"), "--port", String(PORT), "--data", DATA, "--fast", "--allow-local", String(listenPort)];
  if (FIRMWARE) args.push("--firmware", FIRMWARE);
  emulator = spawn(process.execPath, args, { env: { ...process.env, BUSY_EMULATOR_DATA: DATA }, stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  emulator.stdout.on("data", (d) => (out += d));
  emulator.stderr.on("data", (d) => (out += d));
  await until(() => /BUSY Bar emulator: http/.test(out) || emulator.exitCode !== null, 60_000, "the emulator to start");
  if (emulator.exitCode !== null) {
    console.error(out);
    process.exit(1);
  }
  note(out.split("\n")[0]);
} else {
  const control = system.readControl(DATA);
  if (!control.port) throw new Error(`can't attach: ${JSON.stringify(control)}`);
  const allowed = await system.localPorts(control.port, control.key, "POST", listenPort);
  note(`attached to ${BAR}; allow-local ${listenPort}: HTTP ${allowed.status}`);
}

const plugin = await loadPlugin({
  bar: { address: BAR, pollSeconds: 1 },
  listen: { host: "0.0.0.0", port: listenPort, token: "emu-e2e-listener-token-0123" },
});
const appAddress = `http://${lanAddress()}:${listenPort}`;
const BUSY_ID = (await bar("GET", "/api/busy/profiles/busy")).id;

try {
  await step("reset the Bar (no block)", async () => {
    await bar("PUT", "/api/busy/snapshot", { snapshot: { type: "NOT_STARTED" }, snapshot_timestamp_ms: Date.now() - 50 });
    await bar("POST", "/api/apps/quit").catch(() => null);
  });

  await step("install the built app", async () => {
    const cli = join(REPO, "bar-app", "node_modules", "@busy-app", "cli", "dist", "index.js");
    const child = spawn(process.execPath, [cli, "app", "install", "--addr", `127.0.0.1:${PORT}`], { cwd: join(REPO, "bar-app"), stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    const code = await new Promise((r) => child.on("exit", r));
    if (code !== 0) throw new Error(out.trim().split("\n").slice(-3).join(" "));
    return out.trim().split("\n").pop();
  });

  await step("app settings: listener address and token", async () => {
    await bar("PUT", `/api/apps/settings?app_id=${APP_ID}`, { version: APP.settings.version, values: { ...defaultSettings(APP.settings), address: appAddress, token: plugin.token, screens: SCREENS, demo: false } });
    return `${appAddress} (${SCREENS})`;
  });

  await step("plugin starts and reads the emulated Bar", async () => {
    await plugin.start();
    await until(async () => (await plugin.debrief()).state === "free", 10_000, "state free");
    return plugin.listenerUrl;
  });

  await step("a short BUSY block starts (PUT snapshot, as the Bar's own button would)", async () => {
    const ts = Date.now() - 100;
    await bar("PUT", "/api/busy/snapshot", {
      snapshot: { type: "SIMPLE", card_id: BUSY_ID, time_left_ms: 12_000, is_paused: false, busy_bar_settings: { theme: "busy", show_work_phase_only: false, trigger_smart_home: false } },
      snapshot_timestamp_ms: ts,
    });
    await until(async () => (await plugin.debrief()).state === "busy", 10_000, "plugin sees busy");
    await screenshot("focus");
  });

  await step("agents talk during focus: held, asked, noted, suggested", async () => {
    const held = plugin.sending({ to: "telegram:42", content: "PR #31 is green" });
    if (!held?.cancel) throw new Error("message was not held");
    await plugin.tool("busybar_ask", { question: "Merge PR #31 now?", choices: ["Merge", "Wait"] });
    await plugin.tool("busybar_post", { text: "Three papers on focus" });
    await plugin.tool("busybar_suggest_block", { title: "Review PR #31", minutes: 25 });
  });

  await step("the block ends and the held message goes out", async () => {
    await until(() => plugin.sent.length === 1, 30_000, "release");
    await screenshot("well-done");
    return plugin.sent[0].text;
  });

  await step("the user opens the app: debrief", async () => {
    // The plugin may see the block end a moment before the emulated firmware does (a slow CI machine runs the WASM
    // clock behind), and the firmware refuses a launch with 409 while the BUSY program still runs: retry briefly.
    await until(
      () => bar("POST", `/api/apps/launch?app_id=${APP_ID}`).then(() => true, (err) => (/HTTP 409/.test(String(err)) ? false : Promise.reject(err))),
      15_000,
      "the Bar to accept the app launch",
    );
    await until(() => plugin.debrief().then(() => true), 5000, "listener");
    await sleep(4000);
    await screenshot("debrief");
  });

  await step("answer the ask: down, OK (second choice), Start", async () => {
    await input("down");
    await sleep(800);
    await input("ok");
    await sleep(800);
    await screenshot("ask-selected");
    await input("start");
    await until(() => plugin.events.length === 1, 10_000, "answer reaches the agent");
    await sleep(800);
    await screenshot("ask-sent");
    return plugin.events[0].text;
  });

  await step("dismiss the item under the cursor: Back; a new question arrives meanwhile and sounds once", async () => {
    const before = (await plugin.debrief()).items.length;
    // The app asks again 2 s after an action, so a question asked now shows up then, with one sound.
    await plugin.tool("busybar_ask", { question: "Lunch at 1?", choices: ["Yes", "No"] });
    await input("back");
    await until(async () => (await plugin.debrief()).items.length === before, 10_000, "dismiss on the plugin");
    await until(async () => ((await system.barLog(PORT, {})).lines ?? []).some((l) => /sounds\/ask\.snd/.test(l.text)), 10_000, "the ask sound in the Bar log");
    await sleep(800);
    await screenshot("dismissed-new-ask");
    return "ask sound played";
  });

  await step("start the suggested block: up to the top, Start", async () => {
    for (let i = 0; i < 4; i++) await input("up");
    await sleep(800);
    await screenshot("next-selected");
    await input("start");
    await until(async () => (await plugin.debrief()).state === "busy", 15_000, "the new block");
    const snap = await bar("GET", "/api/busy/snapshot");
    if (snap.snapshot.type !== "SIMPLE" || snap.snapshot.card_id !== BUSY_ID || snap.snapshot.time_left_ms !== 25 * 60_000) throw new Error(JSON.stringify(snap));
    const doc = await plugin.debrief();
    if (doc.block.title !== "Review PR #31") throw new Error(`block title ${doc.block.title}`);
    await sleep(1500);
    await screenshot("next-block-started");
    return `SIMPLE ${snap.snapshot.time_left_ms / 60000} min on the BUSY card, plugin block "${doc.block.title}"`;
  });

  await step("the app logged no error", async () => {
    const log = await system.barLog(PORT, {});
    const lines = (log.lines ?? []).map((l) => `${l.kind}: ${l.text}`);
    mkdirSync(OUT, { recursive: true });
    writeFileSync(join(OUT, "bar-log.txt"), `${lines.join("\n")}\n`);
    // console.error lines of the app, and the firmware's own reports about it.
    const errors = lines.filter((l) => /error|exception|failed/i.test(l) && !/^system: Audio|^info: /.test(l));
    if (errors.length) throw new Error(errors.slice(0, 3).join(" | "));
    return `${lines.length} log lines`;
  });
} finally {
  await bar("PUT", "/api/busy/snapshot", { snapshot: { type: "NOT_STARTED" }, snapshot_timestamp_ms: Date.now() }).catch(() => null);
  await plugin.stop().catch(() => null);
  if (emulator) {
    emulator.kill("SIGTERM");
    await new Promise((r) => (emulator.exitCode !== null ? r() : emulator.on("exit", r)));
  }
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, "run.txt"), `${report.join("\n")}\n`);
  note(`${failed ? "FAILED" : "OK"}: screenshots and log in ${OUT}`);
}
process.exit(failed ? 1 : 0);
