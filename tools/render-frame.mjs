// Turns what an app drew on the fake Bar into something a person can read: an element list, ASCII art, or a PNG.
//
// APPROXIMATE. The Bar's own fonts are not reproduced: "small" and the bigger fonts use a classic 5x7 bitmap font,
// "tiny" a 3x5 reduction of it, both proportional. Colours are blended on black; the back screen is shown in gray, as
// on the Bar. Good for reviewing layout, overlaps and what text lands on which screen; for pixel truth use the
// emulator (tools/emu-e2e.mjs). No dependencies: the PNG encoder is node:zlib plus a CRC.
import { deflateSync } from "node:zlib";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const SIZE = { front: { width: 72, height: 16 }, back: { width: 160, height: 80 } };

// Classic 5x7 font, column bytes (bit 0 at the top), ASCII 0x20..0x7E.
const F57 = (
  "0000000000 00005f0000 0007000700 147f147f14 242a7f2a12 2313086462 3649552250 0005030000 001c224100 0041221c00 " +
  "082a1c2a08 08083e0808 0050300000 0808080808 0060600000 2010080402 3e5149453e 00427f4000 4261514946 2141454b31 " +
  "1814127f10 2745454539 3c4a494930 0171090503 3649494936 064949291e 0036360000 0056360000 0008142241 1414141414 " +
  "4122140800 0201510906 324979413e 7e1111117e 7f49494936 3e41414122 7f4141221c 7f49494941 7f09090101 3e41415132 " +
  "7f0808087f 00417f4100 2040413f01 7f08142241 7f40404040 7f0204027f 7f0408107f 3e4141413e 7f09090906 3e4151215e " +
  "7f09192946 4649494931 01017f0101 3f4040403f 1f2040201f 7f2018207f 6314081463 0304780403 6151494543 00007f4141 " +
  "0204081020 41417f0000 0402010204 4040404040 0001020400 2054545478 7f48444438 3844444420 384444487f 3854545418 " +
  "087e090102 081454543c 7f08040478 00447d4000 2040443d00 007f102844 00417f4000 7c0418047c 7c08040478 3844444438 " +
  "7c14141408 081414187c 7c08040408 4854545420 043f444020 3c4040207c 1c2040201c 3c4030403c 4428102844 0c5050503c " +
  "4464544c44 0008364100 00007f0000 0041360800 0201020402"
).split(" ");

/** Columns of one glyph as bit arrays, empty side columns trimmed (proportional). */
function glyph(ch, tiny) {
  const code = ch.charCodeAt(0);
  const hex = F57[code - 32] ?? F57["?".charCodeAt(0) - 32];
  let cols = [];
  for (let i = 0; i < 5; i++) cols.push(parseInt(hex.slice(i * 2, i * 2 + 2), 16));
  if (ch === " ") return { cols: tiny ? [0, 0] : [0, 0, 0], height: tiny ? 5 : 7 };
  if (tiny) {
    // 5x7 -> 3x5: keep columns 0, 2, 4 (OR-ing neighbours so thin strokes survive) and rows 0, 2, 3, 4, 6.
    const rows = [0, 2, 3, 4, 6];
    const merged = [cols[0] | cols[1], cols[2], cols[3] | cols[4]];
    cols = merged.map((c) => rows.reduce((acc, r, i) => acc | (((c >> r) & 1) << i), 0));
  } else if (!"MWmw@#%1".includes(ch)) {
    // The Bar's small font is about 4 pixels wide: fold the middle columns, except where that loses the letter.
    cols = [cols[0], cols[1] | cols[2], cols[3], cols[4]];
  }
  while (cols.length > 1 && cols[0] === 0) cols.shift();
  while (cols.length > 1 && cols[cols.length - 1] === 0) cols.pop();
  return { cols, height: tiny ? 5 : 7 };
}

function fontOf(name) {
  const tiny = name === "tiny" || name === "superscript";
  return { tiny, height: tiny ? 5 : 7, lineHeight: tiny ? 6 : 8 };
}

export function textWidth(text, font = "small") {
  const { tiny } = fontOf(font);
  let w = 0;
  for (const ch of text) w += glyph(ch, tiny).cols.length + 1;
  return Math.max(0, w - 1);
}

function parseColor(c, fallback = "#FFFFFFFF") {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})?$/i.exec(c ?? fallback) ?? /^#(..)(..)(..)(..)$/.exec(fallback);
  return [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16), m[4] === undefined ? 255 : parseInt(m[4], 16)];
}

function anchor(align, x, y, w, h) {
  const a = align ?? "top_left";
  const [v, hz] = a === "center" ? ["mid", "mid"] : a.split("_");
  const left = hz === "left" ? x : hz === "right" ? x - w : x - Math.floor(w / 2);
  const top = v === "top" ? y : v === "bottom" ? y - h : y - Math.floor(h / 2);
  return [left, top];
}

/** A canvas of RGB pixels for one display. */
function canvasOf(display) {
  const { width, height } = SIZE[display];
  const px = new Uint8Array(width * height * 3);
  const put = (x, y, [r, g, b, a], clip) => {
    if (x < 0 || y < 0 || x >= width || y >= height) return;
    if (clip && (x < clip.x0 || x >= clip.x1)) return;
    const i = (y * width + x) * 3;
    const k = a / 255;
    px[i] = Math.round(px[i] * (1 - k) + r * k);
    px[i + 1] = Math.round(px[i + 1] * (1 - k) + g * k);
    px[i + 2] = Math.round(px[i + 2] * (1 - k) + b * k);
  };
  return { width, height, px, put };
}

function drawText(cv, e) {
  const font = fontOf(e.font);
  const color = parseColor(e.color);
  const text = String(e.text ?? "");
  const full = textWidth(text, e.font);
  const w = e.width ? Math.min(e.width, full) : full;
  const [left, top] = anchor(e.align, e.x ?? 0, e.y ?? 0, w, font.lineHeight);
  const clip = e.width ? { x0: left, x1: left + e.width } : null;
  let x = left;
  for (const ch of text) {
    const g = glyph(ch >= " " && ch <= "~" ? ch : "?", font.tiny);
    g.cols.forEach((col, cx) => {
      for (let r = 0; r < g.height; r++) if ((col >> r) & 1) cv.put(x + cx, top + 1 + r, color, clip);
    });
    x += g.cols.length + 1;
  }
}

function drawRect(cv, e) {
  const [left, top] = anchor(e.align, e.x ?? 0, e.y ?? 0, e.width, e.height);
  const fill = e.fill ?? "none";
  const border = e.border_width ?? 1;
  const fillColor = parseColor(e.fill_colors?.[0]);
  const borderColor = parseColor(e.border_color);
  for (let y = 0; y < e.height; y++)
    for (let x = 0; x < e.width; x++) {
      const edge = x < border || y < border || x >= e.width - border || y >= e.height - border;
      if (edge) cv.put(left + x, top + y, borderColor);
      else if (fill !== "none") cv.put(left + x, top + y, fillColor);
    }
}

function drawXpm(cv, e) {
  const lines = String(e.data).split("\n");
  const [w, h, n, cpp] = lines[1].trim().split(/\s+/).map(Number);
  const colors = new Map();
  for (let i = 0; i < n; i++) {
    const line = lines[2 + i];
    const key = line.slice(0, cpp);
    const value = line.slice(cpp).trim().split(/\s+/).pop();
    colors.set(key, value === "none" ? null : parseColor(value.length === 7 ? `${value}FF` : value));
  }
  const [left, top] = anchor(e.align, e.x ?? 0, e.y ?? 0, w, h);
  for (let y = 0; y < h; y++) {
    const row = lines[2 + n + y] ?? "";
    for (let x = 0; x < w; x++) {
      const c = colors.get(row.slice(x * cpp, x * cpp + cpp));
      if (c) cv.put(left + x, top + y, c);
    }
  }
}

const ASSETS = fileURLToPath(new URL("../bar-app/src/", import.meta.url));

/**
 * An animation element, drawn as the first frame of its section. Reads the app's .anim ("bicycle1", as
 * bar-app/art/build.py writes it): every section starts on a keyframe of raw pixels, BGRA8888 or two 4-bit grays a byte.
 */
function drawAnim(cv, e) {
  let buf;
  try {
    buf = readFileSync(ASSETS + e.path);
  } catch {
    return;
  }
  const [w, h, mode] = [buf[9], buf[10], buf[11]];
  const sections = buf.readUInt32LE(26);
  let at = 34;
  let offset = null;
  for (let i = 0; i < sections; i++) {
    const end = buf.indexOf(0, at + 12);
    const name = buf.toString("latin1", at + 12, end);
    if (offset === null || name === (e.section ?? "default")) offset = buf.readUInt32LE(at + 8);
    at = end + 1;
  }
  const px = offset + 5;
  for (let i = 0; i < w * h; i++) {
    let c;
    if (mode === 2) c = [buf[px + i * 4 + 2], buf[px + i * 4 + 1], buf[px + i * 4], buf[px + i * 4 + 3]];
    else {
      const byte = buf[px + (i >> 1)];
      const g = i % 2 ? (byte & 0x0f) << 4 : byte & 0xf0;
      c = [g, g, g, g ? 255 : 0];
    }
    if (c[3]) cv.put((e.x ?? 0) + (i % w), (e.y ?? 0) + Math.floor(i / w), c);
  }
}

/** Renders one display's elements to RGB pixels (back: gray). */
export function rasterize(display, elements) {
  const cv = canvasOf(display);
  const ordered = elements.map((e, i) => [e, i]).sort((a, b) => (a[0].z_index ?? 0) - (b[0].z_index ?? 0) || a[1] - b[1]);
  for (const [e] of ordered) {
    if (e.type === "text") drawText(cv, e);
    else if (e.type === "rectangle") drawRect(cv, e);
    else if (e.type === "xpmbitmap") drawXpm(cv, e);
    else if (e.type === "animation") drawAnim(cv, e);
    // image, countdown: not drawn (the app uses none)
  }
  if (display === "back") {
    for (let i = 0; i < cv.px.length; i += 3) {
      const g = Math.round(0.299 * cv.px[i] + 0.587 * cv.px[i + 1] + 0.114 * cv.px[i + 2]);
      cv.px[i] = cv.px[i + 1] = cv.px[i + 2] = g;
    }
  }
  return cv;
}

/** ASCII art of one display: "#" bright, "+" mid, "." dim, " " off. */
export function asciiArt(display, elements) {
  const cv = rasterize(display, elements);
  const rows = [];
  for (let y = 0; y < cv.height; y++) {
    let row = "";
    for (let x = 0; x < cv.width; x++) {
      const i = (y * cv.width + x) * 3;
      const v = Math.max(cv.px[i], cv.px[i + 1], cv.px[i + 2]);
      row += v > 200 ? "#" : v > 120 ? "+" : v > 40 ? "." : " ";
    }
    rows.push(`|${row}|`);
  }
  const rule = `+${"-".repeat(cv.width)}+`;
  return [rule, ...rows, rule].join("\n");
}

/** One line per element: what, where, and its text. */
export function describe(screen) {
  const out = [];
  for (const display of ["front", "back"]) {
    out.push(`${display}:`);
    const list = [...(screen[display] ?? [])].sort((a, b) => (a.y ?? 0) - (b.y ?? 0) || (a.x ?? 0) - (b.x ?? 0));
    for (const e of list) {
      const what = e.type === "text" ? JSON.stringify(e.text) : e.type === "rectangle" ? `${e.width}x${e.height}` : e.type;
      out.push(`  ${e.id.padEnd(10)} ${String(e.type).padEnd(9)} (${e.x ?? 0},${e.y ?? 0}) ${e.font ?? ""} ${e.color ?? e.fill_colors?.[0] ?? ""} ${what}`.replace(/\s+$/, ""));
    }
  }
  return out.join("\n");
}

// ---- PNG ----
const CRC = new Int32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c;
});
function crc32(buf) {
  let c = -1;
  for (const b of buf) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

/** PNG of RGB pixels, every pixel a scale x scale square, with a gap line between pixels when `grid`. */
export function encodePng(width, height, px, scale = 4, note = "") {
  const W = width * scale;
  const H = height * scale;
  const raw = Buffer.alloc((W * 3 + 1) * H);
  for (let y = 0; y < H; y++) {
    const row = y * (W * 3 + 1);
    for (let x = 0; x < W; x++) {
      const i = (Math.floor(y / scale) * width + Math.floor(x / scale)) * 3;
      raw[row + 1 + x * 3] = px[i];
      raw[row + 2 + x * 3] = px[i + 1];
      raw[row + 3 + x * 3] = px[i + 2];
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(W, 0);
  ihdr.writeUInt32BE(H, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const parts = [Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr)];
  if (note) parts.push(chunk("tEXt", Buffer.from(`Comment\0${note}`, "latin1")));
  parts.push(chunk("IDAT", deflateSync(raw, { level: 9 })), chunk("IEND", Buffer.alloc(0)));
  return Buffer.concat(parts);
}

export const APPROXIMATE_NOTE = "Approximate rendering by tools/render-frame.mjs (stand-in fonts), not a Bar or emulator screenshot.";

/** PNG of one display, `scale` times. */
export function renderPng(display, elements, scale = 6) {
  const cv = rasterize(display, elements);
  return encodePng(cv.width, cv.height, cv.px, scale, APPROXIMATE_NOTE);
}

/** One PNG with both displays stacked (front on top), for docs. */
export function renderBothPng(screen, scale = 4) {
  const front = rasterize("front", screen.front ?? []);
  const back = rasterize("back", screen.back ?? []);
  const width = 160;
  const gap = 4;
  const height = 16 + gap + 80;
  const px = new Uint8Array(width * height * 3).fill(40);
  const blit = (cv, ox, oy) => {
    for (let y = 0; y < cv.height; y++)
      for (let x = 0; x < cv.width; x++) {
        const s = (y * cv.width + x) * 3;
        const d = ((oy + y) * width + ox + x) * 3;
        px[d] = cv.px[s];
        px[d + 1] = cv.px[s + 1];
        px[d + 2] = cv.px[s + 2];
      }
  };
  blit(front, Math.floor((width - 72) / 2), 0);
  blit(back, 0, 16 + gap);
  return encodePng(width, height, px, scale, APPROXIMATE_NOTE);
}
