#!/bin/bash
# Reef against a real gateway: Run now and dispatch from the Reef listener, with workers played by the scripted
# model in fakes.mjs. See docs/real-gateway/reef-worker-run.md.
# Needs: `openclaw gateway run` with Workboard and the Reef plugin, logging to $GW_LOG; fakes.mjs on the model port;
# `openclaw` on PATH with the same OPENCLAW_STATE_DIR / OPENCLAW_CONFIG_PATH as the gateway.
set -u
OC=${OC:-openclaw}
GW_LOG=${GW_LOG:?path of the gateway log}
TOKEN=$(cat "${TOKEN_FILE:-$OPENCLAW_STATE_DIR/clawboard/listener-token}")
L=${LISTENER:-127.0.0.1:18791}/clawboard/v1
auth=(-H "Authorization: Bearer $TOKEN" -H 'content-type: application/json')

say(){ echo "== $(date -u +%T) $*"; }
board(){ curl -s "${auth[@]}" "$L/board"; }
card_line(){ board | jq -c --arg id "$1" '(.cards[]|select(.id==$id)|{c,age,hb,u,n})'; }
create(){ $OC workboard create --json --agent main --status ready --notes "$2" "$1" 2>/dev/null | jq -r .card.id; }
act(){ # act <id> <action>: sends the card version the board shows, like the Bar
  local u; u=$(board | jq -r --arg id "$1" '.cards[]|select(.id==$id)|.u')
  say "$2 ${1:0:8}"; curl -s -w ' HTTP %{http_code}\n' -X POST "${auth[@]}" -d "{\"id\":\"$1\",\"action\":\"$2\",\"u\":$u}" "$L/act"
}
dispatch(){ say "dispatch"; curl -s -w ' HTTP %{http_code}\n' -X POST "${auth[@]}" -d '{}' "$L/dispatch"; }
watch_until(){ # watch_until <id> <column> [seconds]: the card as the Bar reads it, every 5 s
  local end=$((SECONDS + ${3:-150})) line
  while [ $SECONDS -lt $end ]; do
    line=$(card_line "$1"); echo "   $(date -u +%T) $line"
    echo "$line" | grep -q "\"c\":\"$2\"" && return 0
    sleep 5
  done
  echo "   timed out waiting for $2"; return 1
}
full_host(){ # full_host true|false: set fullHostWorkers and wait for the plugin to reload
  local before; before=$(grep -ac "Plugin replacement applied: clawboard" "$GW_LOG")
  $OC config set plugins.entries.clawboard.config.fullHostWorkers "$1" >/dev/null 2>&1
  until [ "$(grep -ac "Plugin replacement applied: clawboard" "$GW_LOG")" -gt "$before" ]; do sleep 1; done
  until curl -s "$L/health" | grep -q ok; do sleep 1; done
  say "fullHostWorkers=$1"
}

A=$(create "Check the nightly build" "Run now from the Bar")
B=$(create "Summarise open PRs" "Dispatch from the Bar")

say "1. Default gateway (agents not sandboxed), fullHostWorkers off"
full_host false
act "$A" run
dispatch
card_line "$A"; card_line "$B"

say "2. fullHostWorkers on: Run now, the worker heartbeats and completes"
full_host true
act "$A" run
watch_until "$A" done

say "3. Dispatch starts the other ready card"
dispatch
watch_until "$B" done

say "4. A worker that ends without workboard_complete goes to review; approve it"
C=$(create "Tidy the changelog" "finish: reply")
act "$C" run
watch_until "$C" review 180
act "$C" approve
card_line "$C"

say "5. What workboard.cards.list itself returns for these cards (status transitions in events)"
$OC gateway call workboard.cards.list --json --params '{"boardId":"default"}' 2>/dev/null |
  jq -c --arg a "$A" --arg b "$B" --arg c "$C" '.cards[] | select(.id==$a or .id==$b or .id==$c) |
    {id: .id[0:8], status, startedAt, completedAt, updatedAt, claim: .metadata.claim,
     events: [.events[]? | .kind + (if .toStatus then ":" + .toStatus else "" end)]}'

say "Reef log"
grep -a "clawboard:" "$GW_LOG" | sed 's/\x1b\[[0-9;]*m//g' | tail -12
