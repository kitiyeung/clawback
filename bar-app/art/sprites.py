"""Pixel art for Clawback, as text grids. One character per pixel.

The character is Pinch, a small crab who holds things for you while you focus and hands them back after.
Light comes from the top right (BUSY's icon guidelines): highlight top/right, shadow bottom/left.
"""

# Front palette (RGBA). '.' is transparent.
FRONT = {
    ".": (0, 0, 0, 0),
    "H": (0xFF, 0x9A, 0x6B, 0xFF),  # shell highlight
    "B": (0xE8, 0x45, 0x3C, 0xFF),  # shell base (the app's red)
    "S": (0x93, 0x22, 0x1C, 0xFF),  # shell shadow
    "W": (0xFF, 0xFF, 0xFF, 0xFF),  # eye white
    "Y": (0xFF, 0xC4, 0x00, 0xFF),  # alert eye (amber)
    "Z": (0x8F, 0xB8, 0xFF, 0xFF),  # sleep z (soft blue)
    "G": (0x4C, 0xD9, 0x64, 0xFF),  # sparkle (green, success)
    "s": (0xFF, 0xE0, 0x8A, 0xFF),  # sparkle (warm white)
}

W, H = 16, 16

# Body: rows 8..15. Eyes on stalks at rows 5..7. Claws at rows 0..8, left x0..4 and right x11..15.
BODY = [
    "................",
    "................",
    "................",
    "................",
    "................",
    "................",
    "................",
    "....HHHHHHHH....",
    "...BBBBBBBBHH...",
    "..SBBBBBBBBBHH..",
    "..SBBBBBBBBBBH..",
    "...SBBBBBBBBB...",
    "....SSSSSSSS....",
    "...S.S.SS.S.S...",
    "..S..S....S..S..",
    "................",
]


def blank():
    return [list("." * W) for _ in range(H)]


def stamp(grid, rows, x, y):
    for dy, row in enumerate(rows):
        for dx, ch in enumerate(row):
            if ch == "." or not (0 <= y + dy < H and 0 <= x + dx < W):
                continue
            grid[y + dy][x + dx] = ch
    return grid


def shift(rows, dy):
    """Moves a whole grid up (dy < 0) or down."""
    out = ["." * W] * H
    out = [list(r) for r in out]
    for y, row in enumerate(rows):
        if 0 <= y + dy < H:
            out[y + dy] = list(row)
    return ["".join(r) for r in out]


# Eyes on stalks, 2 px apart from each other. Each variant is 3 rows placed at (5, 5).
EYE_VARIANTS = {
    "open": ["W....W", "W....W", "S....S"],
    "blink": ["......", "W....W", "S....S"],
    "alert": ["Y....Y", "Y....Y", "S....S"],
    "happy": ["......", "W....W", "S....S"],
    "sleep": ["......", "......", "S....S"],
}

# Claws. Each is 5 wide x 6 tall, drawn for the left side; the right side is mirrored with tones swapped so the
# light still comes from the top right.
CLAW = {
    "open": [
        ".BH..",
        "B..H.",
        "SB.B.",
        ".SBB.",
        "..SB.",
        "...S.",
    ],
    "closed": [
        ".BH..",
        "BBBH.",
        "SBBB.",
        ".SBB.",
        "..SB.",
        "...S.",
    ],
    "up": [
        "B..H.",
        "SB.B.",
        ".SBB.",
        "..SB.",
        "..SB.",
        "...S.",
    ],
}


def mirror(rows):
    swap = {"H": "S", "S": "H"}
    return ["".join(swap.get(c, c) for c in reversed(r)) for r in rows]


def crab(eyes="open", left="open", right="open", lift_left=0, lift_right=0, dy=0, extra=None):
    g = blank()
    stamp(g, BODY, 0, 0)
    stamp(g, EYE_VARIANTS[eyes], 5, 4)
    # Claws sit beside the body; arms join at row 9.
    stamp(g, CLAW[left], 0, 3 - lift_left)
    stamp(g, mirror(CLAW[right]), 11, 3 - lift_right)
    rows = ["".join(r) for r in g]
    if dy:
        rows = shift(rows, dy)
    if extra:
        g = [list(r) for r in rows]
        for x, y, ch in extra:
            if 0 <= x < W and 0 <= y < H:
                g[y][x] = ch
        rows = ["".join(r) for r in g]
    return rows


def sections():
    """Frames and sections of the front animation. Played by the firmware, so it costs the app nothing per frame."""
    frames = []
    secs = []

    def add(name, seq):
        start = len(frames)
        frames.extend(seq)
        secs.append({"name": name, "start": start, "end": len(frames) - 1})

    base = crab()
    # idle: calm. Mostly still, a slow breath (claws tick), one blink, a glance. 8 fps, 32 frames = 4 s loop.
    idle = [base] * 10 + [crab(eyes="blink")] * 1 + [base] * 9 + [crab(left="closed")] * 2 + [base] * 2
    idle += [crab(right="closed")] * 2 + [base] * 6
    add("idle", idle)

    # alert: something waits for you. Claws up, waving in turn, amber eyes. 16 frames = 2 s loop.
    a1 = crab(eyes="alert", left="up", right="open", lift_left=1)
    a2 = crab(eyes="alert", left="open", right="up", lift_right=1)
    a0 = crab(eyes="alert")
    add("alert", [a1] * 4 + [a0] * 2 + [a2] * 4 + [a0] * 6)

    # snip: one-shot after an answer or dismiss. Both claws snap shut twice.
    c = crab(left="closed", right="closed")
    o = crab()
    add("snip", [c, c, o, c, c, o, o, o])

    # cheer: one-shot when the list is empty. A hop with claws up and a sparkle.
    up = crab(eyes="happy", left="up", right="up", lift_left=1, lift_right=1)
    hop = crab(eyes="happy", left="up", right="up", lift_left=1, lift_right=1, dy=-1,
               extra=[(7, 1, "s"), (8, 0, "s"), (8, 2, "s"), (9, 1, "s")])
    add("cheer", [up, hop, hop, up, up, hop, hop, up, crab(eyes="happy"), crab(eyes="happy")])

    # sleep: offline or waiting for the plugin. Eyes shut, a z drifts up. 16 frames = 2 s loop.
    s = crab(eyes="sleep", left="closed", right="closed")
    z = [s] * 4
    z += [crab(eyes="sleep", left="closed", right="closed", extra=[(12, 4, "Z")])] * 4
    z += [crab(eyes="sleep", left="closed", right="closed", extra=[(13, 2, "Z"), (12, 4, "Z")])] * 4
    z += [crab(eyes="sleep", left="closed", right="closed", extra=[(14, 0, "Z"), (13, 2, "Z")])] * 4
    add("sleep", z)
    return frames, secs


# ---- More characters for the `character` setting. Same sections and timing as Pinch, own palettes. ----

OCTOPUS = {**FRONT, "H": (0xD2, 0xA8, 0xFF, 0xFF), "B": (0xA1, 0x5C, 0xE8, 0xFF), "S": (0x5E, 0x2A, 0x9E, 0xFF)}
ROBOT = {**FRONT, "H": (0x8C, 0xF0, 0xF0, 0xFF), "B": (0x36, 0xC2, 0xC2, 0xFF), "S": (0x1A, 0x6E, 0x6E, 0xFF),
         "A": (0xFF, 0xD4, 0x00, 0xFF), "a": (0x6E, 0x5C, 0x10, 0xFF)}

OCTO_HEAD = [
    "................",
    "......BBBH......",
    "....BBBBBBHH....",
    "...BBBBBBBBHH...",
    "...BBBBBBBBBH...",
    "..SBBBBBBBBBBH..",
    "..SB{e}BBBB{e}BH..",
    "..SB{e}BBBB{e}BH..",
    "..SBBBBBBBBBBB..",
    "...SBBBBBBBBB...",
]
OCTO_EYES = {"open": ("WW", "WW"), "alert": ("YY", "YY"), "blink": ("BB", "WW"), "happy": ("WW", "BB"),
             "sleep": ("BB", "SS")}
OCTO_LEGS = {
    "a": [
        "..SB.SB..BS.BH..",
        ".SB..SB..BS..BH.",
        ".SB.SB....BS.BH.",
        "..SB.S....S.BH..",
        "...S........H...",
        "................",
    ],
    "b": [
        "..SB.SB..BS.BH..",
        "..SB.SB..BS.BH..",
        ".SB..SB..BS..BH.",
        ".S..SB....BS..H.",
        "....S......S....",
        "................",
    ],
    "curl": [
        "..SBSB....BSBH..",
        "...SB.SBBS.BH...",
        "....SSB..BHH....",
        "................",
        "................",
        "................",
    ],
}
# Outer arms raised beside the head (alert/cheer): drawn over rows 4..9.
OCTO_ARM_L = [(1, 9, "S"), (1, 8, "B"), (0, 7, "B"), (0, 6, "S"), (1, 5, "B"), (2, 10, "S")]
OCTO_ARM_R = [(14, 9, "B"), (14, 8, "H"), (15, 7, "H"), (15, 6, "B"), (14, 5, "H"), (13, 10, "B")]


def octopus(eyes="open", legs="a", arms=(), dy=0, extra=None):
    top, bottom = OCTO_EYES[eyes]
    head = [r.replace("{e}", top, 1).replace("{e}", top, 1) if i == 6 else r for i, r in enumerate(OCTO_HEAD)]
    head = [r.replace("{e}", bottom, 1).replace("{e}", bottom, 1) if i == 7 else r for i, r in enumerate(head)]
    legs_rows = OCTO_LEGS[legs]
    if legs == "curl":
        rows = ["." * W] + head[1:] + legs_rows
    else:
        rows = head + legs_rows
    rows = rows[:H]
    g = [list(r) for r in rows]
    pts = []
    if "l" in arms:
        pts += OCTO_ARM_L
    if "r" in arms:
        pts += OCTO_ARM_R
    for x, y, ch in pts + (extra or []):
        g[y][x] = ch
    rows = ["".join(r) for r in g]
    return shift(rows, dy) if dy else rows


def octopus_sections():
    frames, secs = [], []

    def add(name, seq):
        start = len(frames)
        frames.extend(seq)
        secs.append({"name": name, "start": start, "end": len(frames) - 1})

    a, b = octopus(legs="a"), octopus(legs="b")
    add("idle", [a] * 6 + [b] * 6 + [a] * 4 + [octopus(eyes="blink")] + [a] * 3 + [b] * 6 + [a] * 6)
    add("alert", [octopus(eyes="alert", arms="l")] * 4 + [octopus(eyes="alert")] * 2
        + [octopus(eyes="alert", arms="r", legs="b")] * 4 + [octopus(eyes="alert")] * 6)
    c = octopus(legs="curl", dy=1)
    add("snip", [c, c, a, c, c, a, a, a])
    up = octopus(eyes="happy", arms="lr")
    hop = octopus(eyes="happy", arms="lr", dy=-1, extra=[(7, 1, "s"), (8, 0, "s"), (8, 2, "s"), (9, 1, "s")])
    add("cheer", [up, hop, hop, up, up, hop, hop, up, octopus(eyes="happy"), octopus(eyes="happy")])
    s = octopus(eyes="sleep", legs="b")
    add("sleep", [s] * 4 + [octopus(eyes="sleep", legs="b", extra=[(13, 4, "Z")])] * 4
        + [octopus(eyes="sleep", legs="b", extra=[(14, 2, "Z"), (13, 4, "Z")])] * 4
        + [octopus(eyes="sleep", legs="b", extra=[(15, 0, "Z"), (14, 2, "Z")])] * 4)
    return frames, secs


ROBO = [
    ".......{a}........",
    ".......S........",
    "...HHHHHHHHHH...",
    "..SBBBBBBBBBBH..",
    "..SB{e}BBBB{e}BH..",
    "..SB{e}BBBB{e}BH..",
    "..SBBBBBBBBBBH..",
    "..SBB{m}BBH..",
    "..SSSSSSSSSSSS..",
    ".....SBBBBH.....",
    "....SBBBBBBH....",
    "....SBBBBBBH....",
    "....SSSSSSSS....",
    "....SS....SH....",
    "....SS....SH....",
    "................",
]
ROBO_EYES = {"open": ("WW", "WW"), "alert": ("YY", "YY"), "blink": ("BB", "WW"), "happy": ("WW", "BB"),
             "sleep": ("BB", "SS"), "squint": ("BB", "WB")}
ROBO_MOUTH = {"flat": "SSSSSS", "smile": "SBBBBS", "o": "BBSSBB"}
ARMS_DOWN = [(3, 10, "S"), (3, 11, "S"), (12, 10, "H"), (12, 11, "H")]
ARMS_UP_L = [(3, 9, "S"), (2, 8, "S"), (1, 7, "S")]
ARMS_UP_R = [(12, 9, "H"), (13, 8, "H"), (14, 7, "H")]


def robot(eyes="open", mouth="flat", antenna="A", arms="", dy=0, extra=None):
    top, bottom = ROBO_EYES[eyes]
    rows = []
    for i, r in enumerate(ROBO):
        r = r.replace("{a}", antenna)
        if i == 4:
            r = r.replace("{e}", top)
        if i == 5:
            r = r.replace("{e}", bottom)
        r = r.replace("{m}", ROBO_MOUTH[mouth])
        rows.append(r)
    g = [list(r) for r in rows]
    pts = []
    pts += ARMS_UP_L if "l" in arms else ARMS_DOWN[:2]
    pts += ARMS_UP_R if "r" in arms else ARMS_DOWN[2:]
    for x, y, ch in pts + (extra or []):
        g[y][x] = ch
    rows = ["".join(r) for r in g]
    return shift(rows, dy) if dy else rows


def robot_sections():
    frames, secs = [], []

    def add(name, seq):
        start = len(frames)
        frames.extend(seq)
        secs.append({"name": name, "start": start, "end": len(frames) - 1})

    on, off = robot(), robot(antenna="a")
    add("idle", [on] * 8 + [off] * 8 + [on] * 4 + [robot(eyes="blink")] + [on] * 3 + [off] * 8)
    add("alert", [robot(eyes="alert", mouth="o", arms="l")] * 4 + [robot(eyes="alert", mouth="o", antenna="a")] * 2
        + [robot(eyes="alert", mouth="o", arms="r")] * 4 + [robot(eyes="alert", mouth="o", antenna="a")] * 6)
    sq = robot(eyes="squint", mouth="smile")
    add("snip", [sq, sq, on, sq, sq, on, on, on])
    up = robot(eyes="happy", mouth="smile", arms="lr")
    hop = robot(eyes="happy", mouth="smile", arms="lr", dy=-1, extra=[(3, 1, "s"), (2, 0, "s"), (2, 2, "s"), (1, 1, "s")])
    add("cheer", [up, hop, hop, up, up, hop, hop, up, robot(eyes="happy", mouth="smile"), robot(eyes="happy", mouth="smile")])
    s = robot(eyes="sleep", antenna="a")
    add("sleep", [s] * 4 + [robot(eyes="sleep", antenna="a", extra=[(13, 4, "Z")])] * 4
        + [robot(eyes="sleep", antenna="a", extra=[(14, 2, "Z"), (13, 4, "Z")])] * 4
        + [robot(eyes="sleep", antenna="a", extra=[(15, 0, "Z"), (14, 2, "Z")])] * 4)
    return frames, secs
