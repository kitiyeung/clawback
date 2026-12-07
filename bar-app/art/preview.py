"""Renders frames to a scaled preview sheet, for review only."""
import sys
from PIL import Image

sys.path.insert(0, __import__("os").path.dirname(__file__))
from sprites import FRONT, sections, W, H  # noqa: E402

SCALE = 8


def sheet(frames, path, bg=(0, 0, 0, 255), per_row=16):
    rows = (len(frames) + per_row - 1) // per_row
    img = Image.new("RGBA", (per_row * (W + 2) * SCALE, rows * (H + 2) * SCALE), (40, 40, 40, 255))
    for i, f in enumerate(frames):
        ox = (i % per_row) * (W + 2) * SCALE
        oy = (i // per_row) * (H + 2) * SCALE
        for y, row in enumerate(f):
            for x, ch in enumerate(row):
                c = FRONT[ch] if FRONT[ch][3] else bg
                for yy in range(SCALE):
                    for xx in range(SCALE):
                        img.putpixel((ox + x * SCALE + xx, oy + y * SCALE + yy), c)
    img.save(path)


if __name__ == "__main__":
    frames, secs = sections()
    # One representative frame per section, plus all of them.
    picks = []
    for s in secs:
        seen = []
        for f in frames[s["start"]: s["end"] + 1]:
            if f not in seen:
                seen.append(f)
        picks.extend(seen)
    sheet(picks, sys.argv[1] if len(sys.argv) > 1 else "/tmp/preview.png", per_row=8)
