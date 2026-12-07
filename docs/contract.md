# Bar app <-> plugin contract

Version 1. A small, open HTTP format between the BUSY Bar app and whatever serves
the debrief. The OpenClaw plugin in `openclaw-plugin/` is the reference server;
any agent framework can serve the same endpoints.

Host-neutral by design: nothing assumes where the server, the Bar or the emulator
runs. The Bar app is configured with a **listener address** (base URL) and a
**token**; the plugin works the same on any OS the OpenClaw gateway runs on.

## What the firmware allows (checked in firmware source, 1.3.1 and main)

These facts shape the design. Source paths are in `busy-app/busybar-firmware`.

- **The app is not running during focus.** Starting the BUSY timer (switch, button,
  API, desktop app) replaces the running app with the BUSY program
  (`busy_timer_util.c`: `desktop_replace_current_app`). While the timer is not idle,
  every draw is rejected. So the app never draws during focus, and the server, not
  the app, watches the Bar.
- **Telling BUSY, CUSTOM and ON CALL apart.** `GET /api/busy/snapshot` returns
  `snapshot.type` (`NOT_STARTED`, `INFINITE`, `SIMPLE`, `INTERVAL`), `is_paused`,
  time left, `card_id` and `busy_bar_settings.theme`. `card_id` is the `id` of the
  profile the block was started from (`busy_timer.c`, set from
  `profile->metadata.card_id`), so the server compares it with
  `GET /api/busy/profiles/busy` and `/custom` to know the slot. ON CALL is the
  theme `on_call` (a theme folder of the BUSY program, set by the desktop app).
  Other themes include `busy`, `keep_out` (CUSTOM default), `on_air`, `meeting`,
  `dnd`, `flow`, `coding`.
- **Starting the next block from the app.** JS apps may call `GET`/`PUT` on any
  path under `/api/busy` (prefix match in `api_root.c`). `PUT /api/busy/snapshot`
  with a `SIMPLE` snapshot starts the timer and launches the BUSY program, which
  stops the app: the handoff we want. It does **not** write either profile, so the
  user's own BUSY profile stays as it is. The app reuses the BUSY profile's `id` and
  `busy_bar_settings`, so the block counts as BUSY (Deep work) and looks like the
  user's own BUSY sign. `snapshot_timestamp_ms` must not be in the future, so the
  app takes it from the Bar's clock.
- **A snapshot doesn't tick.** Its times are as of `snapshot_timestamp_ms`, and after
  a SIMPLE block ends its type stays `SIMPLE`, so the server counts the time left
  from the timestamp on the Bar's clock (`GET /api/time`). A `PUT` older than the
  current snapshot is ignored with 200, so the app stamps it after the current one.
- **After a block**, the Bar shows "Well done!" and stays there; it doesn't return to
  APPS by itself, so the debrief waits until the user turns the switch to APPS.
- **CUSTOM locks like BUSY**: the app is stopped and draws are refused (409).
  Results of every check: [emulator-checks.md](emulator-checks.md).
- **The BUSY sign shows no text of ours.** During a block the front shows the
  theme's picture or animation (`BUSY` for the default theme) and the time left;
  the back adds `ACTIVE` and the time left. The profile `title` is stored and
  returned by the API but drawn nowhere by the BUSY program (`applications/main/busy`
  has no reference to it; checked on `main`, Nov 30, 2026, and in the emulator with
  firmware 1.5.1 and a profile titled "WRITING Q4 REPORT"). The theme comes from
  the profile the block was started from (`busy_set_app_config`), not from the
  snapshot's `busy_bar_settings.theme`: a snapshot with another theme still shows
  the profile's. A theme is a folder under `/ext/apps_assets/busy/themes/` named
  by the profile, so the only way to put words on the BUSY sign would be to upload
  a picture as a new theme and rewrite the user's profile to use it: it changes the
  user's profile and the theme picker, and the emulator draws no themes at all, so
  it could not be checked. Clawback does not do it. The public label
  (`label`, below) shows on the app's front between blocks instead.
- **The emulator blocks fetches to the computer it runs on** unless
  `busy-emulator allow-local <port>` is run. A gateway on another machine (LAN, a
  VPN such as Tailscale) is reached directly. A real Bar can't join a VPN, so it
  needs a LAN address or a public HTTPS relay.
- **App runtime:** JerryScript `fetch` only (no WebSocket, no `TextDecoder`, no
  redirects), 96 to 128 KiB heap, bitmap fonts with printable ASCII only. So
  responses are small, bounded and ASCII.

## Transport

- Base URL: the listener address set in the app's settings, for example
  `http://192.168.1.20:18790`. Plain HTTP on a LAN is expected; HTTPS works too.
- The address and token reach the app's settings by pairing with a code ([pairing.md](pairing.md)), or by typing
  them on the Bar's settings page.
- Every request carries `Authorization: Bearer <token>`. The token is the plugin's
  own (not the gateway's), shown by the main agent when it sets the plugin up.
- The plugin has two tokens (both its own, both shown by `busybar_status` to the owner only):
  - the **Bar token** (`listen.token`), for the Bar app: every endpoint below, including reading the whole
    debrief and answering any agent's question;
  - the **post token** (`listen.postToken`), for scripts, CI and agent hooks: only `POST /busybar/v1/post`,
    `POST /busybar/v1/ask` and `GET /busybar/v1/ask?id=` for asks made with the post token. Any other endpoint
    answers it `403 forbidden`; another caller's ask id answers `404`.
- JSON bodies, UTF-8 on the wire, but every string the app may draw is printable
  ASCII (the server drops accents, spells out a few common marks such as curly quotes, and replaces anything else
  with `?`) and cut to the lengths below.
- All paths start with `/busybar/v1/`.

## Endpoints

| Method | Path | Token | Body | Answer |
|---|---|---|---|---|
| GET | `/busybar/v1/health` | none | none | `{"ok":true,"v":1}`. No token needed. |
| GET | `/busybar/v1/debrief` | Bar | none | The debrief document (below). |
| POST | `/busybar/v1/answer` | Bar | `{"id":"a1","choice":0}` | `{"ok":true}`. The answer goes back to the agent that asked. |
| POST | `/busybar/v1/dismiss` | Bar | `{"id":"h3"}` | `{"ok":true}`. Removes a held item or an ask from the debrief. A held message not sent yet only leaves the debrief: it is still sent where it was headed. |
| POST | `/busybar/v1/next` | Bar | `{"id":"n1"}` | `{"ok":true}`. The user accepted the suggestion; the server uses its title for the block that follows. |
| POST | `/busybar/v1/post` | post or Bar | `{"text":"Build failed","from":"ci"}` | `{"ok":true,"id":"h7","state":"busy"}`. A note for the debrief from a script (below). |
| POST | `/busybar/v1/ask` | post or Bar | `{"text":"Deploy?","choices":["Go","Hold"],"from":"ci"}` | `{"ok":true,"id":"a8","state":"free"}`. A question from a script. `429` `{"error":"too_many_asks"}` when 20 asks already wait. |
| GET | `/busybar/v1/ask?id=a8` | post (its own asks) or Bar | none | `{"id":"a8","status":"waiting"}`, then `"answered"` with `choice` (index) and `answer` (its text), or `"dismissed"`; `"expired"` once its outcome is too old to be kept (the last 50 are), 404 for an id that was never an ask. |

The skeleton's `/busybar/health` gateway route stays as a liveness probe for
humans; the app only talks to the plugin's own listener.

### Posting from scripts, CI and agent hooks

The last three endpoints let anything that can send HTTP put something in front of the user at their next break:
a cron job, a CI run, a Claude Code or Codex hook, a home-automation rule. They use the same listener as the Bar
app, so there is one protocol whether the item comes from an OpenClaw agent (`busybar_post`, `busybar_ask`) or
from a script. Scripts should use the **post token**: it can post, ask and read the answers to its own asks,
nothing else. The Bar token still works on these endpoints (older scripts keep working), but it also reads every
held message and answers agents' questions in the user's name, so keep it on the Bar.

- `text`: 1 to 300 characters (the Bar shows the first 120, in printable ASCII). `from`: who it is from, 1 to 16
  characters, `script` when left out. `choices`: 2 to 4 answers of 1 to 16 characters. Choices that would look the
  same on the Bar, or show as only `?`, are refused with `400` and a `message` saying which.
- **Nothing is pushed.** A post or an ask only lands in the debrief. It never interrupts a focus block (the
  firmware wouldn't let it draw anyway), never goes out on a channel, and the server has no way for a script to
  break through. The user sees it when they open Clawback between blocks.
- **`state`** in the answer is what the Bar is doing now (`free`, `busy`, `custom`, `on_call`, `unknown`), so a
  script can also hold its own pings while the user is focused.
- **Answers** are fetched back with `GET /busybar/v1/ask?id=`. The server keeps the last 50 outcomes. An ask
  whose outcome has been forgotten is `404`. With the post token, only asks made with the post token since the
  gateway last started can be read (the last 50); anything else is `404`. The Bar token reads any ask.
- **At most 20 asks wait at once** (scripts and agents together). A new ask past that is refused with `429`
  `{"error":"too_many_asks"}` (the agent tool `busybar_ask` says the same in words); an open ask is never dropped
  to make room. Retry once the user has answered or dismissed some.
- Treat the post token as a secret too (an environment variable or a CI secret, never a committed file): whoever
  has it can fill the debrief and ask questions. It can't read the debrief, answer, dismiss or accept anything.

### The debrief document

```json
{
  "v": 1,
  "state": "free",
  "block": { "title": "Write the README", "minutes": 25, "held": 6, "asks": 2, "ended_at": 1763280000 },
  "ledger": { "blocks": 3, "held": 21, "focus_min": 75, "streak_days": 4, "week_min": 410, "week_blocks": 15 },
  "items": [
    { "id": "a1", "kind": "ask", "agent": "main", "text": "Ship v1 today?", "choices": ["Yes", "Tomorrow", "No"] },
    { "id": "h3", "kind": "held", "agent": "main", "channel": "telegram", "text": "PR #31 is green", "at": 1763279400, "released": true }
  ],
  "next": { "id": "n1", "title": "Review PR #31", "minutes": 25, "agent": "main" },
  "label": "Writing the Q4 report",
  "poll_s": 30
}
```

| Field | Meaning | Limits |
|---|---|---|
| `v` | Contract version. The app ignores fields it does not know. | `1` |
| `state` | What the server sees on the Bar: `free`, `busy`, `custom`, `on_call`, or `unknown` when it can't reach the Bar. | |
| `block` | The last focus block, or `null` before the first one today. `ended_at` is Unix seconds. | title 40 chars |
| `ledger` | Today's counts for the public front screen. `focus_min` counts every block that happened as at least 1. Optional since plugin 0.2.0: `streak_days` (consecutive days with at least one block, counting today once it has one, else ending yesterday), `week_min` and `week_blocks` (the last 7 days including today). Days follow the server's configured time zone. | |
| `items` | Asks first, then held items, newest first. Asks never fill the list: up to 10 slots stay for held items when there are any, and asks take the rest, so 20 asks still leave the newest 10 held items visible (the other asks show once some are answered). | at most 20 items, `text` 120 chars, `agent` 16, `channel` 16, 2 to 4 `choices` of 16 chars |
| `next` | A suggested next block, or `null`. | title 40 chars, `minutes` 5 to 180 |
| `label` | Optional, plugin 0.2.0 and later: a short **public** "now working on" line, or `null`. The only agent-provided text the app draws on the room-facing front; everything else here is private. Set and cleared through `busybar_label`; it clears itself after its minutes or at midnight. Block titles (`block.title`, `next.title`) never become the label. | 24 chars |
| `poll_s` | How long the app waits before asking again. | 10 to 600 |

`ask` items have `choices`; `held` items have `channel` and `at`. Optional since plugin 0.2.0: `released: true` on a held item that was already sent where it was headed after the block. It stays in the debrief so the user sees what was held, and still counts in `ledger.held` and `block.held`; notes posted to the debrief never carry it. Also optional: `media: <count>` on a held message that has attachments (pictures, files, voice notes; its `text` ends with `[N attachment(s)]`). Plugins before 0.3.0 could also set `phone: true` (a channel that could not send attachments); 0.3.0 hands attachments to OpenClaw's delivery and no longer sets it, and an app may still read it from older state. A held item to a channel without `released` has not been sent yet (an app may say so); dismissing it hides it, and it is still delivered. Apps that predate these fields ignore them (contract `v` stays 1).

### Errors

Non-2xx answers carry `{"error":"<code>"}`: `unauthorized` (401, bad or missing
token), `forbidden` (403, the post token on an endpoint only the Bar token reaches),
`not_found` (404, unknown id or path), `bad_request` (400), `busy` (503,
server starting). The app shows `Token?` for 401 and `Offline` for anything it
can't reach.

## Polling and backoff

- The app polls only while it is open (it can't run during focus anyway): once at
  start, then every `poll_s` seconds, and once right after an action.
- On failure it waits 15 s, then 30, 60, 120, and at most 300 s, and shows an
  offline state. A success resets the wait. At most one request is in flight.
- Each request has a 5 s timeout (the firmware's own inactivity limit).

## Demo mode

With no listener address set, or with demo switched on, the app runs a scripted
day from its own data and never touches the network. Same document shape, so the
screens are identical.

## Reachability cases

| Where the server runs | What the app's address is |
|---|---|
| Another machine on the same LAN as the Bar | `http://<that machine's LAN address>:<port>` |
| The same computer as the emulator | Its LAN address, and run `busy-emulator allow-local <port>` first |
| A machine on a VPN (Tailscale and the like), emulator only | The VPN address; a real Bar can't join a VPN |
| Anywhere, for a real Bar off the LAN | A public HTTPS relay in front of the listener |

The plugin's listener binds `0.0.0.0` by default so a Bar on the LAN can reach it;
the token is required for everything but health. Bind it to one address with the
plugin's `listen.host` setting.
