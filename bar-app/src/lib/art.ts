// Clawback's look: palette, packaged animations and sounds, and the small icons drawn on the back screen.
// The animations and sounds are made by art/build.py; see docs/design/README.md for the reasoning.

/** Front (colour) palette. Status colour goes on one element only; other text stays white or gray. */
export const FRONT = {
  text: "#FFFFFFFF",
  dim: "#A0A0A0FF",
  ask: "#FFC400FF",
  warn: "#FFC400FF",
  good: "#4CD964FF",
  pinch: "#E8453CFF",
} as const;

/** Back palette: the back screen shows 16 grays, so meaning never rides on colour alone. */
export const BACK = {
  text: "#FFFFFFFF",
  dim: "#AAAAAAFF",
  faint: "#666666FF",
  track: "#333333FF",
} as const;

/** Sections of every character's animations (characters.ts). idle, alert and sleep loop; snip and cheer play once. */
export type Mood = "idle" | "alert" | "sleep" | "snip" | "cheer";
/** How long each one-shot plays (frames / 8 fps), so the mood's loop can take over right after it. */
export const SHOT_MS: Partial<Record<Mood, number>> = { snip: 1000, cheer: 1250 };

export type Sound = "ask" | "sent" | "dismiss" | "focus" | "clear";
export function soundPath(sound: Sound): string {
  return `sounds/${sound}.snd`;
}

/** XPM2 from rows: "W" white, "M" mid gray, "D" dark gray, "." transparent. Light from the top right. */
function xpm(rows: readonly string[]): string {
  const w = rows[0]!.length;
  return ["! XPM2", `${w} ${rows.length} 4 1`, ". c none", "W c #FFFFFF", "M c #AAAAAA", "D c #555555", ...rows].join("\n");
}

/** A speech bubble with a question mark cut out: an agent asks you something. 10x9. */
export const ICON_ASK = xpm([
  ".MMMMMMWW.",
  "MMMM..MMWW",
  "MMM.MM.MWW",
  "MMMMMM.MMW",
  "MMMMM.MMMM",
  "DMMMMMMMMM",
  "DMMMM.MMMM",
  ".DDDDDDDD.",
  ".DD.......",
]);

/** An envelope: a message an agent held while you focused. 10x8. */
export const ICON_HELD = xpm([
  "MMMMMMMMWW",
  ".MMMMMMM.W",
  "M.MMMMM.MW",
  "MM.MMM.MMW",
  "MMM...MMMW",
  "MMMMMMMMMM",
  "DMMMMMMMMM",
  "DDDDDDDDDD",
]);

/** A clock: a suggested focus block. 9x9, drawn with the midpoint-circle steps (3, 2, 1, 1). */
export const ICON_NEXT = xpm([
  "...MMW...",
  ".MMM.MWW.",
  ".MMM.MMW.",
  "MMMM.MMMW",
  "MMMM...MM",
  "DMMMMMMMM",
  ".DMMMMMM.",
  ".DDMMMMM.",
  "...DDD...",
]);

/** A check mark: everything handled. 9x7, diagonals as 2 px steps. */
export const ICON_DONE = xpm([
  "........W",
  ".......WW",
  "......WW.",
  "W....WW..",
  "WW..WW...",
  ".WWWW....",
  "..WW.....",
]);
