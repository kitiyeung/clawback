# End-to-end tests

Two ways to run the whole loop without a real BUSY Bar. The loop is: the Bar is in focus, an agent message is held,
the block ends, the message is released, the debrief shows on the Bar, the user answers, dismisses, and starts the
next block.

| | `tools/e2e.test.mjs` | `tools/emu-e2e.mjs` |
|---|---|---|
| Bar | `tools/fake-bar.mjs`, a fake of the Bar's LAN API | the real BUSY Bar emulator (firmware in WebAssembly) |
| App | the built app, run headless in Node (`tools/headless-bar.mjs`) | the built app, installed and run in the emulator |
| Plugin | the built plugin, in-process with a fake OpenClaw `api` (`tools/plugin-harness.mjs`), real listener and Bar watcher | same |
| Checks | screen contents element by element, privacy across every frame, requests, sounds, timers, clean exit | plugin-side results, the Bar's snapshot, the Bar's log (chime, errors); screenshots for people |
| Time | about 17 s | about 30 s per firmware |
| Needs | Node 24 and the two builds | also a checkout of `busy-app/busybar-emulator` |
| CI | job `e2e` | job `e2e-emulator` (pinned emulator commit) |

Both use only Node built-ins; nothing is added to either package.

## Run it

```sh
# once, or after changing either package
(cd bar-app && npm ci && npm run build)
(cd openclaw-plugin && npm ci --ignore-scripts && npm run build)

# fake Bar, headless app (Node 24)
node --test tools/e2e.test.mjs
E2E_FRAMES=docs/e2e-frames node --test tools/e2e.test.mjs   # also writes approximate PNGs and text dumps

# real emulator (optional)
git clone --depth 1 https://github.com/busy-app/busybar-emulator ../busybar-emulator
node tools/emu-e2e.mjs --emulator ../busybar-emulator --port 8642 [--firmware 1.3.1] [--out docs/e2e-emulator]
node tools/emu-e2e.mjs --emulator ../busybar-emulator --attach --port 8642 --data <its data folder>   # one already running
```

`tools/fake-bar.mjs` also runs on its own (`node tools/fake-bar.mjs --port 8640 [--token t]`) as a stand-in Bar for the
plugin, next to `tools/mock-listener.mjs`, the stand-in plugin for the app.

## What the tests cover

`tools/e2e.test.mjs` has 14 tests. Every test that runs the app also checks these invariants:

- no unhandled rejection or exception in the app;
- no lint on the fake Bar (non-ASCII or empty text, text under the back screen's status icons, an XPM larger than the display);
- every draw at priority 50;
- no sound while a block runs;
- the front only ever showed counts. Every front text ever drawn must match a short allowlist of count and state forms
  (`2 asks`, `21 held today`, `3 blocks, 1h 15m`, `All clear`, `Token?`, ...), so a new front string has to be allowed on purpose.

**Demo mode**

- The front shows the key value in bold and one detail line under it: `2 asks / 21 held today`, then `1 ask`, then
  `21 held / 3 blocks today`, then `All clear`. The character is one `animation` element (`animations/pinch.anim`),
  `alert` while asks wait and `idle` otherwise.
- The back is one card at a time: who (`b_who`), the body in large type (`b_t0`..), a pill (`b_pill`) around the chosen
  answer or the block's length, and the key hints (`START FOCUS OK LENGTH BACK SKIP`).
- The wheel: up at the top stays, down moves down.
- On an ask, OK cycles the choice and Start sends it, with a `snip` and `sounds/sent.snd`. Back dismisses
  (`sounds/dismiss.snd`). Start on a held item dismisses it.
- OK on the agent's suggestion cycles its length (25 -> 45). Start then sends `PUT /api/busy/snapshot` with `type: SIMPLE`,
  the BUSY profile's `id` as `card_id`, 45 min, the profile's `busy_bar_settings` and a timestamp not in the future.
  The Bar replaces the app, and both profiles are unchanged.
- "Focus now" is always the last row. OK cycles 45, 60, 90, 15, 25 from 25, and Start begins the chosen length. The
  length is kept in localStorage: the next run of the app starts at it.
- Back on the suggestion skips it. Clearing every item never lands the cursor on "Focus now" until the list is empty;
  then the All clear card shows (`3 BLOCKS, 1H 15M TODAY`, `NEXT: 25 MIN FOCUS`), the character plays `cheer` once with
  `sounds/clear.snd` and goes back to `idle`, and Back on "Focus now" quits with nothing left running.
- A long Back quits from anywhere within 3 s. A refused PUT shows "The Bar refused".
- The demo's third ask arrives 20 s in. It plays exactly one sound (`POST /api/audio/play`, `path: sounds/ask.snd`)
  and blinks the LED amber once (`led_notification_color` on the next draw). With `sound: false` there is neither.
- The character is played by the firmware, so the app sends no draw while nothing changes. With the list cleared and
  5 min without input it switches to `sleep`; a key wakes it. `character: robot` uses `animations/robot.anim` on the
  front and `animations/robot_back.anim` on the back.
- With both screens public, no demo text is drawn anywhere. An ask shows `DETAILS HIDDEN: PUBLIC SCREEN` and the hint
  `BACK DISMISS`; OK does nothing and Start dismisses it, so nothing is ever answered blind.

**Live loop** (twice: back private, then both public), against the real plugin:

1. The plugin reads the fake Bar with its `X-API-Token`, sees BUSY, and adds the focus context to prompts.
2. It holds a Telegram and a Slack message (`message_sending` returns `cancel`), and takes an ask, a note and a suggestion.
3. The block runs out (same SIMPLE record, time used up). The plugin releases both messages through the outbound
   adapters, keeping the thread id.
4. The app opens on `1 ask / 3 held, 1 block` with 6 rows: the suggestion, the ask, 3 held items and "Focus now".
5. The ask:
   - back private: the app answers with the second choice; the plugin enqueues the system event and a heartbeat for the
     asking session; the note reads `Sent "<choice>" to main`;
   - both public: the app can only dismiss it; the plugin gets no answer.
6. The app dismisses the note; it is gone from the plugin's debrief.
7. The app starts the suggested 30-min block, and the plugin names the new block after it.

**Privacy.** Every element the app ever drew is recorded.

- In both modes the front never shows agent text, choices or titles.
- With `screens = both_public`, none of them appears on either screen across the whole loop.

**Errors**

- Wrong token: `Token?` / "see back" on the front, "Token refused", the sleeping character and
  `START FOCUS 25 MIN OK TRY NOW` on the back, `HTTP 401` in the log. Start still begins a 25-min block.
- Listener down: `Offline`, with retries after 15, 30 and 60 s (app timers run 50 times faster in this test). OK retries
  at once, and the app recovers when the plugin comes up, then polls at `poll_s`. A later outage keeps the counts and adds
  the amber mark.
- A wrong Bar API token: the plugin reads `unknown` and holds nothing.

**Firmware rules.** Every app request carries the JS header. CUSTOM stops the app.

`tools/emu-e2e.mjs` runs the live loop in the emulator and saves both screens at every step. On the way it asks a new
question while the debrief is open and checks the ask sound in the Bar's log. Last runs, with screenshots at 8x:

- firmware 1.5.1: [e2e-emulator/](e2e-emulator/), steps in [e2e-emulator/run.txt](e2e-emulator/run.txt);
- firmware 1.3.1: [e2e-emulator/1.3.1/](e2e-emulator/1.3.1/).

Both pass. The app's heap peaked at 47.9 and 48.0 of 128 KiB (Bar log).

| Debrief | Ask, second choice | A new ask arrived (chime), cursor on a held item |
|---|---|---|
| ![](e2e-emulator/05-debrief-front.png) ![](e2e-emulator/06-debrief-back.png) | ![](e2e-emulator/08-ask-selected-back.png) | ![](e2e-emulator/12-dismissed-new-ask-back.png) |

## Approximate frames

`tools/render-frame.mjs` draws what the app sent to the fake Bar: text, rectangles and the XPM character. The front is in
colour, above the back in gray.

**Approximate.** The Bar's fonts are replaced by a 5x7 / 3x5 stand-in, so widths differ by a pixel or two per character.
The PNGs carry that note in a `tEXt` chunk, and each has a `.txt` element list next to it. Use them to review layout and
what goes where; the emulator screenshots above are the pixel truth.

| | |
|---|---|
| Demo start ![](e2e-frames/demo-start.png) | Ask, choice moved ![](e2e-frames/demo-ask-selected.png) |
| Suggestion, length 45 ![](e2e-frames/demo-next-length.png) | Focus now ![](e2e-frames/demo-focus-now.png) |
| Late ask (eyes lit) ![](e2e-frames/demo-late-ask.png) | All clear ![](e2e-frames/demo-all-clear.png) |
| Live debrief, back private ![](e2e-frames/live-back_private-debrief.png) | Live, both public ![](e2e-frames/live-both_public-ask.png) |
| Wrong token ![](e2e-frames/error-token.png) | Listener down ![](e2e-frames/error-offline.png) |
| Offline after a load ![](e2e-frames/error-offline-after-load.png) | Demo, both public ![](e2e-frames/demo-both-public.png) |

## Bugs and findings

Fixed in app 0.2 and now checked by the tests:

- A public back showed the chosen answer (`Sent "<choice>" to <agent>`). It now says `Answer sent to <agent>`, and on a
  public back asks are dismiss-only.
- A public back offered "OK: choose / Start: send" for hidden choices.
- `busybar_post` notes read "to debrief" (`channelOf`).

Still open:

1. **"0m focus" after a short block.** `openclaw-plugin/src/store.ts` rounds the block to whole minutes. For a block
   under 30 s, the app's header (`bar-app/src/lib/views.ts`, `header()`) prints `0m focus`, and the front's minutes page
   prints `0 min`. You can see it in every live run and on the emulator. It is cosmetic: a real block is never that
   short, but a stopped one can be.
2. **The first frame shows the default character.** `main()` renders before the settings are read, so a user who picked
   `robot` or `octopus` sees the crab for one frame. The test compares what is on screen after it settles.
3. **Released messages stay.** Messages delivered at the block's end stay in the debrief and in its "held" counts. This
   looks intended (the debrief is a record); it is noted so it is a decision.

The earlier emulator findings (wheel direction, blank selected row, status icons) are fixed. The tests pin the wheel
direction and keep text out of the status-icon area.

## How faithful the fakes are

Each behaviour of `tools/fake-bar.mjs` was read in the firmware source (`busy-app/busybar-firmware`,
`applications/services/web_server`: `api_root.c`, `api_display.c`, `api_busy.c`, `api_audio.c`, the OpenAPI files).
The shapes and error texts were checked against the emulator (firmware 1.5.1 and 1.3.1, API 27.16.0 / 27.14.0).

Bar state:

- The snapshot, profiles and `/api/time` answers have the same shapes as the emulator's. A snapshot does not tick, and a
  SIMPLE block keeps its type after it ends.
- `PUT /api/busy/snapshot` rejects a future timestamp with 400 `Failed to parse snapshot` (checked). One older than the
  current snapshot is ignored with 200 (docs/emulator-checks.md). `NOT_STARTED` is accepted (checked).
- `PUT /api/apps/settings` replaces the whole document: a missing field is 400 `Bad Request` (checked).

Drawing:

- Draws while a block runs get 409 `Not drawn due to low priority`, even at priority 100 (checked).
- An element id that changes type or display gets 400 `Unspecified request error` (checked).
- A bad font gets 400 `elements[0].font value is invalid` (checked).
- Clearing an unknown id gets 400 `one of element_ids is non-existent` (checked).
- The firmware **accepts** non-ASCII and empty text (checked), so the fake accepts them too and reports them as lint.

Sound and access:

- `POST /api/audio/play` needs exactly one of `path` and `stock_path`. A stock sound is looked up by its file name, and
  an unknown one is 404 `Failed to play audio`. The emulator played `shared/calendar_event_starts.snd` from
  `/ext/apps_assets/shared/sounds/`.
- Requests with `X-busybar-fetch: js` are limited to the JS allowlist of `api_root.c`. Other requests need `X-API-Token`
  when a token is set. Refusals are 403 `{"error":"Forbidden"}`.

`tools/headless-bar.mjs` gives the app the firmware's globals:

- `listen("input")`: one handler, throws on a second, returns an unbind function.
- `fetch`: adds `X-busybar-fetch: js`, rejects with the firmware's plain strings, has a 5 s inactivity timeout, follows no
  redirects and refuses `headers: undefined`.
- Timers, optionally faster. `Date.now` can run at the same speed (`scaleClock`, used only for the sleep test; never
  start a block with it on).
- `console`.
- `localStorage`, kept per app on the fake Bar across runs.

Input: encoder events are `clockwise`/`delta 1` for up (`js_input.c`). Buttons send press, then short or long (+ repeat),
then release. A short Back clears the app's screen first (firmware 1.3.1).

Not modelled: JerryScript's language level, the heap limit, the Bar's speed and rendering.

The fake OpenClaw `api` (`tools/plugin-harness.mjs`, `FAKE_API_SURFACE`) models:

- `pluginConfig`, `config`, `logger.info/warn`;
- `on("message_sending")`, `on("before_prompt_build")`;
- `registerTool(factory, { names })`, `registerHttpRoute`, `registerService({ start(ctx: { stateDir, config, logger }), stop })`;
- `runtime.channel.outbound.loadAdapter(channel).sendText(...)`, reached through a fake of OpenClaw's durable delivery (`host.sendDurableMessageBatch`), which runs `message_sending` first;
- `runtime.state.openKeyedStoreV2(...)` (plugin state), kept in `plugin-state.json` in the state folder;
- `runtime.system.enqueueSystemEvent(text, opts)`, `runtime.system.requestHeartbeat(opts)`.

A real gateway run is documented separately.

## The emulator in CI

The emulator needs no install: its repo carries the WASM firmware and plain `.mjs`. It starts in about a second and runs
the loop in about 30 s with `--fast`. The `e2e-emulator` job checks out a pinned commit (`dc97750`, 2026-11-29), runs the
loop on firmware 1.3.1 and 1.5.1, and uploads the screenshots.

What can make it flaky: a GitHub outage, or a timing change in a new emulator. The script waits for results with
timeouts, but its screenshots follow fixed short pauses. Bump the pinned commit deliberately.

Notes from setting it up:

- The `busy-emulator` CLI reports `not_running` for a server started this way, so `tools/emu-e2e.mjs` talks HTTP
  instead: `/api/input?key=`, `/api/apps/launch`, `/api/screen?display=`, the management address's `/_emu/local-ports`
  with the key from the data folder, and `/_emu/events` for the log.
- An app in the emulator can't reach this computer unless the port is allowed (`--allow-local <port>`). The script starts
  the plugin's listener on `0.0.0.0` and gives the app this machine's first non-loopback IPv4 address.
- The block is started by `PUT /api/busy/snapshot` with a 12 s SIMPLE snapshot, so it ends on its own. The firmware's
  "Well done!" screen follows, and the script launches the app with `/api/apps/launch`, as from APPS.
- The settings document is written whole, the schema's defaults plus the listener address and token.
- On an app's first run the firmware logs `[JsLocalStorage] Failed to open file` at info level. That is expected; the
  error check skips info lines.

## What the harness depends on in the app and plugin

If one of these changes, update the tests with it.

**Build output and settings**

- `bar-app/dist/<one>.tgz` holding `<id>/scripts/main.js` (ES `import`s of `./lib-*.js`), `<id>/appmeta/manifest.json`
  and `settings.json`; `__BUSY_ADDR__` built as `localhost`.
- Settings fields `address`, `token`, `screens` (`back_private` / `both_public`), `demo`, `sound`, `character`
  (`crab` / `robot` / ...).
- The localStorage key `focus_min`.

**Element ids and texts the tests look for**

- Front: `f_char` (an animation: `path`, `section`, `loop`), `f_l1`, `f_l2` and `f_off`; the texts in the allowlist.
- Back: `b_cap` (`DEMO: AFTER 25 MIN FOCUS`), `b_pos` (`n/N`), `b_who`, `b_t0`.. (the body: a title, an ask, a held
  message, `A focus block is ready`, `Question waiting`, `Held message`, `All clear`, `Offline`,
  `Token refused`), `b_pill` around `b_c0`.. (a choice or `N MIN`), `b_hide` (`DETAILS HIDDEN: PUBLIC SCREEN`),
  `b_char` and the hints `b_h0`.. as key and action pairs.
- Notes: `Sent "..." to ...`, `Dismissed`, `Skipped. Focus now is last.`, `The Bar refused. Press its BUSY button.`

**Demo data**

- 3 blocks, 21 held, 75 min, 10 rows.
- The asks "Ship v1 to the catalog today?" (Yes/Tomorrow/No) and "Book the 3pm call with Sam?".
- The late ask "Order more coffee beans?..." at 20 s.
- The suggestion "Review PR #31", 25 min.

**Behaviour constants**

- Backoff 15/30/60 s.
- The note shows for 3 s (the quit test expects an exit within 3 s).
- The character's 5 min sleep; `snip` 1 s and `cheer` 1.25 s.
- The ask sound and LED blink at most once a minute.
- The lengths 15/25/45/60/90.
- The list order: next, asks, held newest first, "Focus now". A removal keeps the cursor off "Focus now".

**Plugin**

- The log line `listener for the Bar app on <url>`.
- `busybar_status` printing `token <t>`.
- The tool names.
- The `cancelReason` text and the system event text for an answer.
- `poll_s` 30.
- The debrief shape of `docs/contract.md`.
