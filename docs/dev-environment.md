# Dev environment

Everything runs without a BUSY Bar, using the official emulator.

AI agents: follow BUSY's own instructions at https://go.busy.app/agents first
(install scripts, the `dev`/`screenshot`/`logs` loop, what to ask the human).
The list of vendor docs is in the root `AGENTS.md`.

## 1. Tools

| Tool | Version | Why |
|---|---|---|
| Node | 24.x (`bar-app/.nvmrc`), and 24.22.1+ for the plugin | Both packages. Same Node 24 install covers both. |
| npm | bundled with Node | Lock files are npm. Don't use yarn/bun (catalog rejects them). |
| BUSY Bar Emulator | 0.1.0-beta.5 (firmware 1.3.1) | Runs the real firmware in WASM. Has its own Node, `busy-cli` and `gh` inside. |
| OpenClaw | 2026.11.4+ | Gateway that loads the plugin. |
| git, GitHub CLI | any | Repo and issues. |

### Where the emulator runs

Checked 2026-11-16 against the GitHub release
[v0.1.0-beta.5](https://github.com/busy-app/busybar-emulator/releases/tag/v0.1.0-beta.5):

| Option | What | Notes |
|---|---|---|
| Windows x64 | `busybar-emulator-win-x64-setup.exe` (about 250 MB) | Listed in the release and in `SHA256SUMS`, but not linked from every BUSY page. Unsigned, so SmartScreen warns once: More info, then Run anyway. |
| macOS | `busybar-emulator-mac-arm64.dmg` (or `-mac-x64.dmg` on Intel) | macOS 13.5+. Signed and notarised. |
| Any OS with Node 22+ (Linux too) | Run from source: clone `busy-app/busybar-emulator`, `npm ci`, `node packages/server/index.mjs`, open http://127.0.0.1:8640/emulator | Runs in your browser instead of the desktop app, so desktop-only extras (Publish wizard, recording) may be missing. The firmware WASM ships in the repo. Pass `--allow-local <port>` to the server. Not tried yet. |

Where the gateway runs doesn't matter (Pi, Mac, Linux box, VPS). The Bar app only
needs a gateway base URL it can reach, set in the app's settings:

- Gateway on another machine (LAN, or a Tailscale/VPN address): the emulator
  reaches it directly.
- Gateway on the same computer as the emulator: run
  `busy-emulator allow-local <gateway port>` first.
- A real Bar can't join a VPN like Tailscale, so it needs an address on its own
  network (LAN) or a public HTTPS relay. Either way the gateway must listen
  beyond loopback.

Direct links always point at the latest release:
`https://github.com/busy-app/busybar-emulator/releases/latest/download/<file>`.

Emulator CLI path:

- macOS: `~/.busy-emulator/bin/busy-emulator`
- Windows: `%LOCALAPPDATA%\busy-emulator\bin\busy-emulator.exe`

## 2. Bar app

```sh
cd bar-app
npm ci
npm run typecheck
busy-emulator trust bar-app      # once per clone: the emulator asks you to trust folders it didn't create
busy-emulator dev bar-app        # build, install and run on every save (from repo root)
busy-emulator screenshot --scale 8
busy-emulator logs --since-run
busy-emulator press start        # or: ok, back; wheel via the window
busy-emulator time advance 25m   # fast-forward a BUSY session
```

On a real Bar later: `npm run build && npm run app:install && npm run app:run`
(USB, the Bar answers on `10.0.4.20`).

Emulator gotcha: an app's `fetch` to your own computer (localhost, LAN IP,
Tailscale) is blocked unless you allow the port while the emulator runs:

```sh
busy-emulator allow-local 18789   # use your gateway's port
```

A real Bar reaches your computer over the LAN like any other device, so the
gateway must listen on the LAN (or sit behind a relay). See `docs/contract.md`.

## 3. OpenClaw plugin

```sh
cd openclaw-plugin
npm ci
npm run typecheck
npm run build
openclaw plugins install --link ./openclaw-plugin    # from repo root, dev install
openclaw plugins inspect busybar --runtime --json
curl http://127.0.0.1:<gateway-port>/busybar/health   # {"ok":true,"plugin":"busybar"}
```

Package-shaped proof before publishing:

```sh
npm pack --pack-destination /tmp
openclaw plugins install npm-pack:/tmp/kitiyeung-openclaw-clawback-<ver>.tgz --force
```


## 4. Catalog checks

```sh
git clone https://github.com/busy-app/busy-apps-catalog
cd busy-apps-catalog
python -m pip install -r tools/requirements.txt   # Python 3.13+
python -m tools.validate_manifest applications/io.github.kitiyeung.clawback/manifest.yml
```

The emulator's **Publish** flow also runs these checks and writes the catalog
manifest into `bar-app/submission/` (git-ignored).

## 5. CI

`.github/workflows/ci.yml` typechecks both packages and runs `busy-cli build`
for the Bar app on every push and PR.
