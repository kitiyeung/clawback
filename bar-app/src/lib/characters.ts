// The characters for the `character` setting. Each is a pair of packaged animations made by art/build.py from the
// pixel grids in art/sprites.py: a 16x16 colour one for the front, and the same frames at 2x in grays for the back.
// All of them have the same sections (see Mood in art.ts), so the views treat them alike.

export type CharacterName = "crab" | "octopus" | "robot";

export const CHARACTER_NAMES: readonly CharacterName[] = ["crab", "octopus", "robot"];

/** Animation file names, without the folder: `<name>.anim` on the front, `<name>_back.anim` on the back. */
export const CHARACTERS: Record<CharacterName, string> = {
  // Pinch, a red crab with claws: the Clawback mascot.
  crab: "pinch",
  // A violet octopus with curling arms.
  octopus: "octopus",
  // A small teal robot whose antenna light blinks.
  robot: "robot",
};

export function animationOf(name: CharacterName, display: "front" | "back"): string {
  const file = CHARACTERS[name] ?? CHARACTERS.crab;
  return `animations/${file}${display === "back" ? "_back" : ""}.anim`;
}
