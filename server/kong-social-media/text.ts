// Montserrat drawn as vector outlines. Nothing depends on the fonts or the fontconfig of the machine, and every line
// can be measured before it is drawn. Fonts: static cuts of Montserrat (SIL Open Font License, fonts/OFL.txt), reduced
// to Latin and Cyrillic letters.
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export type Weight = "ExtraLight" | "Light" | "Medium";
type Font = { buf: Buffer; cmap: Map<number, number>; glyf: number; loca: number[]; advances: number[]; paths: Map<number, string> };

const fonts = new Map<Weight, Font>();
const FOLDER = "server/kong-social-media/fonts";
const fontFile = (weight: Weight) => designFile(`Montserrat-${weight}.ttf`);
/** One of the files of the design: a letter, or the gorilla of KONG. */
export function designFile(name: string): string {
  const options = [join(process.cwd(), FOLDER, name)];
  // Empty inside the server bundle, where the working folder is the repository.
  try { options.push(join(dirname(fileURLToPath(import.meta.url)), "fonts", name)); } catch { /* bundled */ }
  const found = options.find(path => existsSync(path));
  if (!found) throw new Error(`Falta ${name} en ${FOLDER}.`);
  return found;
}

function load(weight: Weight): Font {
  const known = fonts.get(weight);
  if (known) return known;
  const buf = readFileSync(fontFile(weight)), tables = new Map<string, number>();
  for (let i = 0, n = buf.readUInt16BE(4); i < n; i++) tables.set(buf.toString("latin1", 12 + i * 16, 16 + i * 16), buf.readUInt32BE(20 + i * 16));
  const at = (name: string) => { const offset = tables.get(name); if (offset === undefined) throw new Error(`La letra no trae la tabla ${name}.`); return offset; };
  if (buf.readUInt16BE(at("head") + 18) !== 1000) throw new Error("La letra no usa 1000 unidades.");
  const glyphs = buf.readUInt16BE(at("maxp") + 4), long = buf.readInt16BE(at("head") + 50) === 1, metrics = buf.readUInt16BE(at("hhea") + 34);
  const loca = Array.from({ length: glyphs + 1 }, (_, i) => long ? buf.readUInt32BE(at("loca") + i * 4) : buf.readUInt16BE(at("loca") + i * 2) * 2);
  const advances = Array.from({ length: glyphs }, (_, i) => buf.readUInt16BE(at("hmtx") + Math.min(i, metrics - 1) * 4));
  const cmap = new Map<number, number>(), table = at("cmap");
  for (let i = 0, n = buf.readUInt16BE(table + 2); i < n; i++) {
    const sub = table + buf.readUInt32BE(table + 8 + i * 8);
    if (buf.readUInt16BE(sub) !== 4) continue;
    const seg = buf.readUInt16BE(sub + 6);
    for (let s = 0; s < seg; s += 2) {
      const end = buf.readUInt16BE(sub + 14 + s), start = buf.readUInt16BE(sub + 16 + seg + s), delta = buf.readUInt16BE(sub + 16 + seg * 2 + s), slot = sub + 16 + seg * 3 + s, range = buf.readUInt16BE(slot);
      for (let code = start; code <= end && code < 0xffff; code++) {
        const raw = range ? buf.readUInt16BE(slot + range + (code - start) * 2) : code, glyph = range && !raw ? 0 : (raw + delta) & 0xffff;
        if (glyph) cmap.set(code, glyph);
      }
    }
  }
  const font: Font = { buf, cmap, glyf: at("glyf"), loca, advances, paths: new Map() };
  fonts.set(weight, font);
  return font;
}

type Point = { x: number; y: number; on: boolean };
function contours(font: Font, glyph: number, depth = 0): Point[][] {
  const { buf } = font, start = font.loca[glyph], end = font.loca[glyph + 1];
  if (start === end || depth > 5) return [];
  let p = font.glyf + start;
  const count = buf.readInt16BE(p); p += 10;
  if (count < 0) {
    const out: Point[][] = [];
    for (let more = true; more;) {
      const flags = buf.readUInt16BE(p), child = buf.readUInt16BE(p + 2); p += 4;
      const words = (flags & 1) !== 0, dx = words ? buf.readInt16BE(p) : buf.readInt8(p), dy = words ? buf.readInt16BE(p + 2) : buf.readInt8(p + 1); p += words ? 4 : 2;
      const f = () => { const value = buf.readInt16BE(p) / 16384; p += 2; return value; };
      let a = 1, b = 0, c = 0, d = 1;
      if (flags & 8) a = d = f(); else if (flags & 64) { a = f(); d = f(); } else if (flags & 128) { a = f(); b = f(); c = f(); d = f(); }
      if (!(flags & 2)) throw new Error("La letra usa una forma compuesta que no se sabe leer.");
      for (const points of contours(font, child, depth + 1)) out.push(points.map(q => ({ x: q.x * a + q.y * c + dx, y: q.x * b + q.y * d + dy, on: q.on })));
      more = (flags & 32) !== 0;
    }
    return out;
  }
  const ends = Array.from({ length: count }, (_, i) => buf.readUInt16BE(p + i * 2)); p += count * 2;
  p += 2 + buf.readUInt16BE(p);
  const total = ends.length ? ends[ends.length - 1] + 1 : 0, flags: number[] = [];
  while (flags.length < total) { const flag = buf[p++]; flags.push(flag); if (flag & 8) for (let r = buf[p++]; r > 0; r--) flags.push(flag); }
  const axis = (short: number, same: number) => { let value = 0; return flags.map(flag => { if (flag & short) value += flag & same ? buf[p++] : -buf[p++]; else if (!(flag & same)) { value += buf.readInt16BE(p); p += 2; } return value; }); };
  const xs = axis(2, 16), ys = axis(4, 32);
  return ends.map((last, i) => { const first = i ? ends[i - 1] + 1 : 0; return Array.from({ length: last - first + 1 }, (_, k) => ({ x: xs[first + k], y: ys[first + k], on: (flags[first + k] & 1) !== 0 })); });
}

const n = (value: number) => String(Math.round(value * 100) / 100);
function glyphPath(font: Font, glyph: number): string {
  const known = font.paths.get(glyph);
  if (known !== undefined) return known;
  let d = "";
  for (const points of contours(font, glyph)) {
    if (points.length < 2) continue;
    const mid = (a: Point, b: Point): Point => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, on: true });
    const first = points.findIndex(q => q.on), origin = first >= 0 ? points[first] : mid(points[0], points[points.length - 1]);
    const rest = first >= 0 ? [...points.slice(first + 1), ...points.slice(0, first)] : points;
    d += `M${n(origin.x)} ${n(-origin.y)}`;
    for (let i = 0; i < rest.length; i++) {
      const q = rest[i];
      if (q.on) { d += `L${n(q.x)} ${n(-q.y)}`; continue; }
      const next = rest[i + 1] ?? origin, to = next.on ? next : mid(q, next);
      d += `Q${n(q.x)} ${n(-q.y)} ${n(to.x)} ${n(-to.y)}`;
      if (next.on) i++;
    }
    d += "Z";
  }
  font.paths.set(glyph, d);
  return d;
}

const SYMBOL = /[\p{Extended_Pictographic}\p{Emoji_Modifier}\p{Regional_Indicator}\p{Cf}\p{Cc}\p{So}\p{Sk}\u20e3\ufe0e\ufe0f]/gu;
/** Text ready to be drawn. Emojis are dropped. `missing` are letters the font does not have: never dropped in silence. */
export function cleanText(raw: string): { text: string; missing: string[] } {
  const { cmap } = load("Light"), missing = new Set<string>();
  const text = raw.normalize("NFKC").replace(SYMBOL, " ").replace(/\s+/g, " ").trim();
  const upper = [...text.toUpperCase()].map(letter => {
    if (letter === " " || cmap.has(letter.codePointAt(0)!)) return letter;
    const plain = [...letter.normalize("NFD")].filter(part => !/\p{M}/u.test(part)).join("");
    if (plain && [...plain].every(part => cmap.has(part.codePointAt(0)!))) return plain;
    missing.add(letter); return "";
  }).join("").replace(/\s+/g, " ").trim();
  return { text: upper, missing: [...missing] };
}

/** Width without the tracking after the last letter. */
export function measure(text: string, size: number, weight: Weight, tracking: number): number {
  const font = load(weight), letters = [...text];
  return letters.reduce((sum, letter) => sum + font.advances[font.cmap.get(letter.codePointAt(0)!) ?? 0] * size / 1000, 0) + Math.max(0, letters.length - 1) * tracking * size;
}

export const CAP = 0.7;
/** One line as an SVG path. `y` is the top of the capitals. */
export function drawLine(text: string, x: number, y: number, size: number, weight: Weight, tracking: number, fill: string): string {
  const font = load(weight), scale = size / 1000;
  let pen = x, out = "";
  for (const letter of text) {
    const glyph = font.cmap.get(letter.codePointAt(0)!) ?? 0, d = glyphPath(font, glyph);
    if (d) out += `<path transform="translate(${n(pen)} ${n(y + CAP * size)}) scale(${scale})" d="${d}"/>`;
    pen += font.advances[glyph] * scale + tracking * size;
  }
  return `<g fill="${fill}">${out}</g>`;
}

export type Fit = { lines: string[]; size: number; width: number; height: number; leading: number; cut: boolean };
export type FitOptions = { width: number; lines: number; max: number; min: number; weight: Weight; tracking: number; leading?: number };
const JOINER = /^(?:\+|&|·|×|X|\/|\||-|–|B2B|,)$/;
function wrap(words: string[], width: number, wide: (text: string) => number): string[] {
  const lines: string[] = [];
  for (const word of words) {
    const last = lines[lines.length - 1];
    if (last !== undefined && wide(`${last} ${word}`) <= width) lines[lines.length - 1] = `${last} ${word}`; else lines.push(word);
  }
  return lines;
}
/** Largest size that fits, with lines of similar length. Only when nothing fits at the smallest size does it end in "…". */
export function fitText(text: string, options: FitOptions): Fit {
  const { width, weight, tracking } = options, leading = options.leading ?? 1.18;
  // A "+" or "B2B" stays with the name before it, so no line starts with one.
  const words = text.split(" ").filter(Boolean).reduce<string[]>((all, word) => { if (all.length && JOINER.test(word)) all[all.length - 1] += `\u00a0${word}`; else all.push(word); return all; }, []);
  const done = (lines: string[], size: number, cut: boolean): Fit => {
    const clean = lines.map(line => line.replace(/\u00a0/g, " "));
    return { lines: clean, size, cut, leading, width: Math.max(0, ...clean.map(line => measure(line, size, weight, tracking))), height: clean.length ? size * CAP + (clean.length - 1) * size * leading : 0 };
  };
  if (!words.length) return done([], options.min, false);
  for (let size = options.max; size >= options.min; size -= 2) {
    const wide = (line: string) => measure(line.replace(/\u00a0/g, " "), size, weight, tracking);
    if (words.some(word => wide(word) > width)) continue;
    const lines = wrap(words, width, wide);
    if (lines.length > options.lines) continue;
    let low = Math.max(...words.map(wide)), high = width, best = lines;
    while (high - low > 4) { const middle = (low + high) / 2, tried = wrap(words, middle, wide); if (tried.length <= lines.length) { best = tried; high = middle; } else low = middle; }
    return done(best, size, false);
  }
  const size = options.min, wide = (line: string) => measure(line.replace(/\u00a0/g, " "), size, weight, tracking);
  const pieces = words.flatMap(word => { const out: string[] = []; let part = ""; for (const letter of word) { if (part && wide(part + letter) > width) { out.push(part); part = ""; } part += letter; } out.push(part); return out; });
  const lines = wrap(pieces, width, wide);
  if (lines.length <= options.lines) return done(lines, size, false);
  const kept = lines.slice(0, options.lines);
  let last = kept[kept.length - 1];
  while (last && wide(`${last}…`) > width) last = last.slice(0, -1);
  kept[kept.length - 1] = `${last.replace(/[\s\u00a0,+&·]+$/, "")}…`;
  return done(kept, size, true);
}
