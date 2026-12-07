# Clawback design

Nov 30, 2026. The visual and interaction design of the Bar app: what each screen shows, how it moves and sounds, and
why. It applies BUSY's own design guidelines (the "Design guidelines" section of
[busybar-firmware applications_js/AGENTS.md](https://github.com/busy-app/busybar-firmware/blob/dev/applications_js/AGENTS.md))
to Clawback's job: the moment between focus blocks.

## Principles

1. **Glance first.** From the side of the desk, one look tells you whether anything waits for you. The key value is
   the largest thing on the front; details live on the back.
2. **Calm by default, lively on purpose.** Things that stay on screen move slowly. One-shot moments (an answer sent,
   the list cleared) are allowed to be bold, and then the screen settles.
3. **Public front, private back.** The front faces the room and only ever shows counts. Private text (what agents
   said, ask choices, block titles) only goes on a back screen set to private. Nothing here changes that rule.
4. **Never fight focus.** The app draws at priority 50, never during BUSY (the firmware stops it anyway), and makes
   no sound or LED blink unless something waits for you.
5. **Every press shows.** Each button and wheel step changes something visible, and every waiting screen says which
   button to press.

## The character: Pinch

Clawback's agents are represented by Pinch, a small crab who holds things for you while you focus and hands them
back after. A crab fits the name, reads at 16 px, and its claws give it body language without a face.

- 16x16, three tones of the app's red (`#FF9A6B`, `#E8453C`, `#93221C`) with light from the top right, eyes on
  stalks. White eyes, amber when something waits.
- Packaged as `.anim` files, so the firmware plays every frame itself. The app sends one element and the animation
  runs smoothly at 8 fps without a single extra request or any heap.
- One file per screen: `pinch.anim` (colour, front) and `pinch_back.anim` (the same frames at 2x in 16 grays).

| Section | Loops | When | Motion |
| --- | --- | --- | --- |
| `idle` | yes | Nothing waits | 4 s loop: still, one blink, a claw tick on each side |
| `alert` | yes | An ask waits | Claws raised in turn, amber eyes, 2 s loop |
| `snip` | once | An answer or dismiss went through | Both claws snap twice |
| `cheer` | once | The last item was handled | A hop with claws up and a sparkle |
| `sleep` | yes | Offline or waiting for the plugin | Eyes shut, a soft blue z drifts up |

A one-shot replaces the loop for exactly its length (`SHOT_MS` in `art.ts`: `snip` 1 s, `cheer` 1.25 s), and then the
app puts the mood's loop back. `await_previous_end` can't chain them: a looping section never ends, so whatever waits
for it never starts.

### Other characters

The `character` setting picks who stands in for your agents. Each one has the same five sections, timed alike, so the
views treat them all the same (`bar-app/src/lib/characters.ts`).

| Setting | Files | Look |
| --- | --- | --- |
| `crab` (default) | `pinch.anim`, `pinch_back.anim` | Pinch, above |
| `octopus` | `octopus.anim`, `octopus_back.anim` | Violet (`#D2A8FF`, `#A15CE8`, `#5E2A9E`), legs that sway in `idle`, an arm raised in turn in `alert`, legs curled in `snip`, both arms up in `cheer` |
| `robot` | `robot.anim`, `robot_back.anim` | Teal (`#8CF0F0`, `#36C2C2`, `#1A6E6E`), an amber antenna light that blinks in `idle`, arms raised in turn and an open mouth in `alert`, a squint in `snip`, a light left off in `sleep` |

A new character is a palette and frame functions in `sprites.py`, one line in `build.py`'s list, and one entry in
`characters.ts` and the settings.

## Front screen (72x16, colour, public)

Pinch on the left (x 0-15), two lines of text from x 19. Two lines at most; `bold` for the key value on the first
line, `small` for the second. Status colour goes on one element only.

| State | Pinch | Line 1 (bold) | Line 2 (small) |
| --- | --- | --- | --- |
| Asks waiting | `alert` | `2 asks` in amber | `6 held, 3 blocks` |
| Held only | `idle` | `6 held` | `3 blocks today` |
| All clear | `idle` (after `cheer`) | `All clear` | `3 blocks, 75 min` |
| Loading | `idle` | `-- held` | `--` (placeholders in place, nothing jumps) |
| Offline / token refused | `sleep` | `Offline` / `Token?` in amber | `See back` |

## Back screen (160x80, 16 grays, private by default)

The back shows one item at a time as a card, read from a distance in the `large` font, and the wheel flips through
them. The firmware's status icons (Wi-Fi, sound, USB, battery) take the whole right column, so nothing goes past
x 146 on any row.

```
 AFTER 25 MIN FOCUS                  2/9  |  <- caption, small caps, gray; position in the list
 [?] main   TELEGRAM, 3 MIN AGO           |  <- icon + agent (bold) + where and when (small caps)
 Ship v1 to the catalog                   |  <- the text, large, two lines; the second scrolls if long
 today?                                   |
 ( Yes )  Tomorrow   No                   |  <- choices for an ask; outlined pill = selected
 OK CHANGE  START SEND  BACK DISMISS          <- hint: key in white, action in gray
```

- **Icons** (10x9, three grays, light from the top right): a speech bubble with `?` for an ask, an envelope for a
  held message, a clock for a suggested block, a check for all clear.
- **Scrollbar** at x 144-145, just left of the status column (`|` above): it moves on every wheel step, so the wheel always
  answers, even at the end of the list.
- **Choices** are pills. The selected one gets a 1 px outline and white text; the others are gray text. No filled
  backgrounds under text: the firmware does not honour `z_index` inside one draw, so a fill could cover its label.
- **Public back:** the card keeps its icon but names only the kind ("Question", "Held", "Next block") and says
  "Question waiting", "Held message" or "A focus block is ready" in place of the text, with no agent or channel name
  (a script's `from` becomes the agent name, so it can say anything). The choices row reads "Details hidden: this
  screen is public".
- **Empty:** Pinch at 2x plays `cheer` then `idle`; `All clear` in large, today's blocks and minutes in small.
- **Offline:** Pinch at 2x `sleep`, what happened and what to do, and "Start: try now".
- **Loading:** the card layout with gray bars in place of the text (a skeleton), so nothing jumps when it arrives.
- **No `tiny` on the back**: BUSY's guidelines say it reads poorly there. Captions and hints use `small` in caps.

## Controls

| Control | Does | Feedback |
| --- | --- | --- |
| Wheel | Next or previous card | Card changes, scrollbar moves; at either end the scrollbar stays and nothing else jumps |
| OK | Change the choice on an ask | The outline moves to the next pill |
| Start | Send the chosen answer, start the suggested block, or try again when offline | Note in the hint bar, `sent` or `focus` sound, Pinch `snip` |
| Back | Dismiss or skip the card; quit when nothing is left | Note in the hint bar, `dismiss` sound, Pinch `snip` |
| Hold Back | Quit (reserved by the firmware) | The Bar takes the screen back |

## Sound and light

Short sounds, packaged as `.snd` (raw 16-bit PCM, 44.1 kHz, about -2 dBFS) and made by `bar-app/art/build.py`. They
play only in response to the user, plus one when a new ask arrives while the app is open. The Bar's own volume and
the app's sound setting apply.

| Sound | When | Shape |
| --- | --- | --- |
| `ask` | A new ask arrived while the app is open | Two soft notes, a rising fourth, 310 ms |
| `sent` | An answer went back to its agent | One bright blip up, 155 ms |
| `dismiss` | Dismissed or skipped | A soft low tick, 70 ms |
| `focus` | The next block is starting | Three notes up, 440 ms |
| `clear` | The last item was handled | A short major arpeggio, 470 ms |

- **LED:** one amber blink (`led_notification_color`) when a new ask arrives, never repeated and never during focus.
- **Light sensor:** JS apps can't read it; the Bar dims both screens itself. The palette keeps contrast at low
  brightness: no front text darker than `#A0A0A0`, no back text darker than `#666666`.

## Demo story

Most people who try Clawback (catalog reviewers, contest judges) have no OpenClaw, so demo mode has to tell the whole
idea alone: **your agents respect your focus, and hand everything back when you're done.** It opens with a short story
(`src/lib/demo.ts`), about 20 seconds, before the scripted debrief:

| Scene | Front (public) | Back | Sound |
| --- | --- | --- | --- |
| You focus (3 s) | Pinch, `Focus`, `DEMO 25 min` | "You focus. Your agents wait." No pings, no sounds | `focus` |
| Holding (13.5 s) | A fast-forwarded countdown, `DEMO n held` | What arrives, one line each; Pinch snips each one | none, on purpose |
| One allowed item | `DEMO to phone` for one tick | "Sam: allowed, sent to phone", never a takeover | none |
| Block done (4 s) | `8 held` in green | Pinch cheers, "Held 8", what went to your phone | `clear` |

Then the debrief opens on the first question, with "TURN THE WHEEL: WHAT PINCH HELD" in the hint row until the first
key. The story's counts match the debrief that follows. Every story screen says DEMO, and the countdown is never
drawn like the Bar's own BUSY timer: on a real Bar the firmware stops the app during focus, so Clawback draws nothing
then. A public back shows who and what kind, never what was said. Any key skips the story.

Emulator screens (firmware 1.5.1): [docs/screenshots/demo-story/demo-story.png](../screenshots/demo-story/demo-story.png).

## Icons and screenshots

- **App icons** follow BUSY's rules: front 8x8 is Pinch's face and claws in three tones on a transparent background;
  back 11x11 is the same crab in one colour, `#888888`.
- **Catalog screenshots** are taken in the emulator in demo mode, so they show exactly what a reviewer sees.

## Making the art

`python3 bar-app/art/build.py` (Python 3.10+, Pillow) writes `src/animations/*.anim`, `src/sounds/*.snd` and the two
app icons. Pinch's frames are text grids in `bar-app/art/sprites.py`; `bar-app/art/preview.py` renders them to a
scaled sheet for review. The outputs are committed, so the app build needs neither Python nor Pillow.
