# Contributing to Clawback

Thanks for helping. Issues and pull requests are welcome: bug reports, fixes, new presets, docs,
and tests on a real BUSY Bar (the app is mostly tested on the BUSY Bar Emulator).

This repository is the source of truth for Clawback. Develop here: fork it, branch, and open a pull
request against `main`.

## Layout

- `bar-app/`: the BUSY Bar app (the BUSY Apps Catalog builds it from this folder alone, from its own lock file).
- `openclaw-plugin/`: the OpenClaw plugin (id `busybar`), published on ClawHub as `@kitiyeung/openclaw-clawback`.
- `tools/`: mocks and dev tools, including `tools/emu/` to run a headless BUSY Bar Emulator.

## Build and test

```sh
cd bar-app && npm ci && npm run typecheck && npm test && npm run build
cd openclaw-plugin && npm ci --ignore-scripts && npm run typecheck && npm run test:coverage
```

The plugin needs Node 24.22.1 or later. CI runs the same checks on every pull request; keep it green.
For screen changes, try the app in the [BUSY Bar Emulator](https://github.com/busy-app/busybar-emulator)
and add a screenshot to the pull request.

## Rules for every change

- Never draw over a BUSY or CUSTOM focus session, and never change the user's BUSY profile.
- Private text never appears on a screen set as public. The public screen shows counts and state only.
- Platform neutral: never hardcode a host, OS, IP or network. Anything location-specific is a setting.
- Keep `bar-app/` buildable on its own: its own lock file, no imports from outside the folder.
- English only in code, docs and commits.
- Follow the official BUSY Bar JS app rules: <https://github.com/busy-app/busybar-firmware/blob/dev/applications_js/AGENTS.md>.

## Releases

Maintainers publish. A Bar app release is a catalog pull request with a higher `version` in
`bar-app/src/appmeta/manifest.json`. A plugin release bumps `openclaw-plugin/package.json`, publishes on
ClawHub and adds a GitHub release with the packed plugin.

By contributing you agree that your contribution is licensed under the [MIT License](LICENSE).
