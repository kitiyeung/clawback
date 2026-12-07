# ADR 0001: A thin client for the Bar's own API instead of busy-lib

Status: accepted (2026-11-24). Issue: #35.

## Context

The Bar app's heap peaked at 122.4 of 128 KiB in a 50-minute emulator run in demo
mode; short runs peak at 83 to 85 KiB (docs/emulator-checks.md). Demo mode keeps a
fixed, small debrief and polls every 10 minutes, so the app's own data does not grow.
What does run often is drawing: every wheel turn, note and Back sends
`POST /api/display/draw`.

The template's client, `@busy-app/busy-lib`, wraps the whole Bar API through
openapi-fetch. In our build it was 28 KB of the 41 KB of script, and JerryScript keeps
parsed code in the same 128 KiB heap. Each call also creates a `Request`, an
`AbortController`, a timeout timer and runs a middleware chain (plus a version probe on
first use). We use six endpoints.

## Decision

Replace `shared/device.ts` with a small client for the six endpoints we use
(`display/draw` POST and DELETE, `busy/profiles/{slot}`, `busy/snapshot` GET and PUT,
`apps/settings`). One `fetch` per call, the body is always read, errors reject with
the status. Drop `@busy-app/busy-lib` from the app's dependencies. Keep the default
`heap_size_kib`, as the template's AGENTS.md asks.

The screen differ also serialises each element once per frame and keeps those strings
as "what was shown", instead of serialising twice and rebuilding the map.

## Consequences

- Script shipped: 41 KB to 14 KB (package 12.9 KB to 6.2 KB).
- Measured 2026-11-24 in BUSY Bar Emulator 0.1.0-beta.7, firmware 1.4.1, demo mode, keys
  sent every 2 s for 15 minutes ("heap peak" on the app's exit line in `busy-emulator logs`):

  | Run | main (busy-lib) | this change |
  |---|---|---|
  | up/down/OK/Back, app relaunched when the list empties | 85.6 KiB | 39.8 KiB |
  | up/down/OK, one continuous session | 83.1 KiB | 37.4 KiB |

  The earlier 122.4 KiB peak (firmware 1.3.1) did not reproduce on 1.4.1: main stays flat
  at 83 to 86 KiB, so it was most likely late collection rather than a leak. Either way the
  app now has about 90 KiB of headroom.
- The Bar's `fetch` rejects `headers: undefined` ("Headers is not an object"); requests
  without a body omit the key.
- We no longer get busy-lib's API-version header (`X-API-Sem-Ver`) or its 405 retry.
  The endpoints we call are stable in api_version 27.14.0 and answered the same
  plain requests in the emulator checks. If a later firmware needs the header, add it
  in `call()`.
- No built-in request timeout. The firmware's own fetch timeout applies
  ("Inactivity timeout"), and the screen folds requests so at most one draw is in flight.
- Not adding the layout helpers (`row`, `column`, `render`) later without weighing their
  cost again; the views build display elements directly.
