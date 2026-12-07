// Headless BUSY Bar emulator helper (dev tool, not shipped).
// Usage: node emu.mjs [--port N] shot <front|back> <out.png> [scale] | press <up|down|ok|back|start> [hold_ms] | logs [n]
// EMU_SRC: a clone of busy-app/busybar-emulator (default ~/.cache/busybar-emulator).
const SRC = process.env.EMU_SRC ?? `${process.env.HOME}/.cache/busybar-emulator`;
const sys = await import(`${SRC}/packages/server/cli/system.mjs`);
const { encodeScreenPng, encodeScaledScreenPng } = await import(`${SRC}/packages/server/capture/png.mjs`);
import { writeFileSync } from "node:fs";
let a = process.argv.slice(2); let port = 8640;
if (a[0] === "--port") { port = Number(a[1]); a = a.slice(2); }
const [cmd, ...rest] = a;
if (cmd === "shot") {
  const [which, out, scale = "8"] = rest;
  const r = await sys.screen(port, which === "back" ? 1 : 0);
  if (!r.body) { console.error(JSON.stringify(r)); process.exit(1); }
  let body = r.body; try { const j = JSON.parse(body); body = j.data ?? j.frame ?? j.screen ?? body; } catch {}
  const frame = Buffer.from(body, "base64");
  const s = Number(scale);
  writeFileSync(out, s > 1 ? encodeScaledScreenPng(which, frame, s) : encodeScreenPng(which, frame));
  console.log("wrote", out);
} else if (cmd === "press") {
  const [key, hold] = rest;
  const r = await sys.barSend(port, "POST", hold ? `/api/input?key=${key}&action=press` : `/api/input?key=${key}`, "", 5000);
  if (hold) { await new Promise(r => setTimeout(r, Number(hold))); await sys.barSend(port, "POST", `/api/input?key=${key}&action=release`, "", 5000); }
  console.log(JSON.stringify(r));
} else if (cmd === "logs") {
  const n = Number(rest[0] ?? 40);
  const r = await sys.barLog(port, {});
  for (const l of (r.lines ?? []).slice(-n)) console.log(`[${l.kind}] ${l.text}`);
} else { console.error("usage: shot|press|logs"); process.exit(2); }
