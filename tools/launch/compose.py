#!/usr/bin/env python3
"""Turn a take from record.py into launch media: videos, GIFs and stills.

    python3 tools/launch/compose.py --take build/launch/take --out docs/launch/media

Renders the Bar's two displays as they look in the room (front: RGB LEDs with a soft
glow; back: a monochrome OLED), adds one caption per scene, and encodes with ffmpeg.
Needs Pillow, numpy and ffmpeg. Uses the Inter font if installed, else DejaVu Sans.
Every pixel on the displays comes from the take: nothing on them is drawn by hand.
"""
import argparse, functools, json, os, shutil, subprocess, tempfile
import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont

FPS = 30
BG_TOP, BG_BOTTOM = (16, 17, 22), (6, 6, 8)
INK, MUTED, ACCENT = (244, 244, 246), (150, 152, 162), (232, 69, 60)
OLED = np.array([236, 240, 255], dtype=np.float32)  # the back OLED's cool white

# One entry per app. scenes: scene id -> (headline, sub line, longest it may run in seconds);
# face: the scene whose last front frame is shown on the title and end cards; stills: scenes saved as PNGs
# ("scene@0.4" takes the frame 40% into the scene, default 75%).
STORIES = {
    "clawback": {
        "name": "Clawback",
        "scenes": {
            "focus-on": ("You focus. Your agents wait.", "No pings, no sounds while the BUSY block runs.", 3.6),
            "agents-quiet": ("Pinch holds what they send.", "25 minutes, fast-forwarded. Nothing reaches you.", 6.8),
            "allowed": ("What you allowed gets through.", "Sam's message went straight to your phone.", 6.2),
            "block-done": ("Block done. Held 8.", "Now the debrief, on the screen that faces you.", 4.6),
            "answer": ("Answer from the Bar.", "OK picks an answer, Start sends it to the agent.", 5.4),
            "held": ("Skim what was held.", "Full text on the private back screen only.", 3.2),
            "next-block": ("Next block in one press.", "Start begins the block an agent suggested.", 6.5),
            "end": (None, None, 1.0),
        },
        "title": ("Your agents, without the distraction.", "Clawback for the BUSY Bar, with OpenClaw."),
        "end": ("Claw back your focus.", "BUSY Bar app + OpenClaw plugin. Open source, MIT.",
                "Try the demo mode, no OpenClaw needed."),
        "face": "answer",
        "stills": ("agents-quiet", "block-done", "answer@0.4"),
    },
    "clawpad": {
        "name": "Conch",
        "scenes": {
            "pads": ("A remote for your AI agents.", "Turn the wheel to a pad: a preset ask.", 5.0),
            "ask": ("Press Start. Ink thinks.", "The front only says Asking. Nothing private.", 4.6),
            "answer": ("The answer lands on the back.", "The screen that faces you. Wheel to read on.", 5.0),
            "again": ("Back, pick another, ask again.", "Every pad is one press away.", 8.0),
            "end": (None, None, 1.0),
        },
        "title": ("Ask your agents from the Bar.", "Conch for the BUSY Bar, with OpenClaw."),
        "end": ("One press. Private answer.", "BUSY Bar app + OpenClaw plugin. Open source, MIT.",
                "Try the demo mode, no OpenClaw needed."),
        "face": "answer",
        "stills": ("pads", "ask", "answer"),
    },
    "clawboard": {
        "name": "Reef",
        "scenes": {
            "board": ("Your agents' work board, on the desk.", "Back: the board, what needs you first.", 5.4),
            "approve": ("Approve with Start.", "OK opens the card. Start twice moves it to done.", 6.4),
            "send-back": ("Send it back, with a reason.", "Hold OK, pick why. The next agent reads it.", 5.6),
            "dispatch": ("Start the next workers.", "Hold Start for a dispatch pass. Bolt gets hammering.", 6.4),
            "end": (None, None, 1.0),
        },
        "title": ("Run your agents' work board from the Bar.", "Reef for the BUSY Bar, with OpenClaw."),
        "end": ("Approve. Send back. Dispatch.", "BUSY Bar app + OpenClaw plugin. Open source, MIT.",
                "Try the demo board, no OpenClaw needed."),
        "face": "board",
        "stills": ("board@0.15", "approve", "send-back@0.5", "dispatch"),
    },
}
STORY = STORIES["clawback"]  # set in main() from the take
FOOT = "Recorded in the BUSY Bar Emulator  ·  demo mode"
URL = "github.com/kitiyeung/clawback"

LAYOUTS = {  # name: (width, height)
    "post": (1080, 1920),
    "wide": (1920, 1080),
    "square": (1080, 1080),
}


def font(size, weight="SemiBold"):
    for path in (f"/usr/share/fonts/opentype/inter/Inter-{weight}.otf",
                 f"/usr/share/fonts/opentype/inter/InterDisplay-{weight}.otf",
                 "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"):
        if os.path.exists(path):
            return ImageFont.truetype(path, size)
    return ImageFont.load_default(size)


def background(w, h):
    t = np.linspace(0, 1, h, dtype=np.float32)[:, None, None]
    top, bot = np.array(BG_TOP, np.float32), np.array(BG_BOTTOM, np.float32)
    img = np.broadcast_to(top * (1 - t) + bot * t, (h, w, 3)).copy()
    return Image.fromarray(img.astype(np.uint8))


@functools.lru_cache(maxsize=8)
def led_mask(s):
    """One LED cell at s px: a rounded dot, 1.0 inside."""
    m = Image.new("L", (s * 4, s * 4), 0)
    pad = int(s * 4 * 0.12)
    ImageDraw.Draw(m).rounded_rectangle((pad, pad, s * 4 - pad, s * 4 - pad), radius=s * 4 * 0.28, fill=255)
    return np.asarray(m.resize((s, s), Image.LANCZOS), np.float32) / 255


def render_front(img, s):
    """72x16 RGB frame -> LED panel image, s px per LED, with glow and dark unlit dots."""
    a = np.asarray(img, np.float32)
    big = a.repeat(s, 0).repeat(s, 1)
    mask = np.tile(led_mask(s), (16, 72))[:, :, None]
    lit = big * mask
    unlit = mask * 22 * (big.max(axis=2, keepdims=True) < 8)
    panel = Image.fromarray(np.clip(lit + unlit, 0, 255).astype(np.uint8))
    glow = Image.fromarray(np.clip(big * 0.55, 0, 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(s * 0.9))
    out = np.asarray(panel, np.float32) + np.asarray(glow, np.float32) * 0.85
    return Image.fromarray(np.clip(out, 0, 255).astype(np.uint8))


def render_back(img, s):
    """160x80 grayscale frame -> OLED panel image, s px per pixel, with a hairline pixel grid."""
    a = np.asarray(img, np.float32)[:, :, None] / 255
    big = a.repeat(s, 0).repeat(s, 1) * OLED
    if s >= 4:
        big[s - 1::s, :, :] *= 0.86
        big[:, s - 1::s, :] *= 0.86
    return Image.fromarray(np.clip(big, 0, 255).astype(np.uint8))


def device(front, back, fs, bs, label_font, side_by_side=False):
    """The Bar's two displays in dark bezels, with labels saying which way each faces."""
    fp, bp = render_front(front, fs), render_back(back, bs)
    pad = max(18, fs * 2)
    fw, fh = fp.width + pad * 2, fp.height + pad * 2
    bw, bh = bp.width + pad * 2, bp.height + pad * 2
    gap, lab = pad * 2, int(label_font.size * 2.0)
    if side_by_side:
        W, H = fw + gap + bw, max(fh, bh) + lab
        fx, fy, bx, by = 0, lab + (H - lab - fh) // 2, fw + gap, lab + (H - lab - bh) // 2
    else:
        W, H = max(fw, bw), fh + bh + gap + lab * 2
        fx, fy, bx, by = (W - fw) // 2, lab, (W - bw) // 2, lab + fh + gap + lab
    out = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    d = ImageDraw.Draw(out)
    for x, y, w, h, p in ((fx, fy, fw, fh, fp), (bx, by, bw, bh, bp)):
        d.rounded_rectangle((x, y, x + w, y + h), radius=pad, fill=(2, 2, 3, 255), outline=(48, 49, 56, 255), width=3)
        out.paste(p, (x + pad, y + pad))
    for x, y, text in ((fx, fy, "FRONT  ·  faces the room"), (bx, by, "BACK  ·  faces you")):
        d.text((x + 6, y - lab + lab * 0.18), text, font=label_font, fill=MUTED + (255,))
    return out


def plan(take, fps_out):
    """Output frames as (take frame index, scene id, seconds into scene), trimming long scenes."""
    frames = take["frames"]
    scenes, order = {}, []
    for f in frames:
        c = f["caption"]
        if c not in scenes:
            scenes[c] = []
            order.append(c)
        scenes[c].append(f)
    out = []
    for c in order:
        fs = scenes[c]
        t0, t1 = fs[0]["t"], fs[-1]["t"]
        longest = STORY["scenes"][c][2]
        length = t1 - t0
        if length <= longest:
            times = [t0 + k / fps_out for k in range(int(length * fps_out))]
        else:  # keep the start and the end; the middle is where nothing happens
            head = longest * 0.35
            tail = longest - head
            times = [t0 + k / fps_out for k in range(int(head * fps_out))]
            times += [t1 - tail + k / fps_out for k in range(int(tail * fps_out))]
        j = 0
        for n, t in enumerate(times):
            while j + 1 < len(fs) and fs[j + 1]["t"] <= t:
                j += 1
            out.append((fs[j]["i"], c, n / fps_out, t))
    return out


class Canvas:
    def __init__(self, layout):
        self.layout = layout
        self.W, self.H = LAYOUTS[layout]
        u = self.W / 1080 if layout != "wide" else self.H / 1080
        self.u = u
        self.bg = background(self.W, self.H)
        self.f_brand = font(int(40 * u), "Bold")
        self.f_head = font(int((72 if layout == "post" else 60) * u), "Bold")
        self.f_sub = font(int(34 * u), "Medium")
        self.f_label = font(int(22 * u), "SemiBold")
        self.f_foot = font(int(24 * u), "Medium")
        if layout == "post":
            self.fs, self.bs, self.side = 13, 6, False
        elif layout == "wide":
            self.fs, self.bs, self.side = 11, 5, True
        else:
            self.fs, self.bs, self.side = 9, 4, False

    def text_center(self, d, y, text, f, fill, width=None):
        w = d.textlength(text, font=f)
        x = (self.W - w) / 2 if width is None else width
        d.text((x, y), text, font=f, fill=fill)

    def chrome(self, img):
        d = ImageDraw.Draw(img)
        u = self.u
        d.text((int(56 * u), int(52 * u)), STORY["name"], font=self.f_brand, fill=INK)
        bw = d.textlength(STORY["name"], font=self.f_brand)
        d.ellipse((int(56 * u + bw + 14 * u), int(70 * u), int(56 * u + bw + 30 * u), int(86 * u)), fill=ACCENT)
        self.text_center(d, self.H - int(110 * u), FOOT, self.f_foot, MUTED)
        self.text_center(d, self.H - int(72 * u), URL, self.f_foot, MUTED)
        return d

    def caption(self, img, scene, alpha):
        head, sub, _ = STORY["scenes"][scene]
        if not head:
            return
        layer = Image.new("RGBA", img.size, (0, 0, 0, 0))
        d = ImageDraw.Draw(layer)
        a = int(255 * alpha)
        y = int((300 if self.layout == "post" else 160 if self.layout == "wide" else 130) * self.u)
        self.text_center(d, y, head, self.f_head, INK + (a,))
        self.text_center(d, y + self.f_head.size * 1.35, sub, self.f_sub, MUTED + (a,))
        img.alpha_composite(layer)

    def frame(self, front, back, scene, t):
        img = self.bg.convert("RGBA")
        self.chrome(img)
        dev = device(front, back, self.fs, self.bs, self.f_label, self.side)
        top = int((470 if self.layout == "post" else 330 if self.layout == "wide" else 255) * self.u)
        img.alpha_composite(dev, ((self.W - dev.width) // 2, top + max(0, (self.H - top - int(150 * self.u) - dev.height) // 2)))
        self.caption(img, scene, min(1.0, t / 0.35))
        return img.convert("RGB")

    def card(self, lines, front=None):
        """A title or end card. lines: [(text, font, colour)]."""
        img = self.bg.convert("RGBA")
        d = ImageDraw.Draw(img)
        total = sum(f.size * 1.4 for _, f, _ in lines)
        y = self.H * 0.42 - total / 2
        if front is not None:
            p = render_front(front, self.fs)
            img.alpha_composite(p.convert("RGBA"), ((self.W - p.width) // 2, int(y - p.height - 70 * self.u)))
        for text, f, fill in lines:
            self.text_center(d, y, text, f, fill)
            y += f.size * 1.4
        self.text_center(d, self.H - int(72 * self.u), URL, self.f_foot, MUTED)
        return img.convert("RGB")


def soundtrack(events, seq, lead_s, total_s, sounds_dir, path):
    """The app's own .snd files (raw s16le mono 44.1 kHz) placed where the take played them. None if none apply."""
    rate = 44100
    track = np.zeros(int(total_s * rate) + rate, np.float32)
    placed = 0
    for e in events:
        f = os.path.join(sounds_dir, e["sound"] + ".snd")
        k = next((k for k, s in enumerate(seq) if s[3] >= e["t"]), None)
        if not os.path.exists(f) or k is None:
            continue
        pcm = np.frombuffer(open(f, "rb").read(), "<i2").astype(np.float32)
        at = int((lead_s + k / FPS) * rate)
        track[at:at + len(pcm)] += pcm[: len(track) - at]
        placed += 1
    if not placed:
        return None
    import wave
    with wave.open(path, "wb") as w:
        w.setnchannels(1); w.setsampwidth(2); w.setframerate(rate)
        w.writeframes(np.clip(track * 0.8, -32768, 32767).astype("<i2").tobytes())
    return path


def encode(frames_dir, out, fps, audio=None):
    extra = ["-i", audio, "-c:a", "aac", "-b:a", "128k", "-shortest"] if audio else []
    subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-framerate", str(fps), "-i", f"{frames_dir}/%05d.png", *extra,
                    "-c:v", "libx264", "-pix_fmt", "yuv420p", "-crf", "18", "-preset", "slow",
                    "-movflags", "+faststart", out], check=True)


def gif(frames_dir, out, fps, width):
    pal = f"{frames_dir}/palette.png"
    vf = f"fps={fps},scale={width}:-1:flags=lanczos"
    subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-framerate", str(FPS), "-i", f"{frames_dir}/%05d.png",
                    "-vf", f"{vf},palettegen=stats_mode=diff", pal], check=True)
    subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-framerate", str(FPS), "-i", f"{frames_dir}/%05d.png", "-i", pal,
                    "-lavfi", f"{vf}[x];[x][1:v]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle", out], check=True)


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--take", default="build/launch/take")
    p.add_argument("--out", default="docs/launch/media")
    p.add_argument("--layouts", default="post,wide,square")
    p.add_argument("--no-video", action="store_true", help="stills only")
    p.add_argument("--sounds", default=None, help="the app's .snd files, mixed in where the take played them "
                   "(default: bar-app/src/sounds, or prototypes/<app>/bar-app/src/sounds)")
    a = p.parse_args()
    take = json.load(open(f"{a.take}/timeline.json"))
    global STORY
    STORY = STORIES[take.get("story", "clawback")]
    slug = take.get("story", "clawback")
    if a.sounds is None:
        a.sounds = "bar-app/src/sounds" if slug == "clawback" else f"prototypes/{slug}/bar-app/src/sounds"
    os.makedirs(a.out, exist_ok=True)
    seq = plan(take, FPS)
    load = functools.lru_cache(maxsize=64)(lambda kind, i: Image.open(f"{a.take}/{kind}{i:05d}.png").copy())
    # The app's front at its most telling moment is the face of the title and end cards.
    ledger = [i for i, c, _, _ in seq if c == STORY["face"]][-1]

    for layout in a.layouts.split(","):
        cv = Canvas(layout)
        tmp = tempfile.mkdtemp()
        n = 0

        def put(img, times=1):
            nonlocal n
            for _ in range(times):
                img.save(f"{tmp}/{n:05d}.png", compress_level=1)
                n += 1

        lead_s = 2.0
        head, sub = STORY["title"]
        title = cv.card([(head, cv.f_head, INK), (sub, cv.f_sub, MUTED)], load("f", ledger))
        put(title, int(FPS * lead_s))
        last = None
        for i, scene, t, _ in seq:
            key = (i, scene, min(t, 0.35) if t < 0.35 else 1)
            if key != last:
                img = cv.frame(load("f", i), load("b", i), scene, t)
                last = key
            put(img)
        head, *subs = STORY["end"]
        end = cv.card([(head, cv.f_head, INK)] + [(t, cv.f_sub, MUTED) for t in subs], load("f", ledger))
        put(end, int(FPS * 3.0))

        # Stills for each layout: the cover (debrief) and the answer moment.
        for spec in STORY["stills"]:  # "scene" or "scene@0.4": how far into the scene to take it
            name, _, at = spec.partition("@")
            idx = [k for k, (_, c, _, _) in enumerate(seq) if c == name]
            k = idx[int(len(idx) * float(at or 0.75))]
            i, c, _, _ = seq[k]
            cv.frame(load("f", i), load("b", i), c, 1.0).save(f"{a.out}/{slug}-still-{layout}-{name}.png", optimize=True)
        title.save(f"{a.out}/{slug}-still-{layout}-title.png", optimize=True)
        if not a.no_video:
            audio = soundtrack(take.get("events", []), seq, lead_s, n / FPS, a.sounds, f"{tmp}/sound.wav")
            encode(tmp, f"{a.out}/{slug}-{layout}.mp4", FPS, audio)
            if layout == "wide":
                gif(tmp, f"{a.out}/{slug}-demo.gif", 15, 960)
        shutil.rmtree(tmp)
        print(layout, n, "frames")

    # Front-only GIF at LED look, for places that show small media (README, Discord).
    tmp = tempfile.mkdtemp()
    for k, (i, _, _, _) in enumerate(seq):
        render_front(load("f", i), 8).save(f"{tmp}/{k:05d}.png", compress_level=1)
    if not a.no_video:
        gif(tmp, f"{a.out}/{slug}-front.gif", 15, 576)
    shutil.rmtree(tmp)


if __name__ == "__main__":
    main()
