# Plugin test plan

Tests for `openclaw-plugin/` (issue #19). They use Node's own test runner, with no
extra dependencies, and run in CI with a coverage gate.

```sh
cd openclaw-plugin
npm test                 # all tests
npm run test:coverage    # with coverage; fails under 90% lines, 85% branches, 90% functions
```

## Layers

| Layer | Files | What it fakes |
|---|---|---|
| Unit | `policy`, `rules`, `config`, `setup`, `store`, `bar` (interpret) | Nothing; pure functions, fake network interfaces, and `Date` via `mock.timers` |
| HTTP contract | `listener`, `bar` (client) | Stub handlers; a fake Bar HTTP server on loopback |
| Plugin flow | `plugin`, `flow` | A fake OpenClaw API and a fake Bar, real listener and store on a temp folder |

Everything binds to `127.0.0.1` on port 0, so tests run anywhere and in parallel.

## What is covered

**Focus rules** (`test/policy.test.ts`)
- Each Bar state maps to its preset (BUSY and ON CALL Deep work, CUSTOM Urgent only), and each slot follows its own setting.
- Free and unknown never hold. A slot set to `off` holds nothing.
- Deep work holds everything outside the allow list, even urgent words and urgent recipients.
- Allow list: channels and recipients break through in every preset, case and spaces ignored, recipients matched exactly or after a `channel:` prefix (no partial matches).
- Urgent only: urgent recipients and keywords (defaults or configured) break through; an empty keyword list lets nothing through on words.

**Bar watcher maths** (`test/bar.test.ts`)
- Time left counts down from `snapshot_timestamp_ms`, rounds to the second, and the block is over at exactly zero. A timestamp ahead of the clock never adds time; a missing one means "as of now".
- Paused SIMPLE and INTERVAL blocks don't count down. INFINITE has no end.
- INTERVAL with autostart counts the whole remaining run from any interval; without autostart, only the current one.
- `card_id` tells BUSY from CUSTOM; unknown ids and missing profiles count as BUSY. The `on_call` theme wins and ends with the block.
- The client sends `X-API-Token`, caches profiles, counts time on the Bar's clock (`/api/time`), survives a broken clock or missing profiles, and throws on a snapshot error so the watcher goes unknown.

**Contract handlers** (`test/listener.test.ts`, against [contract.md](contract.md))
- Health needs no token; paths outside `/busybar/v1/` are 404.
- Every other path needs `Authorization: Bearer <token>`: missing, wrong, shorter, longer, `Basic` and bare tokens are 401 and no handler runs.
- Debrief, answer, dismiss and next pass their ids; unknown ids are 404; bad JSON, non-objects, missing ids and non-numeric choices are 400; bodies over 2 KB (declared or chunked) are 400; wrong methods are 404; a throwing handler is 500 and logged.
- Answers are JSON, `no-store`, and close the connection (the Bar speaks HTTP/1.0).

**Store and expiry** (`test/store.test.ts`)
- The debrief document's shape, ordering (asks first, newest first, with up to 10 slots kept for held items), the 20-item limit and every length limit, in printable ASCII.
- At most 100 undelivered held messages: the store reports itself full and never drops one to make room (sent messages and notes go first). At most 20 open asks: a 21st is refused (`429` over HTTP, a plain answer from `busybar_ask`), never an old one dropped; ids stay unique across kinds and after a restart.
- `plugin.test.ts`: 101 messages in one block hold the first 100, let the 101st through with a warning, and release all 100 at the end.
- A new day resets the ledger and drops what was already sent, keeping unsent messages, asks and the suggestion. A block across midnight counts on the day it ends.
- Blocks count held messages and asks only while running; ending twice counts once; focus minutes add up.
- Answer, dismiss and accept-next only act on known ids and valid choices; an accepted title names the next block once.
- State survives a restart (OpenClaw's plugin state, faked in `test/fake-host.ts`), missing or corrupt state starts empty, state from yesterday loads with the day rolled over, and an old `state.json` and `bar-address` file move into plugin state once.
- At most 3 open asks per session; a Bar answer reaches the agent marked as information, not an approval.

**Plugin flow** (`test/plugin.test.ts`, `test/flow.test.ts`)
- BUSY, CUSTOM and ON CALL end to end, including the focus context in the prompt and `busybar_status`.
- A Bar that drops out mid-block holds nothing while unknown and doesn't end or split the block.
- Release hands each held message to OpenClaw's durable delivery (faked in `test/fake-host.ts`) and keeps thread and reply ids; a message OpenClaw did not take stays in the debrief and is tried again; a send OpenClaw took and then failed is its queue's to retry; debrief notes are never sent.
- `busybar_pair` and `busybar_rules add` ask for OpenClaw's approval; `busybar_rotate` replaces a token and the old one stops working at once; a config token under 16 characters is ignored.
- An answer goes back to the asking session as a system event with a heartbeat; an ask with no session still clears.
- `releaseOnEnd` and `focusContext` switched off; no Bar address; the token shown only to the owner; a generated token and held messages survive a restart.

**Fixes from the real-gateway run** (`test/realgw.test.ts`, see [real-gateway-run.md](real-gateway-run.md))
- The owner's own question gets its reply during focus; a reply to someone else, another session's message and a later turn stay held; `engagedMinutes: 0` holds replies too (#65).
- OpenClaw's "couldn't deliver a reply" notice is never kept or sent after the block (#65).
- Held messages and retries go out oldest first (#66).
- An answer runs the asking session right away with `runHeartbeatOnce`; a skipped or failed run, or a host without it, falls back to the event wake (#67).

**Break-through rules** (`test/rules.test.ts`)
- Rules match by recipient (exact or after a `channel:` prefix), channel, agent or keyword, case and spaces ignored; empty values match nothing.
- Allow rules break through in every focus mode, urgent rules and keyword packs only in Urgent only, nothing while free.
- The store adds a rule once, removes by id, keeps at most 50, and reloads them after a restart.

**First-run setup** (`test/setup.test.ts`)
- Candidate listener addresses: every non-internal IPv4 address labelled by interface; a configured host or loopback is the only one.
- The owner's paste block with the token and the exact `busy-emulator allow-local <port>` command.
- Config warnings: missing scheme fixed, bad address dropped, short token, loopback listener, unknown time zone; Bar errors explained (locked, not a Bar, unreachable).

**Also in the plugin flow**: auto-reply (off by default; once per sender per block in place of the held reply; never in groups, while free or to `except` senders; title only with `revealTitle`), `busybar_rules` end to end (owner only, status, persistence), the human page at `/`, the non-owner status hint, a listener port in use, failed sends retried while free, and restarts mid-block and after a block ended.

## Not covered here

- The real firmware and emulator: see [emulator-checks.md](emulator-checks.md).
- A real OpenClaw gateway (issue #15, moved to v1.1).
- The Bar app (`bar-app/`), which CI typechecks and builds.
