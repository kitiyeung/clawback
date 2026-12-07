# AGENTS.md

## Read the official agent docs first

Before installing, building or guessing, read the vendors' own instructions for agents:

- BUSY Bar Emulator, for agents: https://go.busy.app/agents (install, start, `dev`/`screenshot`/`logs` loop, publishing). Install scripts: `install-macos.sh` and `install-windows.ps1` in https://github.com/busy-app/busybar-emulator/releases/latest. How it differs from a real Bar: https://github.com/busy-app/busybar-emulator/blob/main/public-docs/differences.md
- JS apps on a real Bar: https://github.com/busy-app/busybar-firmware/blob/dev/applications_js/AGENTS.md and the JS docs at https://go.busy.app/js-apps
- Catalog submission rules: https://github.com/busy-app/busy-apps-catalog/blob/main/CONTRIBUTING.md and its AGENTS.md
- OpenClaw plugins: `docs/plugins/` in https://github.com/openclaw/openclaw (start with `building-plugins.md`)

The emulator's docs reserve some steps for the human: trusting a folder, GitHub sign-in, the licence, AI-usage declaration, push, PR and the catalog checklist. Ask; never tick them yourself.

## Packages

Two independent packages; read the one you are working in.

- `bar-app/AGENTS.md`: the official BUSY Bar rules (JerryScript runtime, lifecycle, memory, display priority). Follow them.
- `openclaw-plugin/`: OpenClaw plugin. SDK docs live in the OpenClaw repo under `docs/plugins/` (start with `building-plugins.md`, `manifest.md`, `architecture-internals/gateway-routes.md`).

Rules for this repo:

- Never draw at a priority that overrides a BUSY/CUSTOM focus session (firmware uses 90; apps default to 50).
- Private text must never be drawn on a screen configured as public.
- Keep `bar-app/` buildable on its own: its own lock file, no imports from outside the folder.
- Platform neutral: never hardcode a host, OS, IP or network (no assumptions about where the gateway or emulator runs). Everything location-specific is a setting.
- Timer handles on the Bar start at 0: test them with `!== null`, never `if (timer)`, or a timer outlives quit (#57).
- English only in code, docs and commits.
- Run `npm run typecheck` (and `npm run build` in `bar-app/`) in each package you touched before finishing.
