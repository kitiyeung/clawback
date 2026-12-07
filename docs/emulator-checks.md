# Emulator checks (#9, #15)

Run on 2026-11-16 against BUSY Bar Emulator 0.1.0-beta.5, firmware 1.3.1
(`8edd2da`), API 27.14.0, branch `claude/project-thread-0d431u` at `16427e1`.
All firmware reads were made with curl (no Origin header) against the emulator's
Bar at `127.0.0.1:8640`. Screenshots are in `docs/screenshots/` (8x scale).

## Summary

| Step | Result |
|---|---|
| 1. Repo sync, read AGENTS.md / bar-app/AGENTS.md / contract | Pass |
| 2. `npm ci`, `typecheck`, `dev --once` | Pass (no type errors, built, installed and started in 4.0 s) |
| 3. Demo mode walkthrough | Pass for actions and privacy, **two app bugs** (wheel direction, blank selected row) and one layout issue |
| 4. Check A: BUSY vs CUSTOM vs ON CALL | Pass: `card_id` tells BUSY and CUSTOM apart; ON CALL reads back as theme `on_call`. CUSTOM blocks drawing like BUSY |
| 5. Check B: one-press next block | Pass: SIMPLE 25 min block on the BUSY card, app stopped, profiles unchanged |
| 6. Check C: after the block | Bar stays on "Well done!"; it does **not** go back to APPS or the app by itself |
| 7. Live HTTP against the mock | Pass: debrief loads, POST /answer arrives, wrong token shows `TOKEN?` |

## Step 2: build

`npm` is not on this machine's PATH, so `npm ci` was run with the emulator's
bundled Node 24.22.2 (`resources/node` inside the emulator install). `typecheck`:
"No type errors". `dev --once`: started on the Bar, no crash.

## Step 3: demo mode

Settings were empty (`address: ""`), so the app ran the demo day.

- Front (`demo-front.png`): critter + "3 blocks" / "21 held, 2 asks". Counts only, no
  private text. After the actions (`demo-front-after-actions.png`): "21 held today". **Pass.**
- Back (`demo-back.png`): header, list, detail, key hints.
- `press start` on the ask "Ship v1 to the catalog today?" answered it: note
  `Sent "Yes" to main`, header went to "1 ask" (`debrief-ask-sent.png`). **Pass.**
- `press back` on the next ask dismissed it: note "Dismissed", "0 asks". **Pass.**
- `press ok` on an ask cycles the choice: `[Book it] Skip` -> `Book it [Skip]`
  (`debrief-ask-selected.png`). **Pass.**
- Logs: launch line only, no errors. The first run of the day (installed 16:20,
  replaced 17:12) peaked at **122.4 of 128 KiB** heap; short runs peak at 83 to 85 KiB.
  Worth watching: a long-running session gets close to the limit.

### Found in demo mode

1. **Wheel direction is inverted.** The emulator's `press down` sends
   `{"key":"encoder","action":"counterclockwise","delta":-1}`, and the app does
   `selected + delta`, so `down` moves the selection up (stuck at the top) and `up`
   moves it down. The walkthrough was done with the wheel mirrored (up, up, ok, down).
   Fix: `selected - delta` in `src/main.ts`, or confirm on a real Bar which way is
   "down" first.
2. **The selected row's text disappears after a full redraw.** On the first frame and
   after every short Back (which calls `screen.forget()` and resends everything), the
   selected row is a white bar with no text (`demo-back-selected-row-blank.png`,
   `live-mock-back.png`). On partial updates (wheel turns) the black text shows fine.
   Looks like the firmware ignores `z_index` within one draw request and paints the
   rectangle over the text. Fix idea: send the selection rectangle in its own request
   before the rows, or draw the selected label inverted without an overlapping rect.
3. **The firmware's status bar covers the back screen's right ~12 px** (Wi-Fi, sound,
   USB, battery icons at x >= ~148). "DEMO" is cut to "DE", the `n/9` counter is
   hidden, and long hints touch the battery. Keep content inside x < 146 on the back.
4. Minor: amber text on the back (`The token was refused`) shows as mid-gray, since the
   back is grayscale.

## Step 4: firmware check A

Idle:

```json
GET /api/busy/snapshot
{"snapshot":{"type":"NOT_STARTED","busy_bar_settings":{"theme":"","show_work_phase_only":false,"trigger_smart_home":false}},"snapshot_timestamp_ms":0}

GET /api/busy/profiles/busy
{"sort_order":-1,"title":"BUSY","id":"00000000-0000-0000-0000-000000000000","timer_settings":{"type":"INTERVAL","interval_work_ms":1200000,"interval_rest_ms":300000,"interval_work_cycles_count":3,"is_autostart_enabled":false},"busy_bar_settings":{"theme":"busy","show_work_phase_only":false,"trigger_smart_home":true},"profile_timestamp_ms":0}

GET /api/busy/profiles/custom
{"sort_order":-1,"title":"ZEN","id":"00000000-0000-0000-0000-000000000001","timer_settings":{"type":"INFINITE"},"busy_bar_settings":{"theme":"keep_out","show_work_phase_only":true,"trigger_smart_home":true},"profile_timestamp_ms":0}
```

How blocks were started: the CLI has no switch command, but the firmware's
`POST /api/input?key=<busy|custom|apps|off|settings|up|down|ok|back|start>` moves the
mode switch. Moving the switch alone does not start a block; `key=start` after it does.

BUSY block (`key=busy`, then `key=start`):

```json
{"snapshot":{"type":"INTERVAL","card_id":"00000000-0000-0000-0000-000000000000","is_paused":false,"current_interval":0,"current_interval_time_total_ms":1200000,"current_interval_time_left_ms":1200000,"interval_settings":{"type":"INTERVAL","interval_work_ms":1200000,"interval_rest_ms":300000,"interval_work_cycles_count":3,"is_autostart_enabled":false},"busy_bar_settings":{"theme":"busy","show_work_phase_only":false,"trigger_smart_home":true}},"snapshot_timestamp_ms":1794811602598}
```

CUSTOM block (`key=custom` stopped BUSY, then `key=start`):

```json
{"snapshot":{"type":"INFINITE","card_id":"00000000-0000-0000-0000-000000000001","is_paused":false,"busy_bar_settings":{"theme":"keep_out","show_work_phase_only":true,"trigger_smart_home":true}},"snapshot_timestamp_ms":1794811635473}
```

ON CALL (PUT, then read back):

```json
PUT /api/busy/snapshot
{"snapshot":{"type":"SIMPLE","card_id":"00000000-0000-0000-0000-000000000000","time_left_ms":600000,"is_paused":false,"busy_bar_settings":{"theme":"on_call","show_work_phase_only":false,"trigger_smart_home":false}},"snapshot_timestamp_ms":1794811651000}
-> {"result":"OK"}

GET /api/busy/snapshot
{"snapshot":{"type":"SIMPLE","card_id":"00000000-0000-0000-0000-000000000000","is_paused":false,"time_left_ms":600000,"busy_bar_settings":{"theme":"on_call","show_work_phase_only":false,"trigger_smart_home":false}},"snapshot_timestamp_ms":1794811651000}
```

Findings:

- `card_id` equals the profile `id`, so BUSY vs CUSTOM works as the contract says.
  ON CALL is visible only as `busy_bar_settings.theme == "on_call"`.
- **CUSTOM stops the app and blocks drawing exactly like BUSY.** Switching from APPS
  ended the app (`exited: quit`). During both BUSY and CUSTOM, `POST /api/display/draw`
  answers `409 {"error":"Not drawn due to low priority"}`, even at priority 100.
- **Time left is not live.** The snapshot is a record taken at `snapshot_timestamp_ms`:
  `current_interval_time_left_ms` stays 1200000 while the screen counts down. The plugin
  must compute `left = time_left - (now - snapshot_timestamp_ms)` on the Bar's clock.
- **A PUT older than the current snapshot is silently ignored.** It answers
  `200 {"result":"OK"}` but nothing changes when `snapshot_timestamp_ms` is earlier than
  the current snapshot's timestamp (reproduced twice). The app's
  `Date.now() - 1000` is fine in normal use, but a block stopped less than a second
  earlier would make the one-press start a silent no-op. Cheap guard: read the snapshot
  back after the PUT (if the app is still alive, the start did not happen) and show
  "The Bar refused".
- The emulator draws the **BUSY sign for both `keep_out` and `on_call`**
  (`custom-block-front.png`, `on-call-theme-front.png`). The data is right; only the
  emulator's theme art is missing. Check on a real Bar.
- Sending `key=apps` while the switch is already on APPS does not stop a block; only a
  real switch change does (switching to CUSTOM and back stopped it).

## Step 5: firmware check B

No block running, app in demo mode, first entry "> Next: Review PR #31" selected
(selected row text was blank, see bug 2), `press start`:

```json
GET /api/busy/snapshot
{"snapshot":{"type":"SIMPLE","card_id":"00000000-0000-0000-0000-000000000000","is_paused":false,"time_left_ms":1500000,"busy_bar_settings":{"theme":"busy","show_work_phase_only":false,"trigger_smart_home":true}},"snapshot_timestamp_ms":1794811717749}
```

- `card_id` = BUSY profile id, `time_left_ms` = 1500000 (25 min), theme from the BUSY
  profile. The BUSY program took over (`next-block-busy-started.png`, "24:54 LEFT"),
  log: `App io.github.kitiyeung.openclaw exited: quit` within the same second.
- Both profiles read back byte-identical to the idle values above. **Pass.**

## Step 6: firmware check C

`time advance 26m`: the Bar shows a **"Well done!"** animation on both screens
(`after-block-well-done.png`). After 20 s more and another `time advance 5m` it is
still there; it does not return to APPS or start the app. The snapshot still reads
the old SIMPLE record (`time_left_ms: 1500000`, same timestamp), so "finished" must be
computed from the timestamp; `type` does not flip back to `NOT_STARTED`.
`POST /api/display/draw` at priority 50 is accepted (200) on that screen, so drawing is
no longer blocked. The debrief appears only when the user opens the app from APPS,
which confirms the contract's assumption.

## Step 7: live HTTP

Mock: `node tools/mock-listener.mjs --port 18790 --token dev-token` (bundled Node),
`allow-local 18790`, app settings `address=http://<LAN IPv4>:18790 token=dev-token`.

- Debrief loaded: front "2 blocks / 4 held, 1 ask", back with the mock's items
  (`live-mock-front.png`, `live-mock-back.png`). **Pass.**
- Ask selected, `press start`: note `Sent "Merge" to main`; mock console:

  ```
  GET /busybar/v1/debrief
  POST /busybar/v1/answer
    body { id: 'a1', choice: 0 }
  GET /busybar/v1/debrief
  ```

  The refresh 2 s after the action came as specified. **Pass.**
- Wrong token: front `TOKEN?` / "see back", back "The token was refused"
  (`token-error-front.png`, `token-error-back.png`), log
  `unauthorized: HTTP 401`. **Pass.**
- Cleanup: `settings reset`, mock stopped, `allow-local --remove 18790`, app stopped,
  emulator left running.
