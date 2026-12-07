#!/bin/bash
# One BUSY block and one CUSTOM block, end to end, against a running gateway (see docs/real-gateway-run.md).
# Needs: the headless emulator on $EMU_PORT, fakes.mjs, and `openclaw gateway run` logging to $GW_LOG.
set -u
HERE="$(cd "$(dirname "$0")" && pwd)"
EMU="node $HERE/../emu/emu.mjs --port ${EMU_PORT:-8640}"
GW_LOG=${GW_LOG:?path of the gateway log}
TG_LOG=${TG_LOG:?path of telegram.jsonl written by fakes.mjs}
say(){ "$HERE/say.sh" "$1"; sleep "${2:-15}"; }
bar_is(){ until grep -a "busybar: Bar is" "$GW_LOG" | tail -1 | grep -q "Bar is $1"; do sleep 1; done; echo "== $(date -u +%T) Bar is $1"; }
start(){ $EMU press "$1" >/dev/null; until curl -s "127.0.0.1:${EMU_PORT:-8640}/api/busy/snapshot" | grep -q '"is_paused":false'; do $EMU press start >/dev/null; sleep 2; done; }
proactive(){ openclaw agent --agent main --session-key agent:main:nightly-check --message "notify: $1" >/dev/null 2>&1; echo "== $(date -u +%T) proactive: $1"; }

start busy; bar_is busy
say "notify: Proactive 1: PR 31 is green"
say "notify: Proactive 2: staging deploy finished"
say "ask: Ship v0.2 today?|Yes/Tomorrow/No"
say "post: Refactor done, 3 files changed"
proactive "Nightly check: 2 dependency updates waiting"
say "say: Build is green, 137 tests passed."
$EMU press apps >/dev/null; bar_is free; sleep 15

start custom; bar_is custom
proactive "Nightly check: backup ok"
proactive "URGENT: prod API is down, approval needed"
$EMU press apps >/dev/null; bar_is free; sleep 10
echo "== Telegram, as the user saw it:"
jq -r 'select(.dir=="out") | .t[11:19]+"  "+.text' "$TG_LOG"
