// Text measuring and wrapping for the Bar's bitmap fonts, printable ASCII only (debrief.ts already folds text to it).
//
// Advances come from the font maps in @busy-app/busy-lib (Utils/font/maps), one character per glyph: the advance in
// pixels is the char code minus 48, for codes 32..126. Four short strings instead of the full maps keep the heap small.

export type Font = "small" | "normal" | "bold" | "large";

const ADVANCES: Record<Font, string> = {
  small: "22464552334423234344444444234444555555555245465555554546444333444444443442342644443434464444245",
  normal: "53466872334634456666666666234646866666666456586666666668666353655555555554454655554555666554346",
  bold: "54489982444734467777777777235757:777766775676:877777778;777464755666666665565866665666787665456",
  large: "63498:92446634467577777777235656:877877884777:887877888:8873636666666656644648666656566:6664248",
};

export const LINE_HEIGHT: Record<Font, number> = { small: 9, normal: 11, bold: 11, large: 13 };

function advance(font: Font, code: number): number {
  const table = ADVANCES[font];
  const at = code - 32;
  return at >= 0 && at < table.length ? table.charCodeAt(at) - 48 : table.charCodeAt(31) - 48;
}

/** Width of `text` in pixels, letter spacing included. */
export function width(text: string, font: Font): number {
  let w = 0;
  for (let i = 0; i < text.length; i++) w += advance(font, text.charCodeAt(i));
  return w;
}

/** The longest start of `text` that fits `max` pixels, cut at a space when there is one. */
function fit(text: string, font: Font, max: number): number {
  let w = 0;
  let space = -1;
  for (let i = 0; i < text.length; i++) {
    w += advance(font, text.charCodeAt(i));
    if (w > max) return space > 0 ? space : Math.max(1, i);
    if (text.charAt(i) === " ") space = i;
  }
  return text.length;
}

/**
 * Splits `text` into at most `lines` lines that fit `max` pixels. The last line keeps the rest of the text, which
 * may be wider than `max`: the caller lets it scroll. Never allocates more than `lines` strings.
 */
export function wrap(text: string, font: Font, max: number, lines: number): string[] {
  const out: string[] = [];
  let rest = text;
  while (rest.length > 0 && out.length < lines - 1) {
    const n = fit(rest, font, max);
    if (n >= rest.length) break;
    out.push(rest.slice(0, n).replace(/ +$/, ""));
    rest = rest.slice(n).replace(/^ +/, "");
  }
  if (rest.length > 0) out.push(rest);
  return out;
}

/** Cuts `text` to `max` pixels, ending in "..." when it was cut. */
export function clip(text: string, font: Font, max: number): string {
  if (width(text, font) <= max) return text;
  const dots = width("...", font);
  let w = 0;
  for (let i = 0; i < text.length; i++) {
    w += advance(font, text.charCodeAt(i));
    if (w > max - dots) return `${text.slice(0, i).replace(/ +$/, "")}...`;
  }
  return text;
}
