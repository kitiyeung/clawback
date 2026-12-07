#!/usr/bin/env python3
"""Record the launch demo from a running BUSY Bar Emulator (or a BUSY Bar on your network).

Drives the Bar through a scripted story (scenes below), grabs both displays at a steady
rate, and writes native-size frames plus a timeline that compose.py turns into the clip.

    python3 tools/launch/record.py --addr 127.0.0.1:8640 --out build/launch/take

    python3 tools/launch/record.py --story clawpad --out build/launch/clawpad

Needs: the emulator running with the app installed (demo mode, no listener address set),
and Pillow. Uses only the Bar's own HTTP API plus the emulator's /_emu/key (button presses as a hand makes them).
"""
import argparse, base64, json, os, threading
import time, urllib.request
from PIL import Image



class Bar:
    def __init__(self, addr):
        self.base = f"http://{addr}"

    def call(self, method, path, body=None):
        data = json.dumps(body).encode() if body is not None else None
        req = urllib.request.Request(self.base + path, data=data, method=method,
                                     headers={"Content-Type": "application/json"} if data else {})
        with urllib.request.urlopen(req, timeout=10) as r:
            return r.read()

    def screen(self, display):
        return base64.b64decode(self.call("GET", f"/api/screen?display={display}"))

    def switch(self, pos):  # busy | custom | apps
        self.call("POST", f"/api/input?key={pos}")

    def press(self, key, hold_ms=60):  # up/down = wheel, ok, back, start
        self.call("POST", f"/_emu/key?key={key}&action=down")
        time.sleep(hold_ms / 1000)
        self.call("POST", f"/_emu/key?key={key}&action=up")

    def launch(self, app_id):
        self.call("POST", f"/api/apps/launch?app_id={app_id}")


def to_front(b):
    im = Image.new("RGB", (72, 16))
    im.putdata([(b[i + 2], b[i + 1], b[i]) for i in range(0, len(b), 3)])
    return im


def to_back(b):
    px = []
    for x in b:
        px += [(x & 15) * 17, (x >> 4) * 17]
    im = Image.new("L", (160, 80))
    im.putdata(px)
    return im


class Recorder(threading.Thread):
    def __init__(self, bar, out, fps):
        super().__init__(daemon=True)
        self.bar, self.out, self.dt = bar, out, 1 / fps
        self.frames, self.caption, self.running = [], None, True
        self.events = []  # (time, sound) for compose.py to mix the app's own sounds
        self.t0 = time.monotonic()

    def sound(self, name):
        self.events.append({"t": round(time.monotonic() - self.t0, 3), "sound": name})

    def run(self):
        i, nxt = 0, time.monotonic()
        while self.running:
            f, b = self.bar.screen(0), self.bar.screen(1)
            to_front(f).save(f"{self.out}/f{i:05d}.png")
            to_back(b).save(f"{self.out}/b{i:05d}.png")
            self.frames.append({"i": i, "t": round(time.monotonic() - self.t0, 3), "caption": self.caption})
            i += 1
            nxt += self.dt
            time.sleep(max(0, nxt - time.monotonic()))


def story_clawback(bar, rec, app_id):
    """Clawback: the app's own demo story (focus, Pinch holds, one allowed item, block done),
    then the debrief: answer a question, skim what was held, start the next block."""
    def cap(c, secs=0):
        rec.caption = c
        time.sleep(secs)

    cap("focus-on", 3.4)            # demo mode opens with its ~20 s story
    cap("agents-quiet", 6.8)        # 25 minutes fast-forwarded, Pinch holds what arrives
    cap("allowed", 7.4)             # Sam's message is allowed: straight to the phone
    cap("block-done", 4.0)          # "8 held, block done"
    cap("answer")                   # the debrief opens on the first question
    time.sleep(1.8)
    time.sleep(1.2)                 # "Yes" is already picked; OK would move it
    bar.press("start"); rec.sound("sent"); time.sleep(2.2)
    cap("held")
    for _ in range(3):
        bar.press("down"); time.sleep(1.0)
    cap("next-block")
    for _ in range(12):             # the suggested block is the first card
        bar.press("up"); time.sleep(0.12)
    time.sleep(1.6)
    bar.press("start"); rec.sound("focus")
    time.sleep(4.0)
    cap("end", 1.0)


def green_on_front(bar):
    """Clawpad's front turns green ("Answered") when an answer lands."""
    b = bar.screen(0)
    return any(b[i + 1] > 150 and b[i + 2] < 120 and b[i] < 150 for i in range(0, len(b), 3))


def wait_for_answer(bar, rec, limit=15):
    end = time.monotonic() + limit
    while time.monotonic() < end:
        if green_on_front(bar):
            rec.sound("answer")
            return
        time.sleep(0.1)


def story_clawpad(bar, rec, app_id):
    """Clawpad: pick a pad with the wheel, ask, read the private answer, ask another."""
    def cap(c, secs=0):
        rec.caption = c
        time.sleep(secs)

    cap("pads")
    time.sleep(1.5)
    for _ in range(2):
        bar.press("down"); time.sleep(0.9)
    bar.press("up"); time.sleep(1.4)          # back to "What's next?"
    cap("ask")
    bar.press("start"); rec.sound("tap")
    time.sleep(0.5)
    wait_for_answer(bar, rec)
    cap("answer")
    time.sleep(2.2)
    bar.press("down"); time.sleep(1.2)
    bar.press("down"); time.sleep(1.4)
    cap("again")
    bar.press("back"); time.sleep(1.2)
    bar.press("up"); time.sleep(1.2)          # "Brief me"
    bar.press("start"); rec.sound("tap")
    time.sleep(0.5)
    wait_for_answer(bar, rec)
    time.sleep(2.5)
    cap("end", 1.0)


def story_clawboard(bar, rec, app_id):
    """Clawboard: skim the board, approve a card in review, send a blocked one back with a
    reason, then run a dispatch pass with a long press. Demo board, so cards move by themselves."""
    def cap(c, secs=0):
        rec.caption = c
        time.sleep(secs)

    cap("board")
    time.sleep(1.6)
    for _ in range(3):              # review, blocked, working, ready: attention first
        bar.press("down"); time.sleep(0.9)
    bar.press("back"); time.sleep(1.0)        # Back on the list jumps to the top
    cap("approve")
    bar.press("ok"); time.sleep(1.8)          # open the card in review
    bar.press("ok"); time.sleep(0.6)
    bar.press("start"); time.sleep(1.2)      # an approval can't be undone from the Bar: it asks once
    bar.press("start"); rec.sound("approve"); time.sleep(2.6)
    cap("send-back")
    time.sleep(0.9)                           # the approved card left; the blocked one is now on top and selected
    bar.press("ok", 900); time.sleep(1.2)     # hold OK: the reasons
    bar.press("down"); time.sleep(0.9)        # "Try another way"
    bar.press("start"); rec.sound("back"); time.sleep(2.4)
    cap("dispatch")
    bar.press("start", 900); time.sleep(1.6)  # hold Start: how many workers it can start
    bar.press("start"); rec.sound("go"); time.sleep(4.5)
    cap("end", 1.0)


STORIES = {"clawback": ("io.github.kitiyeung.clawback", story_clawback),
           "clawpad": ("io.github.kitiyeung.conch", story_clawpad),
           "clawboard": ("io.github.kitiyeung.reef", story_clawboard)}


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--addr", default="127.0.0.1:8640")
    p.add_argument("--out", default="build/launch/take")
    p.add_argument("--fps", type=float, default=15)
    p.add_argument("--story", default="clawback", choices=sorted(STORIES))
    a = p.parse_args()
    os.makedirs(a.out, exist_ok=True)
    bar = Bar(a.addr)
    app_id, story = STORIES[a.story]
    try:
        bar.call("POST", "/api/apps/quit")
    except Exception:
        pass
    # A block left running by an earlier take makes the firmware refuse the launch (409):
    # switching to BUSY resets the timer, then APPS leaves the Bar idle.
    bar.switch("busy")
    time.sleep(0.5)
    bar.switch("apps")
    time.sleep(0.8)
    for attempt in range(5):
        try:
            bar.launch(app_id)  # the clip starts as the app opens (Clawback: its demo story)
            break
        except Exception:
            if attempt == 4:
                raise
            time.sleep(1)
    if a.story != "clawback":
        time.sleep(3)
    rec = Recorder(bar, a.out, a.fps)
    rec.start()
    try:
        story(bar, rec, app_id)
    finally:
        rec.running = False
        rec.join()
    with open(f"{a.out}/timeline.json", "w") as fh:
        json.dump({"story": a.story, "fps": a.fps, "frames": rec.frames, "events": rec.events}, fh)
    print(f"{len(rec.frames)} frames in {a.out}")


if __name__ == "__main__":
    main()
