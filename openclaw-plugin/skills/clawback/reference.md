# Clawback reference

Long-form facts for the `clawback` skill. Plugin id: `busybar`. Config path prefix:
`plugins.entries.busybar.config.` Set values with `openclaw config set <path> <value>`; arrays
and objects as JSON with `--strict-json`. Read back with `openclaw config get <path>`.
If a write prints `Restart the gateway to apply.`, run `openclaw gateway restart`.
Changes made with `busybar_rules` need no restart.

## Install variants

Requires OpenClaw gateway 2026.11.4 or later. Normal install, no clone or build:
`openclaw plugins install clawhub:@kitiyeung/openclaw-clawback`.

The other variants work from a clone of the repo (`kitiyeung/clawback`); build first:

```sh
cd openclaw-plugin
npm ci --ignore-scripts && npm run build
```

| Variant | Command |
|---|---|
| Copy install from a clone | `openclaw plugins install ./openclaw-plugin --accept-capabilities` (from the repo root) |
| Packed package | `npm pack` in `openclaw-plugin`, then `openclaw plugins install npm-pack:<path to kitiyeung-openclaw-clawback-<version>.tgz> --force --accept-capabilities` |
| Dev link (keeps editing live) | `openclaw plugins install --link ./openclaw-plugin --accept-capabilities` |

`--force` replaces an existing install (upgrades). Check it loaded:
`openclaw plugins inspect busybar --runtime`. Then enable, set `hooks.allowConversationAccess`
and `commands.ownerAllowFrom` as in SKILL.md step 1. Equivalent `openclaw.json`:

```json
{
  "commands": { "ownerAllowFrom": ["telegram:<your id>"] },
  "plugins": {
    "entries": {
      "busybar": {
        "enabled": true,
        "hooks": { "allowConversationAccess": true },
        "config": { "bar": { "address": "http://<your Bar's address>" } }
      }
    }
  }
}
```

The Bar app (Clawback) is installed on the Bar from the BUSY Apps Catalog, or built from
`bar-app/` in the repo. With no listener address it runs a scripted demo day.

## All settings

| Key | Default | Meaning |
|---|---|---|
| `bar.address` | empty | The Bar's address (`http://` is added if missing). Empty: no watcher, nothing held. |
| `bar.token` | empty | Only if the Bar's HTTP API is locked (sent as `X-API-Token`). |
| `bar.pollSeconds` | 10 | How often the Bar is read (1-300). |
| `listen.host` / `listen.port` | `0.0.0.0` / 18790 | Where the listener for the Bar app binds. A loopback host is flagged: a real Bar can't reach it. |
| `listen.token` | empty | The Bar app's token (every listener route). Empty: generated once and kept in the plugin's state folder. |
| `listen.postToken` | empty | For scripts, CI and hooks: only post, ask and the answers to its own asks. Empty: generated like `listen.token`. |
| `presets.busy` / `presets.custom` / `presets.onCall` | `deep_work` / `urgent_only` / `deep_work` | What each Bar mode means: `deep_work` (only allow rules pass), `urgent_only` (allow + urgent rules + urgent keywords pass), `off` (nothing held). |
| `allow.to` / `allow.channels` | empty | Fixed lists: always let through to these recipients / on these channels. |
| `urgent.to` / `urgent.keywords` | empty / `urgent, asap, emergency, blocked, approval needed` | Also let through in Urgent only. |
| `releaseOnEnd` | true | Send held messages where they were headed when the block ends. |
| `focusContext` | true | Tell agents the user is focused and until when (needs `hooks.allowConversationAccess`). |
| `timeZone` | empty | IANA name (`Europe/Berlin`): when the ledger's day starts and the times agents see. Empty: the gateway's own. |
| `packs.approvals` | off | `off` / `urgent` / `allow`. Words: approval needed, needs your approval, waiting for your approval, blocked on you, please approve. |
| `packs.incidents` | off | Words: outage, incident, is down, prod down, sev1, sev 1, p0. |
| `packs.meetings` | off | Words: meeting starts now, meeting starting now, starts in 5 min(utes), you're late, we're waiting for you. No calendar is read. |
| `autoReply.enabled` | false | Reply for the user to people who write to them directly during focus. |
| `autoReply.text` | `Focused until {until}. I'll pass this on after.` | Max 300 chars. Placeholders `{name}`, `{until}` (time, or "the block ends"), `{minutes}`, `{title}` (empty unless `revealTitle`). |
| `autoReply.name` | empty | The user's name for `{name}` (max 40). |
| `autoReply.revealTitle` | false | Let `{title}` show the block title. Off: the title never leaves the Bar. |
| `autoReply.except` | empty | Sender ids never auto-replied to (the user's own ids on each channel). |

Packs and config lists match only what the send hook sees: recipient, channel, sending agent,
message text. Packs match text only, so they are broader than a recipient or agent rule.

### Auto-reply behaviour

When someone writes to the user in a **direct** chat during focus and an agent answers, the
agent's answer is held and the short auto-reply goes out instead, once per sender per block. The
held answer goes out when the block ends. Never in groups, never while free, never to `except`
senders. Turn it on only when the user asks; it speaks to other people for them. Example:
```
openclaw config set plugins.entries.busybar.config.autoReply '{"enabled":true,"name":"Kit","text":"{name} is focused until {until}; I'll pass this on after.","except":["telegram:<own id>"]}' --strict-json --merge
```

## busybar_rules vs config lists

| | `busybar_rules` | `allow.*` / `urgent.*` / `packs.*` in config |
|---|---|---|
| Who changes it | You, at the user's request, in an owner chat | Whoever edits config |
| Applies | Immediately, kept across restarts in OpenClaw's plugin state | After config reload / gateway restart |
| Best for | Personal, changing, time-limited break-throughs | A stable baseline |

`busybar_rules` parameters: `action` (`list` / `add` / `remove`); for `add`: `level`
(`allow` / `urgent`), `match` (`to` / `channel` / `agent` / `keyword`), `value` (max 120), optional
`note` (max 80); for `remove`: `id` (from `list`, like `r3`). Adding an identical rule returns the
existing one. Max 50 rules. `list` shows config lists, added rules and pack levels.

A `to` value matches exactly, or as the part after a channel prefix (`12345` matches
`telegram:12345`). `keyword` matches whole words or phrases in the text, case-insensitive ("blocked" does not match "unblocked"); negations such as "not urgent" still match.

## The listener and the Bar app

- The plugin runs its own small HTTP listener for the Bar app with its own token, so the gateway
  itself can stay on loopback.
- `busybar_status` (owner chat) lists every non-internal IPv4 address of the gateway machine,
  labelled with its interface. Nothing guesses which one the Bar can reach; the user picks.
- A real Bar is on Wi-Fi and can't join a VPN: a VPN-only address works for the emulator only.
  A public HTTPS relay in front of the listener also works.
- To check an address, open it in a browser on a device on the Bar's network: the listener answers
  `GET /` with a small page saying the plugin is running. It never shows the token.
- In a non-owner chat, `busybar_status` shows no token and no address. It says to set
  `commands.ownerAllowFrom` and ask again in the owner's direct chat.
- If a token may have been seen, `busybar_rotate` (owner, direct chat) replaces it: `post` for
  scripts, `bar` for the Bar app (pair the Bar again after). A token set in config is changed there.
- Bar app settings (Bar web page, Apps, Clawback): Listener address, Token, Who can see the
  screens, Demo mode, Chime for new questions, Character. Only the user changes these.

## Pairing with a code

`busybar_pair` (owner only) finds the Bar showing the code (the address given, the configured
`bar.address`, else one mDNS question for `busybar-*` on the gateway's network), checks the code
and its expiry on the Bar, and writes the listener address and token into Clawback's settings
over the Bar's HTTP API, with a fresh token unless `listen.token` is set. OpenClaw asks the user to
approve each pairing first. The Bar it finds is saved in OpenClaw's plugin state and watched from then on; a configured `bar.address` always wins. Addresses from the chat must be on a
local network; two devices answering with the same code stop the pairing. Details and the trust
model: docs/pairing.md in the plugin's repository.

## Screen privacy

"Who can see the screens" on the Bar:
- **Front public, back private** (default): front shows counts only; back shows who said what,
  answer choices and block titles.
- **Both public: counts only**: back shows kinds and counts ("Question from main"), no text;
  questions can only be dismissed there, not answered.
The front is always public. Private text never shows on a screen set as public.

## Troubleshooting

| Symptom | Cause and fix |
|---|---|
| `busybar_status` says `Bar: unknown`, nothing is held | The gateway can't read the Bar. The log says why once: unreachable (check the address from the gateway machine: `<bar.address>/api/busy/snapshot`), HTTP 401/403 (locked API: set `bar.token`), or something else answers (wrong `bar.address`). "Bar reachable again" is logged when it recovers. |
| "No Bar address set" | Set `bar.address`. |
| Bar shows `TOKEN?` | The listener rejected the token (401). Re-paste the Token from `busybar_status`. |
| Bar shows `OFFLINE` | The Bar can't reach the listener address: wrong address, not on the Bar's network, firewall, listener down, or emulator without `busy-emulator allow-local <port>`. |
| "The listener for the Bar app is not running" | Usually port in use. Set `listen.port` to a free port (or `listen.host`), restart the gateway, re-paste the new address in Clawback. Holding still works meanwhile. |
| No token or address shown | Not an owner chat. Set `commands.ownerAllowFrom` to the user's sender id. |
| `busybar_rules` refuses | Same: only the owner may see or change rules. |
| Plugin tools not in the tool list | On some OpenClaw versions plugin tools sit behind tool search: search for "busybar". |
| Held messages not sent after a block | `releaseOnEnd` false, or a channel has no outbound adapter (item stays in the debrief). Sends go through OpenClaw's durable delivery, which retries them; a message OpenClaw did not take retries while free, then at the next block's end. |
| Health check | `GET <gateway>/busybar/health` returns `{"ok":true,"plugin":"busybar"}`. Logs: `openclaw logs`. |
