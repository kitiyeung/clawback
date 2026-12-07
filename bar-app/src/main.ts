// Clawback: the moment between focus blocks.
//
// While BUSY runs, the firmware stops this app and the OpenClaw plugin holds what agents send. When the user turns to
// APPS afterwards, this app shows what was held and what agents are asking (back, private), today's focus ledger
// (front, public), and starts the next block in one press. With no listener address set it runs a scripted demo day.
import { loadValues, text, flag, choice, type SettingsValues } from "@shared/settings";
import { device } from "@shared/device";
import manifest from "./appmeta/manifest.json";
import { CHARACTER_NAMES } from "./lib/characters";
import { createScreen } from "./lib/screen";
import { demoSource, movedSource, remoteSource, type Source } from "./lib/source";
import { back, canAnswer, entriesOf, front, isClear, keyOf, lengthOf, nextLength, sentNote, type Entry, type Model } from "./lib/views";
import { FRONT, SHOT_MS, soundPath, type Mood, type Sound } from "./lib/art";
import { startBlock } from "./lib/focus";
import { backPrivateOf, changedLink, hostOf, linkBinding, movedLink, pairingBack, pairingFront, startPairing, stopPairing, type Link, type Pairing } from "./lib/pairing";
import { COACH, SCENES, effectsOf, storyBack, storyFront } from "./lib/demo";

const APP = manifest.id;
const NOTE_MS = 3000;
/** Waits after failures, in seconds: 15, 30, 60, 120, then 300. */
const BACKOFF_S = [15, 30, 60, 120, 300];
/** With no input for this long the character dozes off, until a key or a new question. Its animation runs on the Bar. */
const SLEEP_MS = 5 * 60 * 1000;
/** At most one new-question chime in this long, however the questions arrive. */
const CHIME_GAP_MS = 60 * 1000;
/** localStorage key for the last length started, the default of "Focus now". Written only when it changes. */
const FOCUS_KEY = "focus_min";
/** localStorage key for the trusted link: its address and a token fingerprint (linkBinding), never the token. */
const LINK_KEY = "link";
/** How often the app looks at its settings while it shows a pairing code. */
const PAIR_POLL_MS = 3000;

function report(err: unknown): void {
  console.error(`${APP}: ${err instanceof Error ? err.message : String(err)}`);
}

function storedFocusMin(): number {
  try {
    const n = typeof localStorage === "undefined" ? NaN : Number(localStorage.getItem(FOCUS_KEY));
    return n >= 5 && n <= 180 ? Math.round(n) : 25;
  } catch {
    return 25;
  }
}

function storeFocusMin(minutes: number): void {
  try {
    if (typeof localStorage !== "undefined") localStorage.setItem(FOCUS_KEY, String(minutes));
  } catch {
    // Only a convenience: the next start falls back to 25.
  }
}

function storedLink(): string | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage.getItem(LINK_KEY);
  } catch {
    return null;
  }
}

function storeLink(binding: string): void {
  try {
    if (typeof localStorage !== "undefined" && localStorage.getItem(LINK_KEY) !== binding) localStorage.setItem(LINK_KEY, binding);
  } catch {
    // Without storage every address is trusted on first use, as before.
  }
}

/**
 * The listener for `l`. Pairing vouches for its link. Otherwise a known token pointed at a new address is not sent
 * (#151): the screen asks to pair again instead.
 */
function listenerFor(l: Link, paired: boolean): Source {
  if (!paired && movedLink(storedLink(), l)) return movedSource();
  storeLink(linkBinding(l));
  return remoteSource(l.address, l.token);
}

function main(): void {
  const screen = createScreen(APP, report);
  const model: Model = {
    debrief: null,
    failure: null,
    // Public until the settings say otherwise (#119): private text never goes on a back that may face the room.
    backPrivate: false,
    demo: true,
    entries: [],
    selected: 0,
    // No prototype: item ids come from the listener, and an id like "constructor" must not read a built-in (#151).
    choices: Object.create(null) as Record<string, number>,
    lengths: Object.create(null) as Record<string, number>,
    focusMin: storedFocusMin(),
    note: null,
    loading: true,
    character: "crab",
    asleep: false,
    shot: null,
  };

  let source: Source | null = null;
  let sound = true;
  let stopped = false;
  let inFlight = false;
  let acting = false;
  let failures = 0;
  let lastChime = 0;
  /** Ask ids of the last answer, to tell new questions from old ones; null before the first answer. */
  let knownAsks: string[] | null = null;
  let pollTimer: ReturnType<typeof setTimeout> | null = null;
  let noteTimer: ReturnType<typeof setTimeout> | null = null;
  let sleepTimer: ReturnType<typeof setTimeout> | null = null;
  let shotTimer: ReturnType<typeof setTimeout> | null = null;
  let startTimer: ReturnType<typeof setTimeout> | null = null;
  /** The settings as last read; pairing waits for the plugin to change them. */
  let link: Link = { address: "", token: "" };
  /** True when the user switched demo on in the settings: no Connect row then. */
  let demoChosen = false;
  /** Set while the pairing screen is up; null inside means no code (it couldn't be made, or the back is public). */
  let pairing: { code: Pairing | null } | null = null;
  let pairTimer: ReturnType<typeof setTimeout> | null = null;
  /** True while a pairing code is being written to the Bar. */
  let making = false;
  /** Set while a failed settings read waits to be tried again; `settingsFailures` picks the wait from BACKOFF_S. */
  let settingsTimer: ReturnType<typeof setTimeout> | null = null;
  let settingsFailures = 0;
  /** Demo only: the opening story's scene (an index into SCENES), or -1 once it is over. */
  let scene = -1;
  let storyTimer: ReturnType<typeof setTimeout> | null = null;
  /** Demo only: COACH stands in the hint line until the first key after the story. */
  let coaching = false;

  const render = () => {
    if (stopped) return;
    const s = scene >= 0 ? SCENES[scene]!.scene : null;
    if (pairing) void screen.draw([...pairingFront(), ...pairingBack(pairing.code, Date.now(), !model.backPrivate, model.demo ? "demo" : "quit")]);
    else if (s) void screen.draw([...storyFront(s, model), ...storyBack(s, model)]);
    else void screen.draw([...front(model), ...back(model)]);
  };

  /** Keeps the same entry selected when the list changes under it, and forgets choices for entries now gone. */
  const setEntries = () => {
    const before = model.entries[model.selected];
    const id = before ? keyOf(before) : null;
    model.entries = entriesOf(model.debrief, model.demo && !demoChosen);
    const at = id === null ? -1 : model.entries.findIndex((e) => keyOf(e) === id);
    // When the selected entry is gone, stay among what is left rather than land on "Focus now" (the last row),
    // where the next Back would quit.
    model.selected = at >= 0 ? at : Math.min(model.selected, Math.max(0, model.entries.length - 2));
    const keep = (map: Record<string, number>) => {
      const out = Object.create(null) as Record<string, number>;
      for (const e of model.entries) if (map[keyOf(e)] !== undefined) out[keyOf(e)] = map[keyOf(e)]!;
      return out;
    };
    model.choices = keep(model.choices);
    model.lengths = keep(model.lengths);
  };

  const note = (value: string) => {
    coaching = false;
    model.note = value;
    if (noteTimer !== null) clearTimeout(noteTimer);
    noteTimer = setTimeout(() => {
      noteTimer = null;
      model.note = null;
      render();
    }, NOTE_MS);
    render();
  };

  const schedule = (seconds: number) => {
    if (stopped) return;
    if (pollTimer !== null) clearTimeout(pollTimer);
    pollTimer = setTimeout(() => {
      pollTimer = null;
      void refresh().catch(report);
    }, seconds * 1000);
  };

  /** Plays one of the app's sounds, when the `sound` setting allows it. */
  const play = (name: Sound) => {
    if (!sound || stopped) return;
    void device.AudioPlay({ application_name: APP, path: soundPath(name) }).catch(report);
  };

  /** Plays a one-shot animation, then puts the character back into its mood once it has played. */
  const shoot = (mood: Mood) => {
    model.shot = mood;
    render();
    if (shotTimer !== null) clearTimeout(shotTimer);
    shotTimer = setTimeout(() => {
      shotTimer = null;
      model.shot = null;
      render();
    }, SHOT_MS[mood] ?? 1000);
  };

  /** After an item goes: a snip, or a cheer and a little tune when it was the last one. */
  const settle = (done: Sound) => {
    if (isClear(model)) {
      play("clear");
      shoot("cheer");
    } else {
      play(done);
      shoot("snip");
    }
  };

  /** Called on input and on new questions: the character wakes up, and dozes off again after SLEEP_MS. */
  const wake = () => {
    if (model.asleep) {
      model.asleep = false;
      render();
    }
    if (sleepTimer !== null) clearTimeout(sleepTimer);
    if (stopped) return;
    sleepTimer = setTimeout(() => {
      sleepTimer = null;
      model.asleep = true;
      render();
    }, SLEEP_MS);
  };

  /**
   * The one place that reacts to a new question arriving while the app is open: wakes the character, plays the
   * `ask` sound and blinks the LED amber once, only in free time and when the `sound` setting allows it.
   */
  const onNewAsk = () => {
    wake();
    const state = model.debrief?.state;
    if (!sound || state === "busy" || state === "custom" || state === "on_call") return;
    if (Date.now() - lastChime < CHIME_GAP_MS) return;
    lastChime = Date.now();
    play("ask");
    screen.blink(FRONT.ask);
  };

  /** Compares this answer's ask ids with the last one's; nothing fires on the first answer. */
  const noticeAsks = (asks: string[]) => {
    const known = knownAsks;
    knownAsks = asks;
    if (known && asks.some((id) => known.indexOf(id) < 0)) onNewAsk();
  };

  /** Demo only: plays scene `i` of the opening story and schedules the next; past the last one the debrief opens. */
  const tell = (i: number) => {
    storyTimer = null;
    if (stopped) return;
    if (i >= SCENES.length) {
      endStory();
      return;
    }
    scene = i;
    const { sound: tune, shot } = effectsOf(SCENES[i]!.scene);
    if (tune) play(tune);
    if (shot) shoot(shot);
    else render();
    storyTimer = setTimeout(() => tell(i + 1), SCENES[i]!.ms);
  };

  /** Ends the story (by itself or on any key) and opens the debrief on its first question, coaching the wheel. */
  const endStory = () => {
    if (storyTimer !== null) clearTimeout(storyTimer);
    storyTimer = null;
    scene = -1;
    if (shotTimer !== null) clearTimeout(shotTimer);
    shotTimer = null;
    model.shot = null;
    coaching = true;
    model.note = COACH;
    void refresh()
      .then(() => {
        const ask = model.entries.findIndex((e) => e.kind === "item" && e.item.kind === "ask");
        if (ask >= 0 && coaching) model.selected = ask;
        render();
      })
      .catch(report);
  };

  async function refresh(): Promise<void> {
    if (!source || inFlight || stopped) return;
    inFlight = true;
    try {
      const loaded = await source.load();
      if (stopped) return;
      model.loading = false;
      if (loaded.ok) {
        failures = 0;
        model.failure = null;
        model.debrief = loaded.debrief;
        setEntries();
        noticeAsks(loaded.debrief.items.filter((item) => item.kind === "ask").map((item) => item.id));
        schedule(loaded.debrief.pollS);
      } else {
        console.error(`${APP}: ${loaded.failure}: ${loaded.detail}`);
        model.failure = loaded.failure;
        schedule(BACKOFF_S[Math.min(failures, BACKOFF_S.length - 1)]!);
        failures++;
      }
      render();
    } catch (err) {
      // A source never throws by design; if one does, keep polling at the slowest pace rather than stop.
      report(err);
      if (!stopped) {
        // Leave the "Asking your agents..." screen so Start and OK work again.
        model.loading = false;
        if (!model.debrief) model.failure = "offline";
        render();
      }
      schedule(BACKOFF_S[BACKOFF_S.length - 1]!);
    } finally {
      inFlight = false;
    }
  }

  /** Removes an entry from the screen right away; the next refresh confirms it. */
  const drop = (id: string) => {
    const d = model.debrief;
    if (!d) return;
    if (d.next && d.next.id === id) d.next = null;
    const at = d.items.findIndex((item) => item.id === id);
    if (at >= 0) d.items.splice(at, 1);
    setEntries();
  };

  /** Starts a block on the Bar. On success the firmware replaces this app with the BUSY program. */
  async function focus(minutes: number, nextId: string | null): Promise<void> {
    play("focus");
    note(`Starting ${minutes} min of focus...`);
    // The plugin must hear "next" before the block starts, since the firmware closes the app once it does, so this
    // waits; but a listener that never answers only holds the block up for the request timeout, never for good (#150).
    if (nextId && source) await source.acceptNext(nextId).catch(report);
    if (minutes !== model.focusMin) {
      model.focusMin = minutes;
      storeFocusMin(minutes);
    }
    const started = await startBlock(minutes);
    if (stopped) return;
    if (!started) {
      note("The Bar refused. Press its BUSY button.");
      return;
    }
    // Still here after a few seconds means the Bar ignored it (an older snapshot, for one).
    if (startTimer !== null) clearTimeout(startTimer);
    startTimer = setTimeout(() => {
      startTimer = null;
      if (!stopped) note("The Bar didn't start. Press its BUSY button.");
    }, 4000);
  }

  /** Switches to the listener the plugin wrote into the settings. */
  const use = (next: Link, paired: boolean) => {
    link = next;
    model.demo = false;
    source = listenerFor(next, paired);
    model.host = hostOf(next.address);
    failures = 0;
    knownAsks = null;
    model.failure = null;
    model.debrief = null;
    model.loading = true;
    setEntries();
  };

  /**
   * Makes a code for this pairing attempt. Each attempt is its own `pairing` object (#121): when the user left the
   * screen, started another attempt or quit while the code was being written, the attempt is stale, and a code that
   * landed late is taken down again. False when the attempt is stale. While a write is on its way (`making`) no other
   * attempt starts, so a late removal can only ever take down this attempt's own code.
   */
  const makeCode = async (attempt: { code: Pairing | null }): Promise<boolean> => {
    making = true;
    let code: Pairing | null = null;
    try {
      code = await startPairing();
    } finally {
      making = false;
    }
    if (stopped || pairing !== attempt) {
      if (code) await stopPairing();
      return false;
    }
    attempt.code = code;
    return true;
  };

  /** Looks at the settings until the plugin writes a new link, and makes a fresh code when the old one runs out. */
  const pairTick = async () => {
    pairTimer = null;
    const attempt = pairing;
    if (!attempt || stopped) return;
    const values = await loadValues();
    const next = changedLink(values, link);
    if (pairing !== attempt || stopped) return;
    if (next) {
      pairing = null;
      // The back's privacy as it is now, not as it was at start: the next frames show the live agents' text.
      model.backPrivate = backPrivateOf(values);
      await stopPairing();
      if (stopped) return;
      use(next, true);
      play("clear");
      note("Paired. Asking your agents...");
      await refresh();
      return;
    }
    if (attempt.code && values && !backPrivateOf(values)) {
      // The back was switched to public while it showed the code (#151): take the code off the screen and the Bar.
      model.backPrivate = false;
      attempt.code = null;
      render();
      await stopPairing();
      return;
    }
    if (attempt.code && Date.now() >= attempt.code.expiresMs && !(await makeCode(attempt))) return;
    render();
    pairTimer = setTimeout(() => void pairTick().catch(report), PAIR_POLL_MS);
  };

  async function beginPairing(): Promise<void> {
    // A second Start while a code is being made is ignored: two writes would race for the file (#121).
    if (making || stopped) return;
    if (pairTimer !== null) clearTimeout(pairTimer);
    if (pollTimer !== null) clearTimeout(pollTimer);
    pairTimer = pollTimer = null;
    const attempt = { code: null as Pairing | null };
    pairing = attempt;
    // A code on a screen that faces the room could be used by anyone who reads it.
    if (!model.backPrivate) {
      render();
      return;
    }
    if (!(await makeCode(attempt))) return;
    render();
    pairTimer = setTimeout(() => void pairTick().catch(report), PAIR_POLL_MS);
  }

  async function endPairing(): Promise<void> {
    if (pairTimer !== null) clearTimeout(pairTimer);
    pairTimer = null;
    pairing = null;
    screen.forget();
    render();
    await stopPairing();
    // A new attempt may have started meanwhile; the list's polling resumes when that one ends.
    if (stopped || pairing) return;
    if (!model.demo) await refresh();
  }

  async function act(kind: "start" | "back"): Promise<void> {
    if (!source) return;
    // Offline or refused: the plugin can't be asked, but a block can still start.
    if (!model.debrief) {
      if (kind === "start") await focus(model.focusMin, null);
      return;
    }
    const entry: Entry | undefined = model.entries[model.selected];
    if (!entry) return;
    if (entry.kind === "focus") {
      if (kind === "start") await focus(lengthOf(model, entry), null);
      return;
    }
    if (entry.kind === "connect") {
      if (kind === "start") await beginPairing();
      return;
    }
    if (entry.kind === "next") {
      if (kind === "start") return focus(lengthOf(model, entry), entry.next.id);
      const ok = await source.dismiss(entry.next.id);
      if (ok) drop(entry.next.id);
      note(ok ? "Skipped. Focus now is last." : "Not skipped. Try again.");
      if (ok) settle("dismiss");
      if (ok && !source.demo) schedule(2);
      return;
    }
    const item = entry.item;
    // A question the back can't show can only be dismissed, with Back: Start would dismiss it in the agent's name (#120).
    if (kind === "start" && item.kind === "ask" && !canAnswer(model, entry)) return;
    const answer = kind === "start" && canAnswer(model, entry);
    const picked = model.choices[item.id] ?? 0;
    const ok = answer ? await source.answer(item.id, picked) : await source.dismiss(item.id);
    if (ok) drop(item.id);
    if (answer) note(ok ? sentNote(item, picked, model.backPrivate) : "Not sent. Try again.");
    else note(ok ? "Dismissed" : "Not dismissed. Try again.");
    if (ok) settle(answer ? "sent" : "dismiss");
    if (ok && !source.demo) schedule(2);
  }

  /** One action at a time: a second press while a request runs is ignored, not queued. */
  const run = (kind: "start" | "back") => {
    if (acting) return;
    acting = true;
    void act(kind)
      .catch(report)
      .then(() => {
        acting = false;
      });
  };

  const quit = () => {
    if (stopped) return;
    stopped = true;
    for (const t of [pollTimer, noteTimer, sleepTimer, shotTimer, startTimer, pairTimer, storyTimer, settingsTimer]) if (t !== null) clearTimeout(t);
    pollTimer = noteTimer = sleepTimer = shotTimer = startTimer = pairTimer = storyTimer = settingsTimer = null;
    if (pairing) void stopPairing();
    // Not detached from inside the handler: with nothing else left, the unbind stops the app on the spot.
    setTimeout(unbind, 0);
  };

  const unbind = listen("input", (event) => {
    if (stopped) return;
    wake();
    if (event.key === "back" && event.action === "long") {
      quit();
      return;
    }
    // Demo: any key during the story skips to the debrief; the first key after it ends the coaching line.
    if (scene >= 0) {
      if (event.key === "encoder" || event.action === "short") endStory();
      return;
    }
    if (coaching && (event.key === "encoder" || event.action === "short")) {
      coaching = false;
      if (model.note === COACH) model.note = null;
    }
    if (event.key === "encoder") {
      // The list is hidden while pairing: the wheel would move its selection out of sight (#120).
      if (pairing) return;
      const last = Math.max(0, model.entries.length - 1);
      // Clockwise (delta 1) is "up" on the Bar; turning down moves down the list.
      model.selected = Math.min(last, Math.max(0, model.selected - event.delta));
      render();
      return;
    }
    if (event.key === "back" && event.action === "long") {
      quit();
      return;
    }
    if (event.action !== "short") return;
    if (pairing) {
      // Start: a new code. Back: back to the demo, or out of the app when pairing came from the Offline or Token
      // refused screen, so a second Back always leaves (#120). The hint says which.
      if (event.key === "back") {
        if (model.demo) void endPairing().catch(report);
        else quit();
      }
      else if (event.key === "start") void beginPairing().catch(report);
      return;
    }
    const entry = model.entries[model.selected];
    if (event.key === "back") {
      // Firmware 1.3.1 clears the app's screen on a short Back, so the next frame is sent in full.
      screen.forget();
      // Offline or refused: Back pairs again (a long Back still quits).
      if (!model.debrief && model.failure && !model.demo) void beginPairing().catch(report);
      else if (!entry || entry.kind === "focus" || entry.kind === "connect") quit();
      else run("back");
      render();
    } else if (event.key === "ok") {
      if (!model.debrief && model.failure === "moved") {
        // The user, at the Bar, trusts the new address: from now on the token goes there.
        source = listenerFor(link, true);
        model.failure = null;
        model.loading = true;
        void refresh().catch(report);
      } else if (!model.debrief) {
        if (!model.loading) void refresh().catch(report);
      } else if (entry && entry.kind === "item" && canAnswer(model, entry)) {
        model.choices[entry.item.id] = ((model.choices[entry.item.id] ?? 0) + 1) % entry.item.choices.length;
      } else if (entry && (entry.kind === "next" || entry.kind === "focus")) {
        const key = keyOf(entry);
        model.lengths[key] = nextLength(lengthOf(model, entry), entry.kind === "next" ? entry.next.minutes : model.focusMin);
      }
      render();
    } else if (event.key === "start") {
      if (!model.loading) run("start");
    }
  });

  /** Applies the settings as read; null (the read failed) leaves the defaults, with the back public. */
  const configure = (values: SettingsValues | null) => {
    const address = text(values, "address", "");
    const token = text(values, "token", "");
    link = { address, token };
    demoChosen = flag(values, "demo", false);
    model.backPrivate = backPrivateOf(values);
    model.demo = demoChosen || address === "";
    model.character = choice(values, "character", CHARACTER_NAMES, "crab");
    sound = flag(values, "sound", true);
  };

  /**
   * Tries a failed settings read again, backing off like the debrief does. Until one succeeds the app runs the demo
   * with the back public; once one does, the settings apply, and a saved listener takes over from the demo.
   */
  const retrySettings = () => {
    if (stopped) return;
    settingsTimer = setTimeout(() => {
      settingsTimer = null;
      void (async () => {
        const values = await loadValues();
        if (stopped) return;
        if (!values) {
          settingsFailures++;
          retrySettings();
          return;
        }
        configure(values);
        if (model.demo) {
          setEntries();
          render();
          return;
        }
        // A listener is saved: leave the demo (and any pairing started from it) for the live agents.
        if (storyTimer !== null) clearTimeout(storyTimer);
        storyTimer = null;
        scene = -1;
        coaching = false;
        if (pairing) {
          if (pairTimer !== null) clearTimeout(pairTimer);
          pairTimer = null;
          pairing = null;
          void stopPairing();
        }
        use(link, false);
        screen.forget();
        render();
        await refresh();
      })().catch(report);
    }, BACKOFF_S[Math.min(settingsFailures, BACKOFF_S.length - 1)]! * 1000);
  };

  render();
  void (async () => {
    // A code left behind when the app was stopped some other way than a long Back would stay valid for ten minutes.
    await stopPairing();
    const values = await loadValues();
    if (stopped) return;
    configure(values);
    if (!values) retrySettings();
    source = model.demo ? demoSource() : listenerFor(link, false);
    model.host = hostOf(link.address);
    wake();
    // The demo opens with the story (src/lib/demo.ts); the debrief loads when it ends. `story: false` is not in the
    // settings page: only tests set it, to start straight on the debrief.
    if (model.demo && flag(values, "story", true)) tell(0);
    else await refresh();
  })().catch(report);
}

main();
