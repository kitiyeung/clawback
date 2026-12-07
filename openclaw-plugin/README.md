# Clawback for BUSY Bar (OpenClaw plugin)

Your agents join the BUSY shield. While the BUSY Bar's BUSY timer, CUSTOM timer or
ON CALL is on, what OpenClaw agents send on any channel is held. When the block
ends, held messages go out where they were headed, and the BUSY Bar app shows the
debrief: what was held, what agents are asking, and the next block to start.

Works wherever things run: the plugin only needs to reach the Bar's address, and
the Bar app only needs to reach the plugin's listener.

## What it does

| Part | How |
|---|---|
| Bar watcher | A background service reads `GET /api/busy/snapshot` on the Bar every few seconds and tells free, BUSY, CUSTOM and ON CALL apart. |
| Agents go quiet | `message_sending` holds agent messages during focus, per preset. A failed read mid-block keeps holding as last seen, until the block's last known end plus 3 minutes; past that the block is closed and what it held is released. With no block running, an unreadable Bar holds nothing. At most 100 undelivered messages are held: once that many are waiting, the next one goes out right away and a warning is logged, so none is dropped. |
| Presets | BUSY = Deep work (only your allow list gets through). CUSTOM = Urgent only (also urgent recipients and keywords). ON CALL = Deep work. Each can be set to `deep_work`, `urgent_only` or `off`. |
| Release | When the block ends, held messages go to OpenClaw's durable outbound delivery, which runs the channel's adapter and retries a failed send from its own queue. Only a message OpenClaw did not take (for example, a channel with no adapter) stays in the debrief; it is tried again while you're free (after 2, 4, 8 and 16 polls), then at the next block's end. A block that ends while the gateway is down is closed and released on the first reading after it starts. |
| Focus context | `before_prompt_build` tells agents you're focused and until when, so they batch. |
| Tools | `busybar_post` (leave a note for the debrief), `busybar_ask` (a question with 2 to 4 choices for the next break; the answer comes back as a system event, as information and never as an approval), `busybar_suggest_block` (next block, one press on the Bar; its title stays private), `busybar_label` (set, show or clear a short PUBLIC "now working on" line for the front of the Bar, at most 24 ASCII characters, optionally for N minutes; owner only, see below), `busybar_rules` (list, add or remove break-through rules at the user's request: allow or urgent, by recipient, channel, agent or keyword; kept across restarts, merged with the config, owner only), `busybar_status` (state, ledger, and for the owner the listener address, the Bar's token and the scripts' post token), `busybar_rotate` (replace the post token or the Bar's token; owner only, direct chat), `busybar_pair` (pair a Bar that shows a code; owner only). |
| Auto-reply (off by default) | When someone writes to you directly during focus and an agent answers, the answer is held and a short reply goes out instead, once per sender per block: "Focused until 10:25. I'll pass this on after." The held answer goes out when the block ends. Never in groups, never while free, never to senders in `autoReply.except`, and the block title only if you allow it. It observes `before_dispatch` (never claims the message, so the agent still runs) and swaps the text in `message_sending`. |
| Focus stats | The debrief's ledger adds `streak_days` (days in a row with a block), `week_min` and `week_blocks` (last 7 days), and marks held items already sent with `released: true`; they stay in the debrief so you see what was held. A block that happened counts at least 1 minute. |
| HTTP for scripts | `POST /busybar/v1/post`, `POST /busybar/v1/ask` and `GET /busybar/v1/ask?id=` on the listener, with its post-only token (`listen.postToken`; it can do nothing else): cron jobs, CI and agent hooks outside OpenClaw leave notes and questions in the same debrief. Never pushed, never breaks through focus. See the [main README](https://github.com/kitiyeung/clawback/blob/main/README.md). |
| Public label | `busybar_label` sets one line, such as "Writing the Q4 report", that the Bar app shows on the room-facing front between blocks, in place of the second ledger line (waiting questions outrank it; past 15 characters it scrolls). It is the only agent-provided text the front ever draws, so the tool tells the agent it is public and must hold no private detail, and refuses a sender OpenClaw marks as not the owner. It is served as `label` in the debrief, clears itself after its `minutes` or at midnight, and survives a restart. During a block the BUSY program owns the front and shows only its own sign and timer; the label is not shown there (checked in the firmware source and the emulator, see [docs/contract.md](https://github.com/kitiyeung/clawback/blob/main/docs/contract.md)). Suggested block titles never become the label. |
| Listener | Its own small HTTP server for the Bar app ([docs/contract.md](https://github.com/kitiyeung/clawback/blob/main/docs/contract.md)), with its own token, so the gateway can stay on loopback. |

Messages people send you directly are not held by the plugin (they reach you through your own apps); with `autoReply` on, they get a short "focused until 10:25" reply once per block when an agent answers them.

## Install and configure

Needs an OpenClaw gateway 2026.11.4 or later, a BUSY Bar (or the
[BUSY Bar Emulator](https://github.com/busy-app/busybar-emulator)) and the Clawback app on
the Bar from the BUSY apps catalog. Ask your main agent to do this, or run it yourself.

From ClawHub:

```sh
openclaw plugins install clawhub:@kitiyeung/openclaw-clawback
```

Or the packed plugin from the repo's Releases page (or `npm pack` in a clone), or a dev install
from a clone of [the repo](https://github.com/kitiyeung/clawback):

```sh
openclaw plugins install ./kitiyeung-openclaw-clawback-0.3.0.tgz --accept-capabilities --force
openclaw plugins install --link ./openclaw-plugin --accept-capabilities --force
```

`--force` confirms a source not on ClawHub (an agent can't answer the prompt). Every CI run on `main` also keeps the
packed plugin as a build artifact, and a `plugin-v<version>` tag publishes it as a release.

The plugin id is `busybar` whichever way you install it; that is the key under
`plugins.entries` below.

Then in `openclaw.json`:

```json
{
  "plugins": {
    "entries": {
      "busybar": {
        "enabled": true,
        "hooks": { "allowConversationAccess": true },
        "config": {
          "bar": { "address": "http://<your Bar's address>" }
        }
      }
    }
  }
}
```

`allowConversationAccess` is needed only for the focus context (`before_prompt_build`);
holding works without it.

Make sure OpenClaw knows you are the owner, so the setup details are shown to you:

```sh
openclaw config set commands.ownerAllowFrom '["telegram:<your id>"]' --strict-json   # your own sender id on your channel
```

Without `commands.ownerAllowFrom`, even the only allowed user is not the owner, and
`busybar_status` says how to set it and ask again. It does not say where the tokens are kept.

Finally ask an agent for `busybar_status`. On some OpenClaw versions plugin tools are
not in the agent's direct tool list but behind tool search, so the agent may need to
search for "busybar" first; that works. In an owner chat it prints a block ready to
paste into the BUSY Bar app's settings (the Bar's web page, Apps, Clawback):

- **Token**, the listener's own.
- **Post token**, for scripts, CI and agent hooks. It can only post, ask and read the
  answers to its own asks; the Bar's token can do everything, so keep that on the Bar.
- **Listener address**: every non-internal IPv4 address of the gateway machine, labelled
  with its interface. Pick the one on the Bar's network (Wi-Fi/LAN for a real Bar; a
  VPN address works only for the emulator). Nothing guesses which one is right.
- The exact `busy-emulator allow-local <port>` command, for the emulator on the same computer.

To check an address, open it in a browser on a device on the Bar's network: the
listener answers `GET /` with a small page saying the plugin is running and how to
connect. The page never shows the token.

Settings are checked at start, with one clear warning each: a Bar address without
`http://` is fixed, one that isn't an http(s) address is ignored, a listener token
shorter than 16 characters is ignored (a generated one is used), a loopback-only listener is flagged, and a port in use doesn't stop the
plugin (holding still works). A Bar that can't be read is logged once, with the likely
fix (unreachable, locked API needing `bar.token`, or not a Bar at that address), and
"Bar reachable again" when it is.

## Agent skill: let your agent set it up

The plugin ships an OpenClaw skill, `clawback` ([skills/clawback/SKILL.md](skills/clawback/SKILL.md),
with [reference.md](skills/clawback/reference.md) beside it), declared under `skills` in
`openclaw.plugin.json`. It loads whenever the plugin is enabled and teaches your agents to
install and connect the plugin, turn requests like "let my ops agent through when it's truly
urgent" into narrow `busybar_rules` entries (and remove them when they're no longer needed),
change presets and auto-reply, use `busybar_post` / `busybar_ask` / `busybar_suggest_block`
while you focus, and troubleshoot `TOKEN?` / `OFFLINE`. Invoke it by name with `/skill clawback`.

To have your agent do the install itself, give it the skill before the plugin exists: copy
`skills/clawback/` into your agent workspace's `skills/` folder (for example
`~/.openclaw/workspace/skills/clawback`), start a new session, and say "set up Clawback". Once the
plugin is installed, remove that copy: a workspace skill with the same name overrides the plugin's.

## Settings

| Key | Default | What |
|---|---|---|
| `bar.address` | empty | The Bar's address. Empty: no watcher, nothing is held. |
| `bar.token` | empty | Only if the Bar's HTTP API is locked (sent as `X-API-Token`). |
| `bar.pollSeconds` | 10 | How often the Bar is read. |
| `listen.host` / `listen.port` | `0.0.0.0` / 18790 | Where the listener for the Bar app binds. |
| `listen.token` | empty | The Bar app's token: every listener route. Empty: generated and kept in the plugin's state folder; each pairing and `busybar_rotate` replace it. At least 16 characters; a shorter one is ignored with a warning. |
| `listen.postToken` | empty | For scripts, CI and hooks: only post, ask and the answers to its own asks. Empty: generated and kept in the plugin's state folder (`listener-post-token`); `busybar_rotate` replaces it. At least 16 characters. |
| `presets.busy` / `custom` / `onCall` | `deep_work` / `urgent_only` / `deep_work` | What each focus mode means. |
| `allow.to` / `allow.channels` | empty | Always let through: what you told an agent to allow. |
| `urgent.to` / `urgent.keywords` | empty / urgent, asap, emergency, blocked, approval needed | Also let through in Urgent only. Keywords match whole words or phrases, case-insensitive ("blocked" does not match "unblocked"). Words can't read negations: "not urgent", "nothing urgent" and "non-urgent" still contain "urgent" and break through. |
| `releaseOnEnd` | true | Send held messages when the block ends. |
| `focusContext` | true | Tell agents about the block. |
| `engagedMinutes` | 10 | When you (an owner in `commands.ownerAllowFrom`) write to an agent during focus, its reply to you comes through if you wrote in the last this-many minutes. Everything else stays held. 0: hold replies too. |
| `timeZone` | empty | Your IANA time zone (for example `Europe/Berlin`): when the ledger's day starts and the times agents see. Empty: the gateway's own. |
| `packs.approvals` / `incidents` / `meetings` | off | Opt-in keyword packs: `off`, `urgent` (let through in Urgent only) or `allow` (every focus mode). They match words in the message text only ("approval needed", "blocked on you"; "outage", "prod down"; "meeting starting now"), as whole words; no calendar or approval system is read. |
| `autoReply.enabled` | false | Auto-reply to people who write to you directly while you focus. Off by default: it speaks to others for you. |
| `autoReply.text` | `Focused until {until}. I'll pass this on after.` | Placeholders: `{name}`, `{until}` (10:25, or "the block ends"), `{minutes}`, `{title}` (empty unless `revealTitle`). Example: `{name} is focused until {until}; I'll pass this on after.` |
| `autoReply.name` | empty | Your name, for `{name}`. |
| `autoReply.revealTitle` | false | Let `{title}` show the block title. Off: the title never leaves the Bar. |
| `autoReply.except` | empty | Sender ids never auto-replied to, such as your own ids on each channel. |

## Develop

In `openclaw-plugin/` of a clone:

```sh
npm ci --ignore-scripts
npm run typecheck
npm test        # unit tests and full flows against a fake Bar and a fake OpenClaw API
npm run test:coverage   # the same, with a coverage report and the CI thresholds
npm run build
```

What each test file covers: [docs/plugin-tests.md](https://github.com/kitiyeung/clawback/blob/main/docs/plugin-tests.md).

Plugin
artwork (`assets/`) is made from the Bar app's Pinch sprite by `scripts/make-assets.py`.

## License

MIT. Issues: https://github.com/kitiyeung/clawback/issues
