#!/usr/bin/env bash
# Start a headless BUSY Bar emulator (dev tool, not shipped).
# Usage: tools/emu/emu-up.sh <port> [allow-local-port] [firmware]
# Clones busy-app/busybar-emulator into $EMU_SRC on first use. Data folder: /tmp/emu-<port>. Log: /tmp/emu-<port>.log
set -euo pipefail
PORT="${1:?port}"; ALLOW="${2:-}"; FW="${3:-}"
SRC="${EMU_SRC:-$HOME/.cache/busybar-emulator}"
if [ ! -f "$SRC/packages/server/index.mjs" ]; then
  mkdir -p "$(dirname "$SRC")"
  GIT_LFS_SKIP_SMUDGE=1 git clone --depth 1 https://github.com/busy-app/busybar-emulator "$SRC"
fi
ARGS=(--port "$PORT")
[ -n "$ALLOW" ] && ARGS+=(--allow-local "$ALLOW")
[ -n "$FW" ] && ARGS+=(--firmware "$FW")
cd "$SRC"
BUSY_EMULATOR_DATA="/tmp/emu-$PORT" nohup node packages/server/index.mjs "${ARGS[@]}" > "/tmp/emu-$PORT.log" 2>&1 &
for i in $(seq 1 30); do
  if curl -s -m 1 "127.0.0.1:$PORT/api/version" >/dev/null; then head -2 "/tmp/emu-$PORT.log"; exit 0; fi
  sleep 1
done
echo "emulator did not answer on $PORT; see /tmp/emu-$PORT.log" >&2; exit 1
