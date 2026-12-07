# Emulator checks: Clawback 0.2.0

Run on 2026-11-30 in BUSY Bar Emulator (busy-app/busybar-emulator `main`, headless server
`packages/server/index.mjs`) on firmware **1.4.1** (`28c175b3`, API 27.15.0) and spot-checked on
**1.3.1** (`8edd2da4`, API 27.14.0). The app was built with `npm run build`, installed with
`busy-cli app install --addr 127.0.0.1:<port>` and started with `busy-cli app run`. Keys were sent with
`POST /api/input?key=up|down|ok|back|start|custom|apps`, settings were written with
`PUT /api/apps/settings?app_id=io.github.kitiyeung.clawback`, time was skipped with `POST /_emu/time?pass=<ms>`,
screens were read from `GET /api/screen?display=0|1` and saved 8x scaled. Screenshots: `docs/screenshots/v0.2/`.

The emulator has no speaker, but its log names every sound the firmware plays (`system Audio: <file>, <length>`).

## Summary

| Feature | Firmware | Result |
|---|---|---|
| Focus now row, length picker (OK) | 1.4.1, 1.3.1 | Pass |
| Start on Focus now / a suggestion starts BUSY for the chosen length | 1.4.1, 1.3.1 | Pass: SIMPLE block, BUSY card, profile unchanged |
| Last length remembered (localStorage) | 1.4.1, 1.3.1 | Pass, kept across relaunches and the firmware switch |
| "Nothing waiting" screen with Focus now as the action | 1.4.1 | Pass |
| Chime on a new ask (stock `calendar_event_starts.snd`) | 1.4.1, 1.3.1 | Pass: one play per new ask, none on the first load |
| Front ledger pages (blocks/held, focus time) | 1.4.1 | Pass |
| Character bob, blink, sleep after 5 min, wake on key | 1.4.1 | Pass |
| Characters crab / octopus / robot (setting) | 1.4.1 | Pass |
| Public back: counts only | 1.4.1 | Pass |
| Offline: Start still focuses, OK retries | 1.4.1 | Pass |
| Short Back redraw (1.3.1 clears the screen) | 1.3.1 | Pass |
| Heap peak | 1.4.1, 1.3.1 | 47.1 to 51.6 KiB of 128 (runs of 1 to 12 minutes) |

Two bugs were found by these runs and fixed before the commit that adds this file:

1. **Demo: skipping the suggested block failed.** The demo source's `dismiss` only looked at items, so Back on
   "Next: Review PR #31" said "Not skipped. Try again." (it used to be hidden because the old code ignored the
   answer). Fixed in `demoSource()`, with a unit test.
2. **Dismissing the last item above Focus now left the selection on Focus now**, where the next Back quits, so a
   run of Backs quit the app with an ask still waiting. The selection now stays among the remaining entries.

## Steps and results

Demo mode (empty address), back private, sound on, character crab, unless said otherwise.

1. **Launch.** Front `3 blocks` / `21 held, 2 asks` (amber), crab with lit yellow eyes
   (`01-start-front.png`). Back: header `25m focus: 6 held, 2 asks`, `DEMO 1/10`, first row
   `> Next: Review PR #31`, detail `25 min, suggested by main`, hints `Start: focus  OK: length  Back: skip`
   (`01-start-back.png`).
2. **Ledger pages.** About 6 s later the front shows `1h 15m` / `focus, 2 asks`
   (`02-front-focus-page-front.png`), then back to blocks; the crab moves 1 px every 3 s and blinks every 9 s.
3. **OK on the suggestion.** Detail becomes `45 min, suggested by main` (`03-next-45min-back.png`). An agent's own
   length (for example 30) joins the 15/25/45/60/90 cycle (unit test).
4. **Late ask, chime.** 20 s after launch the demo adds `? home: Order more coffee beans?...` at the top; the
   header and front say 3 asks (`04-new-ask-*.png`) and the log shows
   `system Audio: /ext/apps_assets/shared/sounds/calendar_event_starts.snd, 1.5 s` exactly once.
5. **Focus now row.** Down to the end: `> Focus now: 25 min`, detail `Start a focus block on the Bar` /
   `25 min, with your BUSY look`, hints `... Back: quit`. OK twice: 60 min (`06-focus-row-60-back.png`).
6. **Start on Focus now.** At 90 min: the app exited (`exited: quit`), the BUSY program shows `1:29:57 LEFT`
   (`07-focus-now-started-front.png`), `GET /api/busy/snapshot` gives `type SIMPLE`, `time_left_ms 5400000`,
   `card_id` of the BUSY profile, theme `busy`; `GET /api/busy/profiles/busy` unchanged.
   Stopped by moving the switch to CUSTOM and back to APPS.
7. **Relaunch.** Focus now defaults to the last length started (90, later 45): localStorage works on both
   firmwares (the first launch logs an info line that the store file does not exist yet).
8. **Skip and answer.** Back on the suggestion: `Skipped. Focus now is last.`; OK on the ask selects
   `Tomorrow`; Start: `Sent "Tomorrow" to main`, the row goes, header `1 ask` (`11-ask-sent-back.png`).
9. **Nothing waiting.** Back on every remaining row: `Nothing waiting. Good work.` /
   `Today: 3 blocks, 1h 15m` with `> Focus now: 45 min` below as the one row (`12-nothing-waiting-back.png`).
   One more Back quits.
10. **Public back, robot.** Settings `screens=both_public`, `character=robot`: rows read
    `> Next focus block`, `? Question from main`, `- Held from main`; detail
    `Details hidden: this screen is public` (`13-public-back-robot-*.png`). No agent text, choice or title.
11. **Sleep.** `POST /_emu/time?pass=310000` twice (the first pass delivered the late ask, which wakes the
    character, as intended): eyes shut, no bob (`14-asleep-front.png`). OK: eyes open, ticks resume.
12. **Offline, octopus.** Address `http://127.0.0.1:9` (refused by the emulator, as a dead listener would be):
    front `OFFLINE` / `see back` with the octopus, back `Can't reach the plugin` and hint
    `Start: focus 45 min   OK: retry now` (`16-offline-octopus-*.png`). Log: `offline: socket error`.
13. **1.3.1 spot check.** Same build: skip, note and the full redraw after a short Back
    (`131-after-back-back.png`); late ask chime; Focus now row (`131-focus-row-back.png`); Start gave a SIMPLE
    45-minute block on the BUSY card. Heap peak 51.1 KiB.

## Still to check on a real BUSY Bar

- How loud and how long `calendar_event_starts.snd` feels on the real speaker (1.5 s file, most energy in the
  first 0.5 s). The sound is chosen in one place (`CHIME` in `src/main.ts`, called from `onNewAsk()`).
- That the 1 px bob and the 200 ms blink look smooth at the Bar's real draw rate.
- The `DEMO` label and the `n/N` counter now sit at x 118 and 142 to stay clear of the status icons; confirm on
  the device that the counter is fully visible.
