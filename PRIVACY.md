# Privacy

Clawback is two pieces of open-source software that you run yourself: a BUSY Bar
app and an OpenClaw plugin. Nobody behind this project runs a server, and neither
piece sends anything to us or to any third party.

## The BUSY Bar app

- **Demo mode** makes no network requests, except to the Bar itself when you start
  a focus block.
- **Connected**, the app talks only to the listener address in its settings (your
  own OpenClaw plugin, typed in by you or written there when you pair). It fetches the debrief and sends back which
  item you answered or dismissed (an id and a choice number). It sends nothing
  about the Bar, its screens or your other apps.
- The listener token is stored in the Bar's app settings as a sensitive field.
- Screen roles: private text (what agents wrote, answer choices, block titles) is
  only drawn on a screen you set as private. The front screen always shows counts
  only.

## The OpenClaw plugin

- Reads the Bar's focus state (timer, profile, theme) from the Bar's own local API.
- Keeps held messages, open questions, rules and daily counts in OpenClaw's plugin
  state on your gateway machine (OpenClaw's own database, included in its backups). Messages already sent and
  debrief notes are cleared when the day changes. Messages not yet sent stay until
  they go out or you dismiss them; open questions stay until answered or dismissed
  (at most 20; a new one is refused while 20 are open). Nothing else expires by age.
- Held messages go out only through the channels your agents were already using.
- Sends no analytics or telemetry anywhere.

## Contact

Open an issue at https://github.com/kitiyeung/clawback/issues.
