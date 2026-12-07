"""Makes the plugin's ClawHub/OpenClaw artwork from Pinch, the Bar app's crab (bar-app/art/sprites.py).

  assets/icon.png      512x512 identity icon for catalogs and install cards
  assets/activity.svg  monochrome 16x16 glyph for tool calls in chat (one path, currentColor)

Run from anywhere: python3 openclaw-plugin/scripts/make-assets.py  (needs Pillow)
"""
import pathlib
import sys

from PIL import Image, ImageDraw

HERE = pathlib.Path(__file__).resolve().parent
ROOT = HERE.parent.parent
sys.path.insert(0, str(ROOT / "bar-app" / "art"))
import sprites  # noqa: E402

OUT = HERE.parent / "assets"
OUT.mkdir(exist_ok=True)
rows = sprites.crab(eyes="open", left="open", right="open")

# Icon: the 16x16 sprite at 26 px per pixel, centred on a dark rounded tile so it reads on light and dark themes.
SIZE, CELL = 512, 26
img = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
ImageDraw.Draw(img).rounded_rectangle((0, 0, SIZE - 1, SIZE - 1), radius=96, fill=(0x16, 0x16, 0x1A, 0xFF))
off = (SIZE - 16 * CELL) // 2
draw = ImageDraw.Draw(img)
for y, row in enumerate(rows):
    for x, ch in enumerate(row):
        rgba = sprites.FRONT[ch]
        if rgba[3]:
            draw.rectangle((off + x * CELL, off + y * CELL, off + (x + 1) * CELL - 1, off + (y + 1) * CELL - 1), fill=rgba)
img.save(OUT / "icon.png", optimize=True)

# Activity glyph: every lit pixel, as horizontal runs.
cmds = []
for y, row in enumerate(rows):
    x = 0
    while x < 16:
        if row[x] != ".":
            start = x
            while x < 16 and row[x] != ".":
                x += 1
            cmds.append(f"M{start} {y}h{x - start}v1h-{x - start}z")
        else:
            x += 1
svg = (
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" fill="currentColor" shape-rendering="crispEdges">'
    f'<path d="{"".join(cmds)}"/></svg>\n'
)
(OUT / "activity.svg").write_text(svg)
print(f"icon.png {SIZE}x{SIZE}, activity.svg {len(cmds)} runs, {len(svg)} bytes")
