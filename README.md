# Clawback

**Claw back your focus.** Your AI agents, without the distraction.

![Clawback's demo: the Bar shows "1 ask, 21 held today" under the line "Your agents, without the distraction."](docs/launch/media/clawback-demo.gif)

Most ways of bringing AI agents onto a device add more pings. Clawback does the
opposite: **your agents respect your focus.** While your [BUSY Bar](https://busy.app)
is in a focus block or ON CALL, every [OpenClaw](https://github.com/openclaw/openclaw)
agent goes quiet, on every channel. Work you told an agent to allow still reaches your
phone, as one line, never a takeover. When the block ends, turn the switch to APPS:
the Bar shows what was held, lets you answer what agents asked, and starts the next
block with one press.

- **The Bar is the judge.** The plugin reads focus from the Bar's own local API, so
  BUSY, CUSTOM and ON CALL on the Bar decide when agents wait. Clawback never draws
  during focus and never changes your BUSY profile.
- **Public front, private back.** The front screen faces the room and only shows
  counts. Message text stays on the back screen, and which screen is public is a
  setting.
- **Works out of the box.** With no setup the app tells its story in a 20-second demo,
  then opens a scripted debrief you can use with every key. Your main agent can
  install and configure the plugin for you.

Clawback has two parts:

| Part | What it is |
|---|---|
| [`bar-app/`](bar-app/) | **Clawback**, the BUSY Bar app (the catalog entry). Runs on its own in demo mode. |
| [`openclaw-plugin/`](openclaw-plugin/) | The OpenClaw plugin that holds agent messages during focus and serves the debrief to the Bar. |

They talk over a small open HTTP format ([docs/contract.md](docs/contract.md)), so
any agent framework could serve the Bar app the same way.

![The demo, front and back screens: you focus while Pinch holds what agents send, one allowed message goes to your phone, the block ends with 8 held, then the debrief opens on a question](docs/screenshots/demo-story/demo-story.png)

What the demo shows on the emulator or a Bar with no setup: the left column is the
public front screen, the right is the private back screen.

## How it works

1. **Focus.** Start BUSY (or CUSTOM, or go ON CALL) on the Bar as usual. The Bar is
   a plain BUSY sign. The app never draws during focus; the firmware doesn't allow
   it, and we wouldn't want it to.
2. **Agents go quiet.** The plugin reads the Bar's focus state from the Bar's own
   local API and holds what agents send. Things you told an agent to allow are not
   held, so they still reach your phone. Agents are also told you're focused and
   until when, so they batch instead of pinging.
3. **Debrief.** When the block ends, held messages go out where they were headed.
   Turn the switch to APPS and open Clawback: the back screen lists what was
   held and what agents are asking, the front screen shows today's focus ledger
   ("3 blocks, 21 held").
4. **Next block.** If an agent suggested a next block, press Start and the Bar
   starts it. Your own BUSY profile is not changed.

## Three apps, one family

Each one is a BUSY Bar app plus an OpenClaw plugin, MIT licensed, with its own job and
its own character on the front screen (Pinch the crab, Ink the octopus, Bolt the robot),
the same public and private screen rule, and a demo that works with no OpenClaw at all.
Entered in the BUSY Apps Catalog: **Clawback** in Productivity (the main entry) and
**Conch** in Utilities; **Reef** in Dev & Monitoring is optional.

### Clawback: agents wait while you focus (Productivity, main entry)

![Clawback's front screen: Pinch, "2 asks", "21 held today"](docs/launch/media/clawback-front.gif)

Agents hold what they send during focus; between blocks the Bar is your debrief.
[`bar-app/`](bar-app/) and [`openclaw-plugin/`](openclaw-plugin/), set up below.

### Conch: one press to ask an agent (Utilities)

![Conch's front screen: Ink the octopus with a pad's public label while the agent answers](docs/launch/media/clawpad-front.gif)

Turn the wheel to a pad like "Brief me", press Start, and the answer lands on the
private back screen. No phone, no window switch.
[kitiyeung/conch](https://github.com/kitiyeung/conch)

### Reef: your agents' Workboard on the desk (Dev & Monitoring, optional)

![Reef's front screen: Bolt the robot with arms up, "1 review", "1 blocked"](docs/launch/media/clawboard-front.gif)

OpenClaw's Workboard, the Kanban for agent work, on the Bar: the room sees how agents
are doing, and you approve a card in review with Start or run a dispatch pass.
[kitiyeung/reef](https://github.com/kitiyeung/reef)

The rest of this page is about Clawback: how to try it and how to set it up. Conch
and Reef have the same sections in their own READMEs.

## Controls

| Control | What it does |
|---|---|
| Wheel | Move through the list: the suggested next block, then questions, then held messages. |
| OK | On a question: switch between its answers. On an error screen: retry now. |
| Start | On a question: send the chosen answer to the agent that asked. On the next block: start it. On a held message: dismiss it. On an error screen: start a focus block anyway. A question the back can't show (public back) only takes Back. |
| Back | Dismiss the selected question or message, or skip the suggested block. With nothing left, quit. On an error screen: pair again; a second Back, on the pairing screen, quits. |
| Hold Back | Quit the app. |

The bottom line of the back screen always shows which keys do what for the selected
row.

## Try it without OpenClaw: demo mode

With no listener address set, the app first tells its story in about 20 seconds: a
pretend 25-minute block, fast-forwarded, while Pinch holds what agents send and one
allowed message goes through to your phone. Any key skips it. Then the scripted
debrief opens: six held messages, two questions (a third arrives a little later) and
a suggested next block. Everything works except that answers go nowhere. Pressing
Start on the suggested block starts a real BUSY block on your Bar. You can also force
demo mode on in the settings while an address is set. The back screen shows `DEMO` in
its header.

### On the BUSY Bar Emulator

No Bar? The official [BUSY Bar Emulator](https://github.com/busy-app/busybar-emulator)
runs the real firmware (desktop app for Windows and macOS, or from source on any OS
with Node). BUSY's own steps for it are at https://go.busy.app/agents.

1. Start the emulator. Its HTTP API answers on `127.0.0.1:8640` by default.
2. Build and install the app from a clone of this repo. Pass the emulator's address,
   because the build tools default to a Bar on USB:

   ```sh
   cd bar-app
   npm ci && npm run build
   npm run app:install -- --addr 127.0.0.1:8640
   npm run app:run -- --addr 127.0.0.1:8640
   ```

   Or let the emulator do it: `busy-emulator trust bar-app` once (it asks you to
   trust a folder it didn't create; click to confirm), then `busy-emulator dev
   bar-app`. On Windows, run these from PowerShell or cmd; the build fails in Git
   Bash.
3. That's demo mode. To connect it to your plugin, see the next section, with two
   emulator steps:
   - The emulator blocks apps from reaching their own computer. Run
     `busy-emulator allow-local 18790` (your listener port) and click **Allow** in
     the emulator window within two minutes. If your OS firewall asks about Node,
     allow it on private networks.
   - The Listener address is the gateway machine as the emulator sees it: with both
     on one computer, `http://127.0.0.1:18790`; otherwise that machine's LAN
     address, like `http://192.168.1.20:18790`. Set it and the token on the app's
     settings page in the emulator (Apps, then Clawback), or let pairing do it:
     choose **Connect** at the end of the demo list.

## Set it up with OpenClaw

You need an OpenClaw gateway (2026.11.4 or later, on Node 24.22.1 or later) and a
BUSY Bar, or the [BUSY Bar Emulator](https://github.com/busy-app/busybar-emulator).
They can run anywhere, as long as each can reach the other over the network.

1. **Install the plugin.** Ask your main agent to install and configure it, or do it
   yourself. One line, from ClawHub:

   ```sh
   openclaw plugins install clawhub:@kitiyeung/openclaw-clawback
   ```

   Or take the packed plugin (`kitiyeung-openclaw-clawback-<version>.tgz`) from the
   repo's Releases page, or build it from a clone:

   ```sh
   cd openclaw-plugin
   npm ci --ignore-scripts && npm run build && npm pack
   ```

   Then install the file:

   ```sh
   openclaw plugins install ./kitiyeung-openclaw-clawback-0.3.0.tgz --accept-capabilities --force
   ```

   Either way, enable it:

   ```sh
   openclaw config set plugins.entries.busybar.enabled true
   openclaw config set plugins.entries.busybar.hooks.allowConversationAccess true
   ```

   For the file, `--force` confirms a source that isn't on ClawHub; OpenClaw warns that it
   can't verify where the plugin came from (`provenance-invalid`), and that the
   plugin id `busybar` differs from the package name. Both are expected for a local
   build. `allowConversationAccess` is only needed for telling agents you're
   focused; holding works without it. If OpenClaw says so, restart the gateway.
   Install the packed file, not the folder: the folder's `node_modules` holds a
   development copy of OpenClaw that confuses the installer. To keep editing the
   plugin, use `openclaw plugins install --link ./openclaw-plugin` instead (see
   [docs/dev-environment.md](docs/dev-environment.md)).

   The plugin ships an agent skill, so from here your agent can do the rest in plain
   words: connecting the Bar, and rules like "let my ops agent through when it's
   truly urgent".

2. **Install the Bar app** from the BUSY Apps Catalog (or build it from `bar-app/`).

3. **Connect the Bar and the plugin.** Make yourself the owner so the plugin trusts
   your chat (`openclaw config set commands.ownerAllowFrom '["<channel>:<your id>"]' --strict-json`).
   Then pair: on the Bar, open Clawback, scroll to **Connect your agents** and press
   Start. Tell your agent the code on the back screen (`busybar_pair`). One step
   connects both directions. To connect by hand instead, set the Bar's address
   (the one you open its web page with) in `openclaw.json`:

   ```json
   {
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

   Then ask your agent for `busybar_status` in your own chat with it. To you, the
   owner, it answers with the plugin's listener address (if the machine has several,
   it lists them all: pick the one on the Bar's network) and the Bar's token, only in a direct
   chat, never in a group. The token is also
   in `busybar/listener-token` in OpenClaw's state folder. Open the Bar's settings for
   Clawback (the Bar's web page, then Apps) and paste both into **Listener address**
   and **Token**. Every other setting is in [openclaw-plugin/README.md](openclaw-plugin/README.md).

### Making the two reach each other

Nothing assumes where the gateway, the Bar or the emulator runs. Location is always a
setting: the Bar's address in the plugin, and the listener address in the app.

- The plugin runs its **own small listener** for the Bar app, with its own token, so
  the gateway itself can stay on loopback. By default it listens on port 18790 on
  all interfaces; `listen.host` and `listen.port` change that.
- The listener address you paste into the app must be one **the Bar can reach**:
  the gateway machine's address on the Bar's network, or a public HTTPS relay in
  front of it. A real Bar is on Wi-Fi and can't join a VPN, so a VPN-only address
  works for the emulator but not for a real Bar.
- **Emulator on the same computer as the gateway:** the emulator blocks apps from
  reaching their own computer until you run `busy-emulator allow-local 18790` (your
  listener port).
- If the Bar's HTTP API is password-protected, set `bar.token` in the plugin.
- **The listener speaks plain HTTP,** so the token and the held messages cross your
  network unencrypted. Keep the listener on a network you trust (your home or office
  LAN), or put an HTTPS relay in front of it when the Bar has to reach it across the
  internet (set `listen.publicUrl` to the relay's address so pairing gives the Bar
  that address). Anyone who can read that traffic can read what was held; the token only
  stops others from asking. If a token may have been seen, ask an agent in your owner
  chat for `busybar_rotate`: it replaces the post token or the Bar's token at once.
  Each pairing also gives the Bar a fresh token.
- **An answer on the Bar is information, not an approval.** The agent gets your choice
  with a note that it does not approve commands, deploys, payments, deletions or
  messages to other people. For those, OpenClaw's own approval still asks you. Pairing a
  Bar the plugin found on the network and adding a break-through rule also ask for
  OpenClaw's approval first.

## Pipe in scripts, CI and agent hooks

Anything that can send HTTP can leave a note or a question in the same debrief, with
the plugin's listener address and its **post token** (both from `busybar_status`, in
your owner chat; the post token is also in `busybar/listener-post-token` in OpenClaw's
state folder). It never adds a
distraction: a post only lands in the debrief, so you see it when you open Clawback
between blocks. Nothing is pushed to a channel, nothing beeps during focus, and a
script can't break through. The answer tells the script whether you're focused right
now (`"state":"busy"`), in case it wants to hold its own pings too.

![A note from CI and a question from Claude Code in the debrief](docs/screenshots/script-post-back.png)

**Two tokens, two jobs.** Give scripts the post token, never the Bar's:

| Token | Where it goes | What it can do |
|---|---|---|
| Post token (`listen.postToken`) | cron, CI secrets, agent hooks | Post a note, ask a question, read the answer to its own questions. Nothing else: everything else answers `403`. |
| Bar token (`listen.token`) | The Bar app's settings only | Everything: read every held message and question, answer any agent's question in your name (the agent acts on it), dismiss items, accept suggestions. |

Scripts set up with the Bar's token before the post token existed keep working, but
switch them: a leaked CI secret holding the Bar's token could read what was held and
approve "Deploy to production?" for you.

Set two variables wherever your scripts run:

```sh
export CLAWBACK_URL=http://<listener address>:18790   # as shown by busybar_status
export CLAWBACK_TOKEN=<post token>                    # the post token, still a secret: it can fill your debrief
```

**Post a note** (`from` is optional, up to 16 characters):

```sh
curl -s -H "Authorization: Bearer $CLAWBACK_TOKEN" -H 'content-type: application/json' \
  -d '{"text":"Nightly backup finished","from":"backup"}' "$CLAWBACK_URL/busybar/v1/post"
```

**Ask a question and wait for the answer** (2 to 4 choices):

```sh
id=$(curl -s -H "Authorization: Bearer $CLAWBACK_TOKEN" -H 'content-type: application/json' \
  -d '{"text":"Rerun the flaky test job tonight?","choices":["Rerun","Skip"],"from":"ci"}' \
  "$CLAWBACK_URL/busybar/v1/ask" | sed -E 's/.*"id":"([^"]+)".*/\1/')
until curl -s -H "Authorization: Bearer $CLAWBACK_TOKEN" "$CLAWBACK_URL/busybar/v1/ask?id=$id" \
  | grep -q '"answer":"Rerun"'; do sleep 60; done   # also stop on "dismissed" in real use
```

**cron**, a note when a nightly job fails:

```cron
0 2 * * * /usr/local/bin/backup.sh || curl -s -m 5 -H "Authorization: Bearer $CLAWBACK_TOKEN" -H 'content-type: application/json' -d '{"text":"Nightly backup failed","from":"cron"}' "$CLAWBACK_URL/busybar/v1/post"
```

**GitHub Actions**, a note when CI fails (the runner must reach the listener: a
self-hosted runner on your network, or a public HTTPS relay in front of it):

```yaml
- name: Tell Clawback
  if: failure()
  run: |
    curl -s -m 5 -H "Authorization: Bearer ${{ secrets.CLAWBACK_TOKEN }}" -H 'content-type: application/json' \
      -d "{\"text\":\"CI failed on ${{ github.ref_name }}\",\"from\":\"ci\"}" "${{ secrets.CLAWBACK_URL }}/busybar/v1/post"
```

**Claude Code**, a note each time a session finishes (`.claude/settings.json`; the
same command works from Codex or any agent with hooks):

```json
{
  "hooks": {
    "Stop": [{ "hooks": [{ "type": "command",
      "command": "curl -s -m 5 -H \"Authorization: Bearer $CLAWBACK_TOKEN\" -H 'content-type: application/json' -d '{\"text\":\"Claude Code finished a task\",\"from\":\"claude\"}' \"$CLAWBACK_URL/busybar/v1/post\" >/dev/null || true" }] }]
  }
}
```

The full format is in [docs/contract.md](docs/contract.md#posting-from-scripts-ci-and-agent-hooks).

## Who can see what: screen roles

Assume any screen may face other people. The app setting **Who can see the screens**
has two choices:

| Setting | Front (72x16, faces the room) | Back (160x80, faces you) |
|---|---|---|
| Front public, back private (default) | Counts only: blocks today, messages held, questions waiting | Full text: who said what, answer choices, block titles |
| Both public | Counts only | Kinds and counts only ("Question waiting", "Held message"); no message text, agent or channel names |

Private text never shows on a screen set as public. The front is always public.

## Privacy: what leaves the Bar

- **Demo mode:** the app makes no network requests at all, other than to the Bar
  itself when you start a block.
- **Scripts** that post to the debrief send their text to the plugin's listener
  only. It shows on the back screen when it is private, never on a public screen.
- **Connected:** the app talks only to the listener address in its settings (typed in, or written by pairing). It fetches the
  debrief and sends back which item you answered or dismissed (an id and a choice
  number). It sends nothing about the Bar, its screens or your other apps.
- **The plugin** reads the Bar's focus state (timer, profile and theme) from the
  Bar's local API and nothing else. Held messages, open questions and the ledger
  are kept in OpenClaw's plugin state on the gateway machine (its own database, which
  OpenClaw's backups include). The
  plugin sends nothing to us or to any third party; held messages go out only
  through the channels your agents were already using.
- The token is stored in the Bar's app settings as a sensitive field.

The plugin holds only what agents send. It never touches messages that people send you.

## Repo layout

| Path | What |
|---|---|
| `bar-app/` | The BUSY Bar app. Has its own lock file; the catalog builds it from this folder alone. |
| `openclaw-plugin/` | The OpenClaw plugin, with tests. |
| `tools/mock-listener.mjs` | A fake plugin listener for trying the app against a live server. |
| `docs/contract.md` | The HTTP format between the app and the plugin, and the firmware facts behind it. |
| `docs/dev-environment.md` | Setting up the emulator, the app and the plugin for development. |
| `docs/emulator-checks.md` | What was checked in the emulator, with screenshots. |
| `docs/launch/media/` | Demo media. `tools/launch/` remakes it. |
| `docs/design/` | The screen and interaction design. |
| `tools/emu/` | Start and drive a headless BUSY Bar emulator. |

## Develop

See [docs/dev-environment.md](docs/dev-environment.md). In short:

```sh
cd bar-app && npm ci && npm run typecheck && npm run build
cd openclaw-plugin && npm ci --ignore-scripts && npm run typecheck && npm test
```

Built for the [BUSY Bar JS Apps Contest](https://busy.app/pages/js-apps-contest).
Not affiliated with BUSY or OpenClaw.

## Contributing

Issues and pull requests are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md).

## Licence

MIT. See [LICENSE](LICENSE).
