# Pairing the Bar and the gateway with a code

Issue #33. Replaces pasting the listener address and token into the Clawback app's settings with a short code
read off the Bar. Manual entry stays as the fallback.

## The flow

1. In Clawback, the user picks **Connect your agents** (a row in demo mode, and the action on the `TOKEN?` and
   `OFFLINE` screens). The back screen shows `pair 4K7 Q9M`, the Bar's own address, and how long the code lasts.
   The front shows only `PAIRING`.
2. The user tells their OpenClaw agent: "pair my Bar, code 4K7 Q9M". The agent calls the plugin's `busybar_pair`
   tool (owner only).
3. The plugin finds the Bar that shows that code, writes its listener address and token into the app's settings,
   and remembers the Bar's address for the focus watcher when `bar.address` isn't configured.
4. The app, which polls its own settings every few seconds while pairing, sees the new address and token, takes the
   code down and loads the debrief. Done: one code connects both directions.

| Demo list, last row | Pairing screen (back) | Front while pairing | Paired, live debrief |
|---|---|---|---|
| ![](screenshots/pairing-row-back.png) | ![](screenshots/pairing-code-back.png) | ![](screenshots/pairing-front.png) | ![](screenshots/paired-live-back.png) |

On the pairing screen, Start makes a new code and Back returns to the demo. A code that runs out is replaced by
itself. On the `TOKEN?` and `OFFLINE` screens, Back starts pairing again (OK retries the listener); Back on that
pairing screen quits the app, and its hint says `Back: quit`.

The app takes any code left on the Bar down when it starts, and takes the code down at once if the back is switched
to public while it shows. It remembers the address it trusts for the token (a fingerprint, never the token): if the
settings later point the same token at another address, it sends nothing and shows `PAIR?` on the front and
`New address` with the new host on the back: OK there trusts it, Back pairs again. A new token is trusted on first
use.

## Plugin side

- Tool `busybar_pair` with `code` and an optional `bar` address. Owner only, like the token in `busybar_status`.
  OpenClaw asks the user to approve each call first (a `before_tool_call` approval), because a Bar found on the
  network receives the token.
- Each pairing writes a fresh listener token (unless `listen.token` is set) and the old one stops working, so a token
  the previous Bar or app held is no longer valid.
- Config `listen.publicUrl`: the address the Bar should call when it reaches the listener through a relay or a
  reverse proxy. Empty (the default) means the plugin works it out per Bar.
- The Bar address pairing finds is kept in OpenClaw's plugin state (key `bar-address`) and watched from then on,
  also after a restart. A configured `bar.address` always wins and is never overwritten.
- `busybar_status` says "Not paired" and how to pair while there is no Bar.

## Why it works anywhere

Only one direction has to work: the gateway must reach the Bar's HTTP API, which it already needs to watch the focus
timer. The Bar never has to find the gateway. A JS app can't listen, browse mDNS or open a socket, so asking the Bar
to find the gateway would need a cloud rendezvous, which we don't want.

- **Finding the Bar.** The plugin tries an address the user gave and the configured `bar.address`; only if neither
  shows the code does it ask the gateway's network with one mDNS question (see the hardening below). Every Bar announces its web API as an `_http._tcp`
  service named `busybar-<mac>` (firmware `web_server.c`). The question is sent from a random port, so nothing has to
  bind 5353. When discovery can't see the Bar (another subnet, a VPN, a container, a cloud host), the user gives the
  address shown under the code.
- **Telling the Bar where to call.** The plugin connects to the Bar and uses the local address of that connection:
  by construction an address of the gateway that is on a route to the Bar. A fixed `listen.host` wins over that, and
  `listen.publicUrl` wins over both, for a relay or a reverse proxy in front of the listener.
- **Nothing is assumed** about the OS, the host, or the network. LAN, VPN, Docker and relays are all the same three
  rules above.

## Wire details (checked in firmware source)

| Step | Who | Request |
|---|---|---|
| Publish the code | App | `POST /api/storage/write?path=/ext/data/pair.json` with `{"v":1,"code":"4K7Q9M","expires_ms":<Bar clock>}`. JS apps may only write their own folder; the firmware maps `/ext/data` to `/ext/apps_data/js_apps/<app id>` (`js_app_common.h`). |
| Show the Bar's address | App | `GET /api/wifi/status`, `ip_config.address`. |
| Read the code back | Plugin | `GET /api/storage/read?path=/ext/apps_data/js_apps/io.github.kitiyeung.clawback/pair.json`, then `GET /api/time` to judge expiry on the Bar's clock. |
| Write the link | Plugin | `GET` then `PUT /api/apps/settings?app_id=io.github.kitiyeung.clawback`: the whole document with `address`, `token` and `demo: false` changed. The firmware wants every field and the same `version`, so the plugin keeps the rest as it found it. |
| Notice it | App | `GET /api/apps/settings?app_id=...` every few seconds while pairing (apps may read, not write, their settings). |
| Take the code down | App | `DELETE /api/storage/remove?path=/ext/data/pair.json` once paired, on leaving the pairing screen, and before making a new code. |

A locked Bar API (`X-API-Token`) needs `bar.token` in the plugin's config, and the token is only sent to an address the user named (given or configured), never to a Bar found by mDNS, since anyone on the network can answer mDNS. The plugin says so when the Bar answers
401.

## The code

- 6 characters from `23456789ABCDEFGHJKMNPQRSTUVWXYZ` (no 0, 1, I, L or O), shown as two groups of three. About
  30 bits; case, spaces and dashes don't matter when typed.
- Lasts 10 minutes on the Bar's clock. The app makes a new one after that, or on Start.

## Trust and threat model

The Bar's HTTP API is the trust boundary, as it is for the Bar itself. Anyone who can reach an unlocked Bar API can
already change any app's settings, so the code does not add a secret against them, and the app does not pretend it
does. What the code does add:

- **Consent and the right Bar.** Nothing is written to a Bar unless it is showing the code the user said, so an
  agent can't pair a Bar the user isn't looking at, and with several Bars on a network the right one gets the token.
- **Short-lived.** Ten minutes, deleted once used.

Hardening (from the security review of part 1):

- **The code is only drawn on a private back screen.** Whoever reads it first could pair a gateway of their own, so
  with both screens public the app explains how to switch the back to private instead of showing a code.
- **The Bar's API token only goes to the configured `bar.address`.** Never to an address from the chat or from mDNS.
- **Addresses from the chat must be on a local network** (private, link-local, loopback, CGNAT for VPNs such as
  Tailscale, IPv6 ULA, `.local` and similar names). A Bar elsewhere has to be set as `bar.address` first, so a
  message can't send the listener token to a server on the internet.
- **mDNS answers are candidates, not trust.** A named address wins. Otherwise every Bar discovery finds is asked,
  and if more than one shows the code, pairing stops and asks for the address.
- **`busybar_pair` is owner only** (`senderIsOwner === true`), like the token in `busybar_status`.

What stays true: the listener token lives in the Bar's app settings, so it is only as safe as the Bar's HTTP API.
On a network you share, lock the Bar's API (Bar web page, Network, HTTP API) and set `bar.token`; pairing still works.

## What stays the same

- Settings fields `address`, `token`, `screens` and `demo` keep their ids. No field is added.
- Typing the address and token on the Bar's settings page still works; `busybar_status` still shows them to the
  owner.
- With no address set, the app still opens straight into demo mode (catalog moderators try it without OpenClaw).
