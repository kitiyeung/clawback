# Clawback on a real OpenClaw gateway

The other end-to-end tests ([e2e.md](e2e.md)) drive the plugin through a fake OpenClaw `api`. This run uses a real
gateway: OpenClaw 2026.11.4 from npm, its own Telegram channel plugin, the busybar plugin installed by the main
agent, and the Bar app running in the BUSY Bar emulator. It closes #15
and shows the evidence for #63: held messages really
arrive on a real channel when the focus block ends.

Run on 2026-11-30 in a Linux container. Times below are UTC.

## Result

Every flow works on the real gateway once three bugs found by this run were fixed (#65, #66, #67, fixed in the
same pull request as this page):

| Flow | Result |
|---|---|
| Setup: the main agent installs and configures the plugin from a chat | Works. A local install needs `--force`, and the token is shown only in an owner chat (see [Setup notes](#setup-notes)) |
| Free time: agent messages go straight out | Works |
| BUSY (Deep work): agent messages are held | Works: 3 of 3 held, including one from another session |
| Your own question during focus gets its answer | Works after #65 |
| CUSTOM (Urgent only): an urgent message breaks through, a routine one is held | Works |
| Block ends: held messages go out on the real channel, oldest first | Works after #66 |
| Debrief on the Bar: counts on the front, asks and held messages on the back | Works |
| Answer on the Bar: the agent acts on it right away | Works after #67 (about 3 s from the button to the agent's Telegram reply) |

## What was real and what was faked

| Part | In this run |
|---|---|
| OpenClaw gateway | Real: `openclaw@2026.11.4` from npm, `openclaw gateway run` |
| Plugin loading, hooks, tool search, channel outbound, heartbeats, system events | Real |
| Telegram channel | Real channel plugin (grammY, long polling), pointed at a fake Bot API with `channels.telegram.apiRoot` |
| Model | A scripted OpenAI-compatible server, so the run repeats exactly. It picks a tool from the user's message (`notify:`, `ask:`, `post:`, `say:`, `run:`) and calls it the way a model does: plugin tools through `tool_search` and `dispatch_action` |
| BUSY Bar | The emulator, headless, firmware 1.5.1 (`tools/emu/emu-up.sh`) |
| Bar app | The built `bar-app/` (v0.2.0), installed and run in the emulator, talking to the plugin's listener |

The fake Bot API and the scripted model are in [`tools/real-gateway/`](../tools/real-gateway). No real Telegram
account or model key is needed.

## The run, as the user saw it in Telegram

One BUSY block from 21:00:17 to 21:01:37, then a CUSTOM block from 21:02:29 to 21:02:39. "user" is the test user
writing to the bot; every other line is what reached the user's chat. The `Done. {...}` lines are the scripted
model echoing its tool result, which a real model would phrase better.

| Time | Who | Message |
|---|---|---|
| 21:00:17 | | **BUSY starts** |
| 21:00:17 | user | `notify: Proactive 1: PR 31 is green` (the agent sends a message with the message tool) |
| 21:00:22 | agent | Done. `{"status": "suppressed", "reason": "cancelled_by_message_sending_hook"}`, the message is held |
| 21:00:32 | user | `notify: Proactive 2: staging deploy finished` |
| 21:00:34 | agent | Done. `{"status": "suppressed", ...}`, held |
| 21:00:47 | user | `ask: Ship v0.2 today?` with Yes, Tomorrow, No (the agent calls `busybar_ask`) |
| 21:01:02 | user | `post: Refactor done, 3 files changed` (the agent calls `busybar_post`) |
| about 21:01:05 | | A nightly check in another session sends "Nightly check: 2 dependency updates waiting": held |
| 21:01:20 | user | `say: Build is green, 137 tests passed.` |
| 21:01:21 | agent | **Build is green, 137 tests passed.** Your own question gets its answer during focus (#65) |
| 21:01:37 | | **BUSY ends.** The held messages go out, oldest first (#66): |
| 21:01:37 | agent | Proactive 1: PR 31 is green |
| 21:01:38 | agent | Proactive 2: staging deploy finished |
| 21:01:39 | agent | Nightly check: 2 dependency updates waiting |
| 21:02:06 | | On the Bar: the ask, Tomorrow, Start (screenshots below) |
| 21:02:09 | agent | Thanks, going with "Tomorrow" on "Ship v0.2 today?". The agent ran right away (#67) |
| 21:02:29 | | **CUSTOM starts** (Urgent only) |
| | | The nightly check sends "Nightly check: backup ok": held |
| 21:02:33 | agent | **URGENT: prod API is down, approval needed**: breaks through ("urgent", "approval needed") |
| 21:02:39 | | **CUSTOM ends** |
| 21:02:39 | agent | Nightly check: backup ok |

The gateway's own log for the same run:

```text
21:00:17.260 [plugins] busybar: Bar is busy
21:01:37.297 [plugins] busybar: Bar is free
21:02:29.347 [plugins] busybar: Bar is custom
21:02:39.352 [plugins] busybar: Bar is free
```

and the fake Bot API's record of what the gateway's Telegram channel sent after the BUSY block:

```text
21:01:37 sendMessage chat_id=4242 "Proactive 1: PR 31 is green"
21:01:38 sendMessage chat_id=4242 "Proactive 2: staging deploy finished"
21:01:39 sendMessage chat_id=4242 "Nightly check: 2 dependency updates waiting"
```

## On the Bar

| | |
|---|---|
| ![During BUSY the Bar is the BUSY sign; the app doesn't run](real-gateway/0-front-during-busy.png) | During BUSY the Bar shows the firmware's own BUSY sign. The app is stopped and draws nothing. |
| ![Front after the block: 1 ask, 4 held, 1 block](real-gateway/1-front-after-block.png) | After the block, the public front: counts only. 4 held = the 3 messages plus the note. |
| ![Back: the ask from main, Yes Tomorrow No](real-gateway/2-back-ask.png) | The private back starts with the ask. OK changes the choice, Start sends it. |
| ![Back: a held message that went to Telegram](real-gateway/3-back-held-message.png) | After the answer, the held messages, each saying where it went. |
| ![During CUSTOM the Bar shows its CUSTOM sign](real-gateway/4-front-during-custom.png) | During CUSTOM (Urgent only) the Bar shows the firmware's CUSTOM sign; the urgent message reached Telegram meanwhile. |

Before the fixes, the same debrief was full of OpenClaw's "couldn't deliver a reply" notices (#65), and each of
them was sent to the user after the block:

![Debrief before the fix, with "OpenClaw couldn't produce" items](real-gateway/before-fix-debrief.png)

## Bugs found and fixed

All three are in `openclaw-plugin/src`, with tests in `openclaw-plugin/test/realgw.test.ts`.

**#65: a held reply made OpenClaw send "couldn't deliver a reply", which was held too and released later.**
When `message_sending` cancels the reply to a user's message, OpenClaw counts the turn as having no visible reply and
sends its fallback notice (`dispatch-from-config`), which goes through `message_sending` as well. In the first run, 5
of 16 held items were that notice, and the user got all 5 after the block. Fix: when the user (an owner in
`commands.ownerAllowFrom`) writes to an agent, that turn's reply comes through, even during focus: holding an answer
to your own question helps nobody, and the fallback is never triggered. The plugin sees the reply in
`reply_payload_sending` and lets that conversation's messages through for 30 seconds. Messages from other sessions,
cron jobs and later turns are still held, and so is a reply to anyone else who writes in (auto-reply answers them).
The fallback text itself is never kept or sent later. New setting `engagedMinutes` (default 10, 0 turns this off).

**#66: held messages were released newest first.** The store keeps them newest first for the debrief; release now
sends them oldest first, and so do retries.

**#67: an answer on the Bar didn't wake the agent.** `requestHeartbeat({intent: "event"})` ran once, as a generic
heartbeat, and then was coalesced away: the next two answers waited until the user's next message. The plugin now
calls `runHeartbeatOnce` for the asking session (target `last`), which ran every time, about 1 s, including two
answers 10 s apart. If the host skips it or lacks it, the plugin falls back to the event wake, and the answer still
waits for the agent's next turn as a system event.

## Setup notes

Found while the main agent set the plugin up. The plugin README now covers both.

- **Local install needs `--force` when an agent runs it.** `openclaw plugins install --link <path> --accept-capabilities`
  stops with "This source is outside ClawHub review ... rerun with --force", because nobody is there to confirm.
  With `--force` it installs and the gateway hot-loads it (no restart). The agent's own reply in that turn was lost
  ("The reply channel changed"), since installing reloads the channels; the next message works.
- **The listener token shows only in an owner chat.** On a default install the Telegram user in `allowFrom` is not an
  owner (`senderIsOwner` is false) until `commands.ownerAllowFrom` lists them, so `busybar_status` left out the token.
  The #65 fix uses the same list to recognise the user's own messages.
- Plugin tools reach the model through `tool_search` and `dispatch_action`, not the direct tool list. This needs
  nothing from the plugin; a capable model finds them by name.
- A cancelled message shows the agent `{"status": "suppressed", "reason": "cancelled_by_message_sending_hook"}`, not
  the plugin's `cancelReason`. The focus context in the prompt tells agents why their messages are held.

## Run it yourself

Needs Node 24, `jq`, a checkout of this repository, and network access to npm and GitHub.

```sh
# 1. The gateway, from npm, in its own folder and state directory.
mkdir -p ~/rg/gw && cd ~/rg/gw && npm init -y >/dev/null && npm i --ignore-scripts openclaw@2026.11.4
export PATH=$PWD/node_modules/.bin:$PATH
export OPENCLAW_STATE_DIR=~/rg/state OPENCLAW_CONFIG_PATH=~/rg/openclaw.json
cp <repo>/tools/real-gateway/openclaw.example.json ~/rg/openclaw.json   # then set your own gateway token

# 2. The emulator (allow the app to reach the plugin's listener port), the fakes, the builds.
<repo>/tools/emu/emu-up.sh 8640 18790
node <repo>/tools/real-gateway/fakes.mjs 8081 8082 ~/rg &          # Telegram on 8081, model on 8082
(cd <repo>/openclaw-plugin && npm ci --ignore-scripts && npm run build)
(cd <repo>/bar-app && npm ci --ignore-scripts && npx busy-cli build && npx busy-cli app install --addr 127.0.0.1:8640)

# 3. Start the gateway, then let the main agent install the plugin from a chat, as a user would.
openclaw gateway run > ~/rg/gateway.log 2>&1 &
S=<repo>/tools/real-gateway/say.sh
$S "run: openclaw plugins install --link <repo>/openclaw-plugin --accept-capabilities --force"
$S "run: openclaw config set plugins.entries.busybar.config.bar.address http://127.0.0.1:8640"
$S "run: openclaw config set plugins.entries.busybar.hooks.allowConversationAccess true"
$S "bar status"     # the reply in ~/rg/telegram.jsonl has the listener address and token

# 4. Put them in the app's settings (the Bar's web page, Apps, Clawback; here through the emulator's API).
curl -X PUT "127.0.0.1:8640/api/apps/settings?app_id=io.github.kitiyeung.clawback" -H 'content-type: application/json' \
  -d '{"version":1,"values":{"address":"http://127.0.0.1:18790","token":"<token>","screens":"back_private","demo":false}}'

# 5. The scenario above: a BUSY block and a CUSTOM block.
GW_LOG=~/rg/gateway.log TG_LOG=~/rg/telegram.jsonl <repo>/tools/real-gateway/scenario.sh
```

Then open the app (`npx busy-cli app run io.github.kitiyeung.clawback --addr 127.0.0.1:8640` in `bar-app/`) and take
screenshots with `node tools/emu/emu.mjs shot back out.png`. The fakes log everything to `telegram.jsonl`,
`telegram-api.jsonl` and `model.jsonl`; `DUMP=1` also keeps the last request the gateway sent to the model.

The same setup works with a real Telegram bot and a real model: leave out `apiRoot` and the `scripted` provider, and
write to the bot from your phone. Nothing in the plugin or the app knows the difference.
