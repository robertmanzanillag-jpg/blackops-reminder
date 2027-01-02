// The approved look: black, Montserrat thin and letter-spaced, purple details, the whole flyer, kongnightlife.com.
// A layout is a list of pictures with a place and a moment. The photo joins them; the video moves them.
import sharp from "sharp";
import { CAP, designFile, drawLine, fitText, measure, type Fit, type Weight } from "./text";

export type PieceEvent = { title: string; venue: string; day: string | null; artists: string | null; guestlist: string | null; flyer?: { image: Buffer; width: number; height: number } };
export type Box = { x: number; y: number; w: number; h: number };
export type Layer = Box & { png: Buffer; start: number; end?: number; dx?: number; dy?: number; still?: boolean; push?: boolean; spin?: boolean; drift?: number; /** Comes in at once. */ quick?: boolean;
  /** These three end where they began, so the video can start again without a jump. */ sway?: number; breathe?: boolean; pulse?: boolean };
/** `marks` says where every text and flyer ended up, so the tests can check margins and overlaps. */
export type Mark = Box & { kind: "text" | "flyer"; what: string; ratio?: number; cut?: boolean; /** From edge to edge of the picture, on purpose. */ bleed?: boolean; start?: number; end?: number };
export type Design = { layers: Layer[]; marks: Mark[]; seconds: number };
/** `site`: whether "kongnightlife.com" is written on the piece. `scale` 2 = drawn for 2160x3840; places are always in 1080 units. */
export type Canvas = { W: number; H: number; safe: { x0: number; y0: number; x1: number; y1: number }; video: boolean; site: boolean; scale: 1 | 2 };

export const PHOTO: Canvas = { W: 1080, H: 1350, safe: { x0: 70, y0: 70, x1: 1010, y1: 1280 }, video: false, site: true, scale: 1 };
/** What TikTok, Reels and Shorts leave free in an ordinary post: nothing under the top bar, the caption or the buttons. */
export const VERTICAL: Canvas = { W: 1080, H: 1920, safe: { x0: 60, y0: 220, x1: 900, y1: 1440 }, video: true, site: true, scale: 1 };
/** The same picture for the kinds of video with one large flyer: up to where the buttons and a caption of two lines begin. */
export const FULL: Canvas = { ...VERTICAL, safe: { x0: 48, y0: 190, x1: 930, y1: 1530 } };

const WHITE = "#FFFFFF", LILAC = "#CDB4FF", PURPLE = "#9B5CFF";
const r = Math.round;

async function paint(box: Box, body: string, scale: number): Promise<Box & { png: Buffer }> {
  const x = Math.floor(box.x), y = Math.floor(box.y), w = Math.ceil(box.x + box.w) - x, h = Math.ceil(box.y + box.h) - y;
  return { x, y, w, h, png: await sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w * scale}" height="${h * scale}" viewBox="${x} ${y} ${w} ${h}">${body}</svg>`)).png({ compressionLevel: 3 }).toBuffer() };
}

type Style = { weight: Weight; tracking: number; fill: string };
const TITLE: Style = { weight: "ExtraLight", tracking: 0.07, fill: WHITE };
const LABEL: Style = { weight: "Medium", tracking: 0.24, fill: LILAC };
const BODY: Style = { weight: "Light", tracking: 0.12, fill: WHITE };
type Align = "left" | "center";

/** Collects what a layout draws. */
class Board {
  layers: Layer[] = []; marks: Mark[] = [];
  constructor(readonly canvas: Canvas) {}
  async add(box: Box, body: string, when: Partial<Layer> = {}) { this.layers.push({ start: 0, ...when, ...await paint(box, body, this.canvas.scale) }); }
  /** Draws a fitted text and returns its bottom. */
  async text(fit: Fit, style: Style, align: Align, x0: number, x1: number, y: number, what: string, when: Partial<Layer> = {}, shadow = false): Promise<number> {
    if (!fit.lines.length) return y;
    const left = align === "left" ? x0 : x0 + (x1 - x0 - fit.width) / 2, pad = 30;
    const body = fit.lines.map((line, i) => drawLine(line, align === "left" ? x0 : x0 + (x1 - x0 - measure(line, fit.size, style.weight, style.tracking)) / 2, y + i * fit.size * fit.leading, fit.size, style.weight, style.tracking, style.fill)).join("");
    const dark = shadow ? `<defs><filter id="s" x="-20%" y="-60%" width="140%" height="220%"><feGaussianBlur stdDeviation="7" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="b"/></feMerge></filter></defs><g filter="url(#s)" opacity=".85">${body.replace(/fill="#[0-9A-F]{6}"/g, 'fill="#000000"')}</g>` : "";
    await this.add({ x: left - pad, y: y - pad - fit.size * 0.25, w: fit.width + pad * 2, h: fit.height + pad * 2 + fit.size * 0.45 }, dark + body, when);
    this.marks.push({ kind: "text", what, x: left, y, w: fit.width, h: fit.height, cut: fit.cut, start: when.start, end: when.end });
    return y + fit.height;
  }
  /** The flyer whole, at the size it gets, with a hairline around it. */
  async flyer(event: PieceEvent, box: Box, when: Partial<Layer> = {}, frame = true): Promise<void> {
    const { image } = event.flyer!, w = r(box.w), h = r(box.h), pad = 40;
    const picture = await sharp(image).resize(w, h, { fit: "fill", kernel: "lanczos3" }).png({ compressionLevel: 3 }).toBuffer();
    const line = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w + pad * 2}" height="${h + pad * 2}">${frame ? `<rect x="${pad - 1.5}" y="${pad - 1.5}" width="${w + 3}" height="${h + 3}" fill="none" stroke="${PURPLE}" stroke-width="3"/>` : ""}</svg>`);
    const png = await sharp(line).composite([{ input: picture, left: pad, top: pad }]).png({ compressionLevel: 3 }).toBuffer();
    this.layers.push({ start: 0, ...when, png, x: r(box.x) - pad, y: r(box.y) - pad, w: w + pad * 2, h: h + pad * 2 });
    this.marks.push({ kind: "flyer", what: event.title, x: r(box.x), y: r(box.y), w, h, ratio: event.flyer!.width / event.flyer!.height, start: when.start, end: when.end });
  }
  rule(x: number, y: number, w: number, when: Partial<Layer> = {}) { return this.add({ x, y, w, h: 3 }, `<rect x="${x}" y="${y}" width="${w}" height="3" fill="${PURPLE}"/>`, when); }
}

const label = (text: string, width: number, size = 27, lines = 1): Fit => fitText(text, { width, lines, max: size, min: 20, leading: 1.55, ...LABEL });
const line = (text: string, width: number, size = 32, lines = 2): Fit => fitText(text, { width, lines, max: size, min: 22, leading: 1.45, ...BODY });
/** Very thin while it is large; one step heavier when a long name makes it small, so a phone can still show it. */
function title(text: string, width: number, max: number, lines: number): { fit: Fit; style: Style } {
  const options = { width, lines, max, min: 30, leading: 1.25 }, thin = fitText(text, { ...options, ...TITLE });
  return thin.size >= 56 ? { fit: thin, style: TITLE } : { fit: fitText(text, { ...options, ...TITLE, max: 56, weight: "Light" }), style: { ...TITLE, weight: "Light" } };
}
/** The name of the club stays on one line while it is still large there. */
const place = (text: string, width: number, max: number) => { const one = title(text, width, max, 1); return one.fit.size >= 60 && !one.fit.cut ? one : title(text, width, max, 2); };
/** Empty when the piece goes without the address; an empty row takes no room. */
const address = (board: Board, width: number, size = board.canvas.video ? 31 : 25): Fit => label(board.canvas.site ? "KONGNIGHTLIFE.COM" : "", width, size);
const contain = (ratio: number, w: number, h: number) => ratio > w / h ? { w, h: w / ratio } : { w: h * ratio, h };
const ratioOf = (event: PieceEvent) => event.flyer!.width / event.flyer!.height;

/** Guestlist label inside a thin purple outline. */
async function badge(board: Board, text: string, align: Align, x0: number, x1: number, y: number, when: Partial<Layer> = {}, size = 27): Promise<number> {
  const fit = label(text, x1 - x0 - 72, size), w = fit.width + 68, h = r(size * 62 / 27), x = align === "left" ? x0 : x0 + (x1 - x0 - w) / 2;
  await board.add({ x: x - 3, y: y - 3, w: w + 6, h: h + 6 }, `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${h / 2}" fill="#150A26" stroke="${PURPLE}" stroke-width="2.5"/>${drawLine(fit.lines[0], x + 34, y + (h - fit.size * CAP) / 2, fit.size, LABEL.weight, LABEL.tracking, WHITE)}`, when);
  board.marks.push({ kind: "text", what: "guestlist", x, y, w, h, start: when.start, end: when.end });
  return y + h;
}

/** Black with soft purple light. Fine grain keeps the light from breaking into steps in the video. */
async function backdrop(board: Board, seed: number, light: "drift" | "sway" | "still" = "drift", foot = false): Promise<void> {
  const { W, H } = board.canvas, spots = [[0.12, 0.1], [0.92, 0.28], [0.1, 0.72], [0.88, 0.9], [0.5, 0.02]];
  const noise = Buffer.alloc(W * H * 3); let state = 7;
  for (let i = 0; i < W * H; i++) { state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff; noise.fill((state >> 16) % 5, i * 3, i * 3 + 3); }
  board.layers.push({ x: 0, y: 0, w: W, h: H, start: 0, still: true, png: await sharp(noise, { raw: { width: W, height: H, channels: 3 } }).png({ compressionLevel: 3 }).toBuffer() });
  for (const [i, strength] of [[0, 0.5], [2, 0.3]] as const) {
    const [fx, fy] = spots[(seed + i) % spots.length], R = W * (i ? 0.55 : 0.72), cx = W * fx, cy = H * fy;
    await board.add({ x: cx - R, y: cy - R, w: R * 2, h: R * 2 }, `<defs><radialGradient id="g"><stop offset="0" stop-color="#6D28D9" stop-opacity="${strength}"/><stop offset=".45" stop-color="#5B21B6" stop-opacity="${strength * 0.38}"/><stop offset="1" stop-color="#3B0F80" stop-opacity="0"/></radialGradient></defs><circle cx="${cx}" cy="${cy}" r="${R}" fill="url(#g)"/>`, { still: true, ...(light === "still" ? {} : { [light]: i ? -70 : 70 }) });
  }
  // Under the words, where the apps write: light, so that the picture does not end in a black hole.
  if (foot) await board.add({ x: -120, y: H - 620, w: W + 240, h: 620 }, `<defs><radialGradient id="f" cx=".5" cy="1" r=".72"><stop offset="0" stop-color="#7C3AED" stop-opacity=".62"/><stop offset=".5" stop-color="#5B21B6" stop-opacity=".24"/><stop offset="1" stop-color="#3B0F80" stop-opacity="0"/></radialGradient></defs><rect x="-120" y="${H - 620}" width="${W + 240}" height="620" fill="url(#f)"/>`, { still: true });
}

const IN = { dy: 34 };
const after = (start: number): Partial<Layer> => ({ ...IN, start });
type Detail = { fit: Fit; style: Style; what: string } | { badge: string };
const heightOf = (row: Detail) => "badge" in row ? 62 : row.fit.height;
const shown = (rows: Detail[]) => rows.filter(row => heightOf(row) > 0);
async function stack(board: Board, rows: Detail[], align: Align, x0: number, x1: number, y: number, gap: number, start: number, shadow = false): Promise<number> {
  let when = start;
  for (const [i, row] of shown(rows).entries()) {
    if (i) y += gap;
    y = "badge" in row ? await badge(board, row.badge, align, x0, x1, y, after(when)) : await board.text(row.fit, row.style, align, x0, x1, y, row.what, after(when), shadow);
    when += 0.3;
  }
  return y;
}
const tall = (all: Detail[], gap: number) => { const rows = shown(all); return rows.reduce((sum, row) => sum + heightOf(row), 0) + Math.max(0, rows.length - 1) * gap; };
const details = (event: PieceEvent, width: number, size: number, lines: number): Detail[] => [
  { ...title(event.title, width, size, lines), what: "title" },
  ...(event.artists ? [{ fit: line(event.artists, width, 30), style: BODY, what: "artists" }] : []),
];
const invite = (text: string | null): Detail[] => text ? [{ badge: text }] : [];
/** Centred layouts stay centred on the screen, so they give up the same room on both sides. */
const centred = ({ W, safe }: Canvas) => { const side = Math.max(safe.x0, W - safe.x1); return { x0: side, x1: W - side }; };

// ---- One event ----
type One = (board: Board, event: PieceEvent) => Promise<void>;
/** Flyer in the middle with corner marks; name of the place above and the night below. */
const marco: One = async (board, event) => {
  const { safe } = board.canvas, { x0, x1 } = centred(board.canvas), width = x1 - x0, gap = 30;
  const head = label(event.venue, width, 32, 2);
  const below: Detail[] = [...details(event, width, 58, 3), { fit: label(event.day ?? "", width, 28), style: LABEL, what: "day" }, ...invite(event.guestlist), { fit: address(board, width), style: { ...LABEL, fill: WHITE }, what: "site" }];
  const room = safe.y1 - safe.y0 - head.height - tall(below, gap) - 124, size = contain(ratioOf(event), width - 32, room);
  const top = await board.text(head, LABEL, "center", x0, x1, safe.y0 + Math.max(0, room - size.h) / 2, "venue", after(0.15)) + 62, left = x0 + (width - size.w) / 2, c = 16, arm = 46;
  await board.flyer(event, { x: left, y: top, ...size }, { push: true }, false);
  for (const [cx, cy, sx, sy] of [[left - c, top - c, 1, 1], [left + size.w + c, top - c, -1, 1], [left - c, top + size.h + c, 1, -1], [left + size.w + c, top + size.h + c, -1, -1]]) {
    await board.add({ x: Math.min(cx, cx + sx * arm) - 2, y: Math.min(cy, cy + sy * arm) - 2, w: arm + 4, h: arm + 4 }, `<path d="M${cx + sx * arm} ${cy}H${cx}V${cy + sy * arm}" fill="none" stroke="${PURPLE}" stroke-width="3"/>`, { start: 0, dx: -sx * 26, dy: -sy * 26 });
  }
  await stack(board, below, "center", x0, x1, top + size.h + 62, gap, 0.5);
};
const SIDE = 300, APART = 36;
/** A very tall flyer leaves room for the words at its side, as long as no name is too wide for that column. */
const standsAside = (event: PieceEvent) => ratioOf(event) < 0.68 && !event.title.split(" ").some(word => measure(word, 30, "Light", TITLE.tracking) > SIDE);
/** The flyer from edge to edge. One that cannot reach both edges whole sits in the middle of a panel that does. */
async function wideFlyer(board: Board, event: PieceEvent, size: { w: number; h: number }, x0: number, width: number, y: number): Promise<void> {
  const fills = width - size.w <= 16;
  if (!fills) await board.add({ x: x0 - 2, y: y - 2, w: width + 4, h: size.h + 4 }, `<defs><linearGradient id="p" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#2A1257"/><stop offset=".5" stop-color="#0E0620"/><stop offset="1" stop-color="#2A1257"/></linearGradient></defs><rect x="${x0 - 1.5}" y="${y - 1.5}" width="${width + 3}" height="${size.h + 3}" fill="url(#p)" stroke="${PURPLE}" stroke-width="3"/>`, { still: true });
  await board.flyer(event, { x: x0 + (width - size.w) / 2, y, ...size }, { push: true }, fills);
}
/** The day very large and thin, everything on the left edge, next to a long purple line. */
const columna: One = async (board, event) => {
  const { safe } = board.canvas, x0 = safe.x0 + 34, x1 = safe.x1, width = x1 - x0, gap = 28;
  const [weekday, ...rest] = (event.day || event.venue).split(" · "), day = fitText(weekday, { width: width * (event.day ? 0.46 : 1), lines: event.day ? 1 : 2, max: 128, min: 44, weight: "ExtraLight", tracking: 0.04 });
  const sideWidth = width - day.width - 44, side = event.day ? [{ fit: label(rest.join(" · "), sideWidth, 27, 2), style: LABEL, what: "date" }, { fit: label(event.venue, sideWidth, 27, 2), style: { ...LABEL, fill: WHITE }, what: "venue" }] : [];
  const aside = standsAside(event), sideTall = tall(side, 26), head = Math.max(day.height, sideTall);
  const below: Detail[] = [...(aside ? [] : details(event, width, 60, 3)), ...invite(event.guestlist), { fit: address(board, width), style: { ...LABEL, fill: WHITE }, what: "site" }];
  const room = safe.y1 - safe.y0 - head - tall(below, gap) - 100, size = contain(ratioOf(event), aside ? width - SIDE - APART : width, room), top = safe.y0 + Math.max(0, room - size.h) / 2, fy = top + head + 50;
  await board.text(day, { ...TITLE, tracking: 0.04 }, "left", x0, x1, top + head - day.height, event.day ? "day" : "venue", { start: 0.1, dx: -40 });
  await stack(board, side, "left", x0 + day.width + 44, x1, top + head - sideTall, 26, 0.35);
  if (aside) {
    const left = x0 + size.w + APART, names = [{ ...title(event.title, x1 - left, 64, 9), what: "title" }, { fit: line(event.artists ?? "", x1 - left, 28, 6), style: BODY, what: "artists" }];
    await board.flyer(event, { x: x0, y: fy, ...size }, { push: true });
    await stack(board, names, "left", left, x1, fy + size.h - tall(names, 42) - 4, 42, 0.5);
  } else await wideFlyer(board, event, size, x0, width, fy);
  const end = await stack(board, below, "left", x0, x1, fy + size.h + 50, gap, 0.7);
  await board.add({ x: safe.x0, y: top, w: 3, h: end - top }, `<rect x="${safe.x0}" y="${top}" width="3" height="${end - top}" fill="${PURPLE}"/>`, { start: 0, dy: -160 });
};
/** A large thin ring behind the flyer, with the name of the night on top. */
const halo: One = async (board, event) => {
  const { safe, W } = board.canvas, { x0, x1 } = centred(board.canvas), width = x1 - x0, gap = 30;
  const top = details(event, width, 64, 3), below: Detail[] = [{ fit: label(event.day ?? "", width, 30), style: { ...LABEL, fill: WHITE }, what: "day" }, { fit: label(event.venue, width, 30, 2), style: LABEL, what: "venue" }, ...invite(event.guestlist), { fit: address(board, width), style: { ...LABEL, fill: WHITE }, what: "site" }];
  const head = tall(top, gap), room = safe.y1 - safe.y0 - head - tall(below, gap) - 170, size = contain(ratioOf(event), width - 40, room), spare = Math.max(0, room - size.h);
  // The ring never reaches the words: it is as large as the free room above and below the flyer allows.
  const space = Math.min(85 + spare / 2, Math.max(85, Math.hypot(size.w, size.h) / 2 - size.h / 2 + 50)), R = Math.min(W * 0.47, size.h / 2 + space - 26), turn = 2 * Math.PI * R;
  const y = safe.y0 + 85 + spare / 2 - space, fy = y + head + space, cy = fy + size.h / 2;
  await board.add({ x: W / 2 - R - 6, y: cy - R - 6, w: R * 2 + 12, h: R * 2 + 12 }, `<circle cx="${W / 2}" cy="${cy}" r="${R}" fill="none" stroke="${PURPLE}" stroke-opacity=".35" stroke-width="2"/><circle cx="${W / 2}" cy="${cy}" r="${R}" fill="none" stroke="${PURPLE}" stroke-width="5" stroke-dasharray="${turn * 0.16} ${turn * 0.34}"/>`, { start: 0, still: true, spin: true });
  await stack(board, top, "center", x0, x1, y, gap, 0.2);
  await board.flyer(event, { x: (W - size.w) / 2, y: fy, ...size }, { push: true }, false);
  await stack(board, below, "center", x0, x1, fy + size.h + space, gap, 0.7);
};
/** Two short texts on one row, each at its edge. Null when they do not fit there. */
function pair(a: Fit, b: Fit, width: number): { a: Fit; b: Fit } | null { return !a.cut && !b.cut && a.lines.length < 2 && b.lines.length < 2 && a.width + b.width + 40 <= width ? { a, b } : null; }
/** The name of the night as a headline and the flyer as wide as the piece. A very tall flyer takes one side and the words the other. */
const titular: One = async (board, event) => {
  const { safe } = board.canvas, { x0, x1 } = safe, width = x1 - x0;
  // Foot: guestlist at the left and address at the right, on one row when both fit.
  const BADGE = 68, guest = event.guestlist ? label(event.guestlist, width - 72, 27).width + BADGE : 0, site = address(board, width), short = guest && site.height ? label("KONGNIGHTLIFE.COM", Math.max(1, width - guest - 40), site.size) : site, row = !!guest && !short.cut && short.width + guest + 40 <= width;
  const footTall = row ? 62 : (guest ? 62 : 0) + (guest && site.height ? 30 : 0) + site.height;
  const foot = async (y: number) => {
    if (guest) await badge(board, event.guestlist!, "left", x0, x1, y, after(0.9));
    const fit = row ? short : site;
    await board.text(fit, { ...LABEL, fill: WHITE }, "left", row ? x1 - fit.width : x0, x1, row ? y + (62 - fit.height) / 2 : y + (guest ? 92 : 0), "site", after(1.2));
  };
  if (standsAside(event)) {
    const size = contain(ratioOf(event), width - SIDE - APART, safe.y1 - safe.y0 - footTall - 56), left = x0 + size.w + APART, column = x1 - left, y = safe.y0 + (safe.y1 - safe.y0 - size.h - footTall - 56) / 2;
    const rows: Detail[] = [{ fit: label(event.venue, column, 28, 3), style: LABEL, what: "venue" }, { ...title(event.title, column, 64, 8), what: "title" }, { fit: line(event.artists ?? "", column, 28, 6), style: BODY, what: "artists" }];
    await board.flyer(event, { x: x0, y, ...size }, { push: true });
    const end = await stack(board, rows, "left", left, x1, y + 6, 42, 0.1);
    await board.rule(left, end + 44, 120, { start: 0.2, dx: 60 });
    // The day closes the column, level with the foot of the flyer.
    const [weekday = "", date = "", hour = ""] = (event.day ?? "").split(" · "), days: Detail[] = [[weekday, date].filter(Boolean).join(" · "), hour].map(text => ({ fit: label(text, column, 30), style: { ...LABEL, fill: WHITE }, what: "day" }));
    await stack(board, days, "left", left, x1, Math.max(end + 92, y + size.h - tall(days, 24) - 4), 24, 0.7);
    return foot(y + size.h + 56);
  }
  const venue = label(event.venue, width, 29, 2), day = label(event.day ?? "", width, 29), top = day.height ? pair(venue, day, width) : null, names = details(event, width, 76, 3);
  const headTall = (top ? venue.height : venue.height + (day.height ? 26 + day.height : 0)) + 42 + tall(names, 26), room = safe.y1 - safe.y0 - headTall - footTall - 92, size = contain(ratioOf(event), width, room);
  const y = safe.y0 + Math.max(0, room - size.h) / 2;
  let at = await board.text(venue, LABEL, "left", x0, x1, y, "venue", after(0.1));
  if (top) await board.text(day, { ...LABEL, fill: WHITE }, "left", x1 - day.width, x1, y, "day", after(0.2)); else if (day.height) at = await board.text(day, { ...LABEL, fill: WHITE }, "left", x0, x1, at + 26, "day", after(0.2));
  at = await stack(board, names, "left", x0, x1, at + 42, 26, 0.3) + 46;
  await wideFlyer(board, event, size, x0, width, at);
  await foot(at + size.h + 46);
};

// ---- Several nights at one place ----
type Cell = { event: PieceEvent; x: number; y: number; w: number; h: number; text: number; caption: Detail[] };
type Grid = { cells: Cell[]; w: number; h: number };
/** Rows of whole flyers, in the order of the nights, as large as they can be. */
function mosaic(events: PieceEvent[], width: number, height: number, caption: (event: PieceEvent, width: number) => Detail[], align: Align): Grid {
  const gapX = 34, gapY = 44, space = 22, total = events.length;
  let best: Grid & { score: number } | null = null;
  for (let mask = 0; mask < 1 << (total - 1); mask++) {
    const rows: PieceEvent[][] = [[]];
    events.forEach((event, i) => { rows[rows.length - 1].push(event); if (i < total - 1 && mask >> i & 1) rows.push([]); });
    for (let step = 40; step >= 4; step--) {
      const limit = height * step / 40, cells: Cell[] = []; let y = 0, wide = 0, smallest = Infinity, area = 0, fill = 1;
      for (const row of rows) {
        const h = Math.min((width - gapX * (row.length - 1)) / row.reduce((sum, event) => sum + ratioOf(event), 0), limit), flyers = row.reduce((sum, event) => sum + h * ratioOf(event), 0);
        // What is left of the row is shared out, so a narrow flyer still has room for its text.
        const spare = (width - flyers - gapX * (row.length - 1)) / row.length; let x = 0, most = 0;
        for (const event of row) {
          const w = h * ratioOf(event), text = w + spare, rows = caption(event, text);
          cells.push({ event, x: align === "left" ? x : x + spare / 2, y, w, h, text, caption: rows });
          most = Math.max(most, tall(rows, 14)); area += w * h; smallest = Math.min(smallest, w * h); x += text + gapX;
        }
        wide = Math.max(wide, flyers); fill = Math.min(fill, (flyers + gapX * (row.length - 1)) / width); y += h + (most ? space + most : 0) + gapY;
      }
      y -= gapY;
      if (y > height) continue;
      // Large, without one flyer far smaller than the rest, and without cutting a day or a guestlist. From the left edge, rows that reach the right one come first.
      const short = (what: string[]) => cells.some(cell => cell.caption.some(row => !("badge" in row) && row.fit.cut && what.includes(row.what)));
      const score = (area * 0.25 + smallest * total * 0.75) * (short(["day", "guestlist"]) ? 0.1 : short(["title"]) ? 0.7 : 1) * (align === "left" ? fill : 1);
      if (!best || score > best.score) best = { cells, h: y, w: wide, score };
      break;
    }
  }
  if (!best) throw new Error("No hay sitio para tantos flyers.");
  return best;
}
const caption = (day: number, name: number, lines: number) => (event: PieceEvent, width: number): Detail[] => [
  { fit: label(event.day ?? "", width, day), style: LABEL, what: "day" },
  { fit: fitText(name ? event.title : "", { width, lines, max: name, min: 20, leading: 1.35, ...BODY, tracking: 0.08 }), style: { ...BODY, tracking: 0.08 }, what: "title" },
  { fit: label(event.guestlist ?? "", width, 20, 2), style: { ...LABEL, fill: "#B98CFF" }, what: "guestlist" },
];
async function drawMosaic(board: Board, grid: Grid, x0: number, y0: number, align: Align, start: number, step: number, end?: number): Promise<void> {
  for (const [i, cell] of grid.cells.entries()) {
    await board.flyer(cell.event, { x: x0 + cell.x, y: y0 + cell.y, w: cell.w, h: cell.h }, { start: 0, still: true, end });
    const left = x0 + cell.x - (align === "left" ? 0 : (cell.text - cell.w) / 2); let y = y0 + cell.y + cell.h + 22;
    for (const row of shown(cell.caption)) if (!("badge" in row)) y = await board.text(row.fit, row.style, align, left, left + cell.text, y, row.what, { ...IN, start: start + i * step, end }) + 14;
  }
}
/** A brighter outline that visits each flyer in turn. */
async function tour(board: Board, cells: Box[], from: number, to: number): Promise<void> {
  if (!board.canvas.video) return;
  const each = (to - from) / cells.length;
  for (const [i, cell] of cells.entries()) await board.add({ x: cell.x - 14, y: cell.y - 14, w: cell.w + 28, h: cell.h + 28 }, `<rect x="${cell.x - 8}" y="${cell.y - 8}" width="${cell.w + 16}" height="${cell.h + 16}" fill="none" stroke="${LILAC}" stroke-width="6"/>`, { start: from + i * each, end: from + (i + 1) * each });
}
/** One guestlist label for all when it is the same every night; otherwise each night says its own. */
const shared = (events: PieceEvent[]) => events.every(event => event.guestlist === events[0].guestlist) ? { common: events[0].guestlist, events: events.map(event => ({ ...event, guestlist: null })) } : { common: null, events };

type Many = (board: Board, events: PieceEvent[], seconds: number) => Promise<void>;
/** The place as a headline and all its flyers under it, each with its night. */
const mosaico: Many = async (board, all, seconds) => {
  const { safe } = board.canvas, { x0, x1 } = centred(board.canvas), width = x1 - x0, { common, events } = shared(all);
  const { fit: head, style: HEAD } = place(all[0].venue, width, 92), foot: Detail[] = [...invite(common), { fit: address(board, width), style: { ...LABEL, fill: WHITE }, what: "site" }], room = safe.y1 - safe.y0 - head.height - 116 - tall(foot, 30);
  const grid = mosaic(events, width, room, caption(24, events.length > 4 ? 22 : 26, 2), "center");
  const top = await board.text(head, HEAD, "center", x0, x1, safe.y0 + (room - grid.h) / 2, "venue", after(0.1)) + 62;
  await drawMosaic(board, grid, x0, top, "center", 0.4, 0.2);
  await tour(board, grid.cells.map(cell => ({ x: x0 + cell.x, y: top + cell.y, w: cell.w, h: cell.h })), 2, seconds - 1.5);
  await stack(board, foot, "center", x0, x1, top + grid.h + 54, 30, 1.2);
};
/** Flyers first, and under them the nights written as a list. */
const agenda: Many = async (board, all, seconds) => {
  const { safe } = board.canvas, { x0, x1 } = safe, width = x1 - x0, { common, events } = shared(all), many = events.length > 4, DAY = { ...LABEL, tracking: 0.18 }, NAME = { ...BODY, tracking: 0.08 };
  const head = label(all[0].venue, width, 34, 2), dayWidth = Math.max(0, ...events.map(event => event.day ? measure(event.day, 23, DAY.weight, DAY.tracking) : 0)), side = dayWidth ? dayWidth + 36 : 0;
  const rows = events.map(event => ({ day: fitText(event.day ?? "", { width: dayWidth + 2, lines: 1, max: 23, min: 22, ...DAY }), name: fitText(event.title, { width: width - side, lines: 2, max: many ? 27 : 32, min: 22, leading: 1.35, ...NAME }), list: label(event.guestlist ?? "", width - side, 20) }));
  const gap = many ? 22 : 30, rowTall = (row: typeof rows[number]) => Math.max(row.day.height, row.name.height) + (row.list.height ? row.list.height + 16 : 0);
  const foot: Detail[] = [...invite(common), { fit: address(board, width), style: LABEL, what: "site" }], listTall = rows.reduce((sum, row) => sum + rowTall(row) + gap * 2 + 1, 0);
  const room = safe.y1 - safe.y0 - head.height - 44 - 12 - listTall - 36 - tall(foot, 28), grid = mosaic(events, width, room, () => [], "left");
  const top = await board.text(head, { ...LABEL, fill: WHITE }, "left", x0, x1, safe.y0 + Math.max(0, room - grid.h) / 2, "venue", after(0.1)) + 44;
  // Flyers share the row edge to edge on the left; the list below carries the names.
  let x = 0, row = 0; for (const cell of grid.cells) { if (cell.y !== row) { x = 0; row = cell.y; } cell.x = x; x += cell.w + 34; }
  await drawMosaic(board, grid, x0, top, "left", 0, 0);
  const from = 2, each = (seconds - 1.5 - from) / events.length;
  await tour(board, grid.cells.map(cell => ({ x: x0 + cell.x, y: top + cell.y, w: cell.w, h: cell.h })), from, seconds - 1.5);
  let at = top + grid.h + 12;
  for (const [i, row] of rows.entries()) {
    const start = 0.4 + i * 0.25, bottom = at + gap + rowTall(row) + gap;
    await board.text(row.day, DAY, "left", x0, x0 + dayWidth, at + gap + Math.max(0, row.name.size - row.day.size) * CAP / 2, "day", after(start));
    const under = await board.text(row.name, NAME, "left", x0 + side, x1, at + gap, "title", after(start));
    await board.text(row.list, { ...LABEL, fill: "#B98CFF" }, "left", x0 + side, x1, under + 16, "guestlist", after(start));
    await board.add({ x: x0, y: bottom, w: width, h: 1 }, `<rect x="${x0}" y="${r(bottom)}" width="${width}" height="1" fill="#4B2A80"/>`);
    if (board.canvas.video) await board.rule(x0, bottom - 1, width, { start: from + i * each, end: from + (i + 1) * each });
    at = bottom + 1;
  }
  await stack(board, foot, "left", x0, x1, at + 36, 28, 1.4);
};
/** Photo: flyers above and the place at the foot. Video: all together, then each flyer large, then all together again. */
const focos: Many = async (board, all, seconds) => {
  const { safe, video } = board.canvas, { x0, x1 } = centred(board.canvas), width = x1 - x0, { common, events } = shared(all);
  const foot: Detail[] = [{ ...place(all[0].venue, width, 70), what: "venue" }, ...invite(common), { fit: address(board, width), style: LABEL, what: "site" }], space = 64;
  const room = safe.y1 - safe.y0 - space - tall(foot, 32), grid = mosaic(events, width, room, video && events.length > 4 ? () => [] : caption(23, 24, video ? 1 : 2), "center"), spot = (seconds - 6) / events.length;
  const gridTop = safe.y0 + (room - grid.h) / 2;
  await drawMosaic(board, grid, x0, gridTop, "center", 0.3, 0.15, video ? 3 : undefined);
  if (video) {
    for (const [i, event] of events.entries()) {
      const start = 3 + i * spot, end = start + spot, later = { ...IN, start: start + 0.2, end };
      const rows: Detail[] = [...details(event, width, 46, 2), { fit: label(event.day ?? "", width, 30), style: LABEL, what: "day" }, ...invite(event.guestlist)];
      const under = tall(rows, 26), size = contain(ratioOf(event), width, room - under - 46), y = safe.y0 + (room - size.h - under - 46) / 2;
      await board.flyer(event, { x: x0 + (width - size.w) / 2, y, ...size }, { start, end, dy: 50 });
      let at = y + size.h + 46;
      for (const row of shown(rows)) at = ("badge" in row ? await badge(board, row.badge, "center", x0, x1, at, later) : await board.text(row.fit, row.style, "center", x0, x1, at, row.what, later)) + 26;
    }
    const again = new Board(board.canvas); await drawMosaic(again, grid, x0, gridTop, "center", 0, 0);
    board.layers.push(...again.layers.map(layer => ({ ...layer, still: false, dy: 0, start: 3 + events.length * spot })));
  }
  await stack(board, foot, "center", x0, x1, (video ? safe.y0 + room : gridTop + grid.h) + space, 32, 0.1);
};

// ---- Real video ----
type Real = (board: Board, events: PieceEvent[], ratio: number) => Promise<void>;
const shade = (board: Board, stops: [number, number][]) => { const { W, H } = board.canvas; return board.add({ x: 0, y: 0, w: W, h: H }, `<defs><linearGradient id="d" x1="0" y1="0" x2="0" y2="1">${stops.map(([at, alpha]) => `<stop offset="${at}" stop-color="#05010C" stop-opacity="${alpha}"/>`).join("")}</linearGradient></defs><rect width="${W}" height="${H}" fill="url(#d)"/>`, { still: true }); };
/** The nights one under another. With `draw` off it only measures. */
async function nights(board: Board, events: PieceEvent[], align: Align, x0: number, x1: number, y: number, draw: boolean, shadow = true): Promise<number> {
  const many = events.length > 3, width = x1 - x0, NAME = { ...BODY, tracking: 0.07 }, between = many ? 30 : 42;
  for (const [i, event] of events.entries()) {
    const rows: [Fit, Style, string][] = [[label(event.day ?? "", width, many ? 27 : 31), { ...LABEL, fill: WHITE }, "day"], [fitText(event.title, { width, lines: 2, max: events.length === 1 ? 62 : many ? 36 : 50, min: 26, leading: 1.3, ...NAME }), NAME, "title"],
      [line(events.length === 1 ? event.artists ?? "" : "", width, 32), BODY, "artists"], [label(event.guestlist ?? "", width, 27), LABEL, "guestlist"]];
    for (const [fit, style, what] of rows) if (fit.height) { if (draw) await board.text(fit, style, align, x0, x1, y, what, after(0.6 + i * 0.35), shadow); y += fit.height + 20; }
    y += between - 20;
  }
  return y - between;
}
const realParts = async (board: Board, all: PieceEvent[], align: Align, x0: number, x1: number, size: number) => {
  const { common, events } = shared(all), { fit: club, style: CLUB } = place(all[0].venue, x1 - x0, size);
  const foot: Detail[] = [...invite(common), { fit: address(board, x1 - x0, 27), style: { ...LABEL, fill: WHITE }, what: "site" }];
  return { events, club, CLUB, foot, list: await nights(board, events, align, x0, x1, 0, false), footTall: shown(foot).length ? tall(foot, 44) + 46 : 0 };
};
/** Place and night on one line when they fit there; otherwise one under the other, never broken at the dot. */
function together(parts: (string | null)[], width: number, style: Style, max = 36): Fit[] {
  const texts = parts.filter((text): text is string => !!text), fit = (text: string, lines: number, min: number) => fitText(text, { width, lines, max, min, leading: 1.5, ...style }), one = fit(texts.join(" · "), 1, 32);
  return one.cut ? texts.map(text => fit(text, 2, 26)) : [one];
}
/** The owner's model: full-screen video, the artist on top with place and night below, guestlist and address in the lower third. */
const poster = (align: Align, ruled: boolean): Real => async (board, all) => {
  const { safe, H } = board.canvas, { x0, x1 } = align === "left" ? safe : centred(board.canvas), width = x1 - x0, { common, events } = shared(all), one = all.length === 1 ? events[0] : null;
  const wanted = one ? one.title : all[0].venue, SMALL: Style = { ...LABEL, tracking: 0.16, fill: WHITE }, SITE: Style = { weight: "Medium", tracking: 0.1, fill: WHITE };
  const foot: Detail[] = [...invite(common), { fit: fitText(board.canvas.site ? "kongnightlife.com" : "", { width, lines: 1, max: 38, min: 30, ...SITE }), style: SITE, what: "site" }], footTop = safe.y1 - tall(foot, 34);
  const large = (lines: number, min: number, weight: Weight = "Light") => fitText(wanted, { width, lines, max: 104, min, leading: 1.2, weight, tracking: 0.06 }), alone = large(1, 58), thin = alone.cut ? large(3, 40) : alone;
  // Over footage a small headline needs body: thin only while it is large.
  const STRONG: Style = { weight: thin.size >= 84 ? "Light" : "Medium", tracking: 0.06, fill: WHITE }, head = thin.size >= 84 ? thin : ((solid: Fit) => solid.cut ? large(3, 36, "Medium") : solid)(large(thin.lines.length, 50, "Medium")), top = safe.y0 + 40, rule = ruled ? 46 : 0;
  const under: [Fit, Style, string][] = one ? [[line(one.artists ?? "", width, 36), BODY, "artists"], ...together([one.venue, one.day], width, SMALL).map((fit): [Fit, Style, string] => [fit, SMALL, "place"])] : [];
  const listTop = top + rule + head.height + 52, bottom = one ? listTop + under.reduce((sum, [fit]) => sum + (fit.height ? fit.height + 28 : 0), 0) : await nights(board, events, align, x0, x1, listTop, false);
  // Dark only behind the words: the footage stays clean in between.
  const at = (y: number) => Math.min(1, Math.max(0, y / H)), from = at(bottom + 30), to = Math.max(from, at(footTop - 40)), fade = (to - from) * 0.45;
  const soft = (k: number) => k * k * (3 - 2 * k), steps = [0.2, 0.4, 0.6, 0.8, 1];
  await shade(board, [[0, 0.42], [from, 0.52], ...steps.map((k): [number, number] => [from + fade * k, 0.52 * (1 - soft(k))]), ...steps.map((k): [number, number] => [to - fade * (1 - k), 0.5 * soft(k)]), [1, 0.62]]);
  if (ruled) await board.rule(x0, top, align === "left" ? 190 : width, { start: 0, dx: -90 });
  let y = await board.text(head, STRONG, align, x0, x1, top + rule, one ? "title" : "venue", { start: 0 }, true) + 52;
  if (one) { for (const [fit, style, what] of under) if (fit.height) y = await board.text(fit, style, align, x0, x1, y, what, after(0.4), true) + 28; } else await nights(board, events, align, x0, x1, y, true);
  await stack(board, foot, align, x0, x1, footTop, 34, 0.9, true);
};
const cartel = poster("center", false), costado = poster("left", true), lineas = poster("center", true);
/** The video in a window on black, place above, nights below. For a clip that is not vertical or is too small to fill the screen. */
const ventana: Real = async (board, all, ratio) => {
  const { safe, W, H } = board.canvas, { x0, x1 } = safe, width = x1 - x0, { events, club, CLUB, foot, list, footTall } = await realParts(board, all, "left", x0, x1, 84);
  const room = safe.y1 - safe.y0 - club.height - 50 - 54 - list - footTall, h = r(Math.min(room, ratio > 1.05 ? width / ratio : room)), y0 = r(safe.y0 + (room - h) / 2), top = r(y0 + club.height + 50);
  // Black everywhere except the window: one picture, so the clip itself is never covered by mistake.
  await board.add({ x: 0, y: 0, w: W, h: H }, `<defs><radialGradient id="g" cx=".9" cy=".08" r=".7"><stop offset="0" stop-color="#3A1680"/><stop offset=".6" stop-color="#0D041C"/><stop offset="1" stop-color="#000"/></radialGradient></defs><path fill-rule="evenodd" fill="url(#g)" d="M0 0H${W}V${H}H0ZM${x0} ${top}V${top + h}H${x1}V${top}Z"/><rect x="${x0}" y="${top}" width="${width}" height="${h}" fill="none" stroke="${PURPLE}" stroke-width="3"/>`, { still: true });
  await board.text(club, CLUB, "left", x0, x1, y0, "venue", { start: 0.1, dx: -40 });
  const y = await nights(board, events, "left", x0, x1, top + h + 54, true, false);
  await stack(board, foot, "left", x0, x1, y + 46, 44, 1.6);
  board.marks.push({ kind: "flyer", what: "window", x: x0, y: top, w: width, h });
};

// ---- The week of Miami over a real video that belongs to no event in particular ----
export const WEEK_MIN = 3, WEEK_MAX = 5;
/** What comes in at once is one picture: fewer things to move in each frame, and the same result. */
async function joined(layers: Layer[], scale: number): Promise<Layer[]> {
  const groups: Layer[][] = []; for (const layer of layers) { const last = groups.at(-1), same = last && (["start", "end", "dx", "dy", "still", "quick"] as const).every(key => last[0][key] === layer[key]); if (same) last.push(layer); else groups.push([layer]); }
  return Promise.all(groups.map(async group => { if (group.length < 2) return group[0]; const x = Math.min(...group.map(one => one.x)), y = Math.min(...group.map(one => one.y)), w = Math.max(...group.map(one => one.x + one.w)) - x, h = Math.max(...group.map(one => one.y + one.h)) - y;
    return { ...group[0], x, y, w, h, png: await sharp({ create: { width: w * scale, height: h * scale, channels: 4, background: "#00000000" } }).composite(group.map(one => ({ input: one.png, left: (one.x - x) * scale, top: (one.y - y) * scale }))).png({ compressionLevel: 3 }).toBuffer() }; }));
}
/** Three to five nights over the owner's general video: the day at the left, who plays and where at the right. */
async function weekList(canvas: Canvas, all: PieceEvent[], seconds: number): Promise<Design> {
  const board = new Board(canvas), { safe, H } = canvas, { x0, x1 } = safe, width = x1 - x0, { common, events } = shared(all), LOGO = 104, DAY = 204, col = x0 + DAY, text = x1 - col, NAME: Style = { weight: "Medium", tracking: 0.04, fill: WHITE }, PLACE: Style = { ...LABEL, tracking: 0.16, fill: "#DCD0FF" }, WHEN: Style = { weight: "Light", tracking: 0.05, fill: WHITE };
  const head = fitText("THIS WEEK", { width: width - LOGO - 40, lines: 1, max: 118, min: 60, leading: 1.2, weight: "Light", tracking: 0.05 }), under = label("IN MIAMI", width - LOGO - 40, 44), foot: Detail[] = [...invite(common), { fit: fitText(canvas.site ? "kongnightlife.com" : "", { width, lines: 1, max: 40, min: 30, weight: "Medium", tracking: 0.1 }), style: { weight: "Medium", tracking: 0.1, fill: WHITE }, what: "site" }];
  const headTall = Math.max(LOGO, head.height + 28 + under.height) + 76, footTall = shown(foot).length ? tall(foot, 32) + 52 : 0, rowsOf = (size: number) => events.map(event => { const [weekday = "", date = ""] = (event.day ?? "").split(" · ");
    return { weekday: fitText(weekday, { width: DAY - 26, lines: 1, max: size * 1.15, min: 24, leading: 1.2, ...WHEN }), date: label(date, DAY - 26, 27), words: [{ fit: fitText(event.title, { width: text, lines: 2, max: size, min: 26, leading: 1.25, ...NAME }), style: NAME, what: "title" }, { fit: fitText(event.venue, { width: text, lines: 1, max: 29, min: 20, leading: 1.4, ...PLACE }), style: PLACE, what: "venue" }, ...(event.guestlist ? [{ fit: label(event.guestlist, text, 23), style: { ...LABEL, fill: WHITE }, what: "guestlist" }] : [])] }; });
  const rowTall = (row: ReturnType<typeof rowsOf>[number]) => Math.max(row.weekday.height + 20 + row.date.height, row.words.reduce((sum, word) => sum + word.fit.height + 26, -26)), room = safe.y1 - safe.y0 - headTall - footTall; let size = events.length > 4 ? 60 : events.length > 3 ? 66 : 76, rows = rowsOf(size); while (size > 30 && rows.reduce((sum, row) => sum + rowTall(row), 0) + (rows.length - 1) * 56 > room) rows = rowsOf(size -= 2);
  const list = rows.reduce((sum, row) => sum + rowTall(row), 0), gap = Math.min(110, (room - list) / Math.max(1, rows.length - 1)), total = headTall + list + gap * (rows.length - 1) + footTall, top = safe.y0 + Math.max(0, safe.y1 - safe.y0 - total) * 0.6;
  // The lights blink: the picture is already calmed, and behind the words it is dark at every moment. Above and below the crowd is seen.
  const at = (y: number) => Math.min(1, Math.max(0, y / H)); await shade(board, [[0, 0.1], [at(top - 130), 0.2], [at(top - 20), 0.48], [at(top + total + 10), 0.48], [at(top + total + 110), 0.12], [1, 0.05]]);
  const logo = await sharp(designFile("kong-gorilla.png")).resize(LOGO * canvas.scale, LOGO * canvas.scale).png().toBuffer(); board.layers.push({ x: x0, y: r(top), w: LOGO, h: LOGO, png: logo, start: 0, still: true }); board.marks.push({ kind: "text", what: "logo", x: x0, y: r(top), w: LOGO, h: LOGO });
  const still: Partial<Layer> = { start: 0, still: true }; let y = await board.text(head, { weight: "Light", tracking: 0.05, fill: WHITE }, "left", x0 + LOGO + 40, x1, top, "headline", still, true); await board.text(under, { ...LABEL, tracking: 0.3 }, "left", x0 + LOGO + 40, x1, y + 28, "headline", still, true); y = top + headTall;
  for (const [i, row] of rows.entries()) { const when: Partial<Layer> = after(0.25 + i * 0.3), tallest = rowTall(row); await board.rule(x0, y - gap / 2 - 1, width, { start: 0.1 + i * 0.3, dx: -60 }); if (!i) board.layers.at(-1)!.y = r(y - 36);
    const under1 = await board.text(row.weekday, WHEN, "left", x0, col, y, "day", when, true); await board.text(row.date, { ...LABEL, fill: "#DCD0FF" }, "left", x0, col, under1 + 20, "day", when, true); let line1 = y; for (const word of row.words) line1 = await board.text(word.fit, word.style, "left", col, x1, line1, word.what, when, true) + 26; y += tallest + gap; }
  await stack(board, foot, "left", x0, x1, y - gap + 52, 32, 0.25 + rows.length * 0.3, true);
  return { layers: await joined(board.layers, canvas.scale), marks: board.marks, seconds };
}

const SOFT = "#DCD0FF", TILE = "#6D28D9", NIGHT = "#0A0514";
const NAME: Style = { weight: "Medium", tracking: 0.04, fill: WHITE }, WHERE: Style = { ...LABEL, tracking: 0.16, fill: SOFT }, THIN: Style = { weight: "Light", tracking: 0.05, fill: WHITE };
const fitted = (text: string, style: Style, width: number, max: number, min: number, lines = 1, leading = 1.22) => fitText(text, { width, lines, max, min, leading, weight: style.weight, tracking: style.tracking });
const dayOf = (event: PieceEvent) => { const [weekday = "", date = ""] = (event.day ?? "").split(" · "); return { weekday, date }; };
const block = (board: Board, box: Box, fill: string, opacity: number, when: Partial<Layer>, radius = 0, edge = false) => board.add({ x: box.x - 2, y: box.y - 2, w: box.w + 4, h: box.h + 4 }, `<rect x="${box.x}" y="${box.y}" width="${box.w}" height="${box.h}" rx="${radius}" fill="${fill}" fill-opacity="${opacity}"${edge ? ` stroke="${PURPLE}" stroke-width="2.5"` : ""}/>`, when);
async function gorilla(board: Board, x: number, y: number, size: number, when: Partial<Layer>) { board.layers.push({ start: 0, ...when, x: r(x), y: r(y), w: size, h: size, png: await sharp(designFile("kong-gorilla.png")).resize(size * board.canvas.scale, size * board.canvas.scale).png().toBuffer() }); board.marks.push({ kind: "text", what: "logo", x: r(x), y: r(y), w: size, h: size, start: when.start, end: when.end }); }
/** The gorilla and "THIS WEEK IN MIAMI" in one line. Returns its bottom. */
async function brand(board: Board, x0: number, x1: number, y: number, align: Align, size: number, when: Partial<Layer> = { still: true }): Promise<number> {
  const G = r(size * 2), fit = fitted("THIS WEEK IN MIAMI", { ...LABEL, tracking: 0.18 }, x1 - x0 - G - 24, size, 20), left = align === "left" ? x0 : x0 + (x1 - x0 - fit.width - G - 24) / 2;
  await gorilla(board, left, y, G, when); await board.text(fit, { ...LABEL, tracking: 0.18, fill: WHITE }, "left", left + G + 24, x1, y + (G - fit.size * CAP) / 2, "headline", when, true); return y + G;
}
/** How many nights there are and which one is on the screen. */
async function ticks(board: Board, x0: number, x1: number, y: number, times: { start: number; end?: number }[]) { const gap = 14, w = (x1 - x0 - gap * (times.length - 1)) / times.length; for (const [i, when] of times.entries()) { const box = { x: x0 + i * (w + gap), y, w, h: 6 }; await board.add(box, `<rect x="${box.x}" y="${y}" width="${w}" height="6" rx="3" fill="#FFFFFF" fill-opacity=".28"/>`, { still: true }); await board.add(box, `<rect x="${box.x}" y="${y}" width="${w}" height="6" rx="3" fill="${PURPLE}"/>`, { start: when.start, end: when.end, quick: true, ...(i ? {} : { still: true }) }); } }
/** Each night has the same time; the cut goes to the nearest beat of the video's own music. */
const shares = (from: number, seconds: number, count: number, beat: (at: number) => number) => { const cuts = Array.from({ length: count + 1 }, (_, i) => i === 0 || i === count ? from + (seconds - from) * i / count : beat(from + (seconds - from) * i / count)); return cuts.slice(0, -1).map((start, i) => ({ start, ...(i < count - 1 ? { end: cuts[i + 1] } : {}) })); };
const siteFit = (canvas: Canvas, width: number) => fitted(canvas.site ? "kongnightlife.com" : "", { weight: "Medium", tracking: 0.1, fill: WHITE }, width, 38, 28), SITE: Style = { weight: "Medium", tracking: 0.1, fill: WHITE };

/** One party at a time and very large. */
async function weekOne(canvas: Canvas, events: PieceEvent[], seconds: number, beat: (at: number) => number): Promise<Design> {
  const board = new Board(canvas), { safe } = canvas, { x0, x1 } = centred(canvas), width = x1 - x0, times = shares(0, seconds, events.length, beat), site = siteFit(canvas, width), foot = safe.y1 - site.height; await shade(board, [[0, 0.15], [0.2, 0.42], [0.78, 0.42], [1, 0.05]]);
  const top = await brand(board, x0, x1, safe.y0, "center", 40); await ticks(board, x0, x1, foot - 60, times); await board.text(site, SITE, "center", x0, x1, foot, "site", { still: true }, true);
  for (const [i, event] of events.entries()) { const { weekday, date } = dayOf(event), when: Partial<Layer> = { start: times[i].start, end: times[i].end, quick: true, ...(i ? { dy: 46 } : { still: true }) }, big = fitted(weekday, { ...THIN, weight: "ExtraLight" }, width, 320, 120), day = fitted(date, WHERE, width, 50, 30), name = fitted(event.title, THIN, width, 104, 40, 4, 1.2), where = fitted(event.venue, WHERE, width, 42, 26, 2, 1.35), who = event.guestlist;
    const total = big.height + 46 + day.height + 82 + name.height + 46 + where.height + (who ? 102 : 0), room = foot - 100 - top - 50; let y = top + 50 + Math.max(0, room - total) / 2;
    y = await board.text(big, { ...THIN, weight: "ExtraLight" }, "center", x0, x1, y, "day", when, true) + 46; y = await board.text(day, WHERE, "center", x0, x1, y, "day", when, true) + 40; await board.rule(x0 + width / 2 - 90, y, 180, when); y = await board.text(name, THIN, "center", x0, x1, y + 42, "title", when, true) + 46; y = await board.text(where, WHERE, "center", x0, x1, y, "venue", when, true); if (who) await badge(board, who, "center", x0, x1, y + 40, when); }
  return { layers: board.layers, marks: board.marks, seconds };
}
export const WEEK_ASK_SECONDS = 2;
/** A question alone for two seconds, and then the nights as the answers to choose from. */
async function weekAsk(canvas: Canvas, events: PieceEvent[], seconds: number, weekend: boolean): Promise<Design> {
  const board = new Board(canvas), { safe } = canvas, { x0, x1 } = safe, width = x1 - x0, ask: Partial<Layer> = { start: 0, still: true, end: WEEK_ASK_SECONDS }, at = WEEK_ASK_SECONDS; await shade(board, [[0, 0.3], [0.25, 0.5], [0.75, 0.5], [1, 0.15]]);
  const c = centred(canvas), lines = ["WHERE", "ARE YOU", "GOING", weekend ? "THIS WEEKEND?" : "THIS WEEK?"].map((text, i) => fitted(text, i === 3 ? NAME : THIN, c.x1 - c.x0, i === 3 ? 110 : 190, 50)), tallest = lines.reduce((sum, one) => sum + one.height + 52, 0) + 150; let y = safe.y0 + (safe.y1 - safe.y0 - tallest) / 2; await gorilla(board, 540 - 65, y, 130, ask); y += 200; for (const [i, one] of lines.entries()) y = await board.text(one, i === 3 ? { ...NAME, fill: LILAC } : THIN, "center", c.x0, c.x1, y, "question", ask, true) + 52;
  const site = siteFit(canvas, width), head = fitted("PICK YOUR NIGHT", THIN, width - 130, 84, 50), headTall = 190, gap = 22, foot = site.height ? site.height + 46 : 0; await gorilla(board, x0, safe.y0, 104, { start: at, quick: true }); await board.text(head, THIN, "left", x0 + 130, x1, safe.y0 + 22, "headline", { start: at, quick: true }, true);
  const inner = width - 150, rows = (size: number) => events.map(event => { const day = fitted((event.day ?? "").split(" · ").slice(0, 2).join(" · "), { ...LABEL, tracking: 0.16 }, inner, 32, 22), name = fitted(event.title, NAME, inner, size, 28, 2), where = fitted(event.venue, WHERE, inner, 30, 20), who = event.guestlist ? fitted(event.guestlist, LABEL, inner, 25, 20) : null; return { day, name, where, who, h: 64 + day.height + 24 + name.height + 26 + where.height + (who ? 26 + who.height : 0) }; }), room = safe.y1 - safe.y0 - headTall - foot; let size = 62, all = rows(size); const sum = () => all.reduce((n, row) => n + row.h, 0) + gap * (all.length - 1); while (size > 30 && sum() > room) all = rows(size -= 2); const extra = Math.min(46, Math.max(0, room - sum()) / all.length);
  y = safe.y0 + headTall; for (const [i, row] of all.entries()) { const when: Partial<Layer> = { start: at + 0.15 + i * 0.3, dy: 60 }, h = row.h + extra, text = x0 + 116; await block(board, { x: x0, y, w: width, h }, NIGHT, 0.84, when, 34, true); await board.add({ x: x0 + 34, y: y + h / 2 - 24, w: 48, h: 48 }, `<circle cx="${x0 + 58}" cy="${y + h / 2}" r="21" fill="none" stroke="${LILAC}" stroke-width="3.5"/>`, when);
    let line1 = y + 32 + extra / 2; line1 = await board.text(row.day, { ...LABEL, tracking: 0.16 }, "left", text, x1, line1, "day", when) + 24; line1 = await board.text(row.name, NAME, "left", text, x1, line1, "title", when) + 26; line1 = await board.text(row.where, WHERE, "left", text, x1, line1, "venue", when); if (row.who) await board.text(row.who, { ...LABEL, fill: WHITE }, "left", text, x1, line1 + 26, "guestlist", when); y += h + gap; }
  await board.text(site, SITE, "left", x0, x1, y - gap + 46, "site", { start: at + 0.3, quick: true }, true); return { layers: board.layers, marks: board.marks, seconds };
}
/** A calendar: a solid purple page for each day, with its nights beside it. */
async function weekDays(canvas: Canvas, events: PieceEvent[], seconds: number): Promise<Design> {
  const board = new Board(canvas), { safe } = canvas, { x0, x1 } = safe, width = x1 - x0, TAB = 250, inner = width - TAB - 76, site = siteFit(canvas, width), foot = site.height ? site.height + 46 : 0, days = [...new Set(events.map(event => event.day?.split(" · ").slice(0, 2).join() ?? ""))].map(day => events.filter(event => (event.day?.split(" · ").slice(0, 2).join() ?? "") === day)); await shade(board, [[0, 0.3], [0.12, 0.35], [0.8, 0.3], [1, 0.05]]);
  const make1 = (size: number) => days.map(nights => { const rows = nights.map(event => ({ name: fitted(event.title, NAME, inner, size, 26, 2), where: fitted(event.venue, WHERE, inner, 29, 20), who: event.guestlist ? fitted(event.guestlist, LABEL, inner, 24, 20) : null })), h = rows.reduce((n, row) => n + row.name.height + 24 + row.where.height + (row.who ? 22 + row.who.height : 0), 0) + (rows.length - 1) * 50 + 76; return { nights, rows, need: h, h: Math.max(224, h) }; });
  const top = await brand(board, x0, x1, safe.y0, "left", 50) + 46, room = safe.y1 - foot - top, gap = 18; let size = 66, all = make1(size); const sum = () => all.reduce((n, day) => n + day.h, 0) + gap * (all.length - 1); while (size > 28 && sum() > room) all = make1(size -= 2); const extra = Math.min(90, Math.max(0, room - sum()) / all.length); let y = top;
  for (const [i, day] of all.entries()) { const when: Partial<Layer> = i ? { start: 0.25 + i * 0.35, dx: i % 2 ? 120 : -120 } : { start: 0, still: true }, h = day.h + extra, { weekday, date } = dayOf(day.nights[0]), [month = "", number = ""] = date.split(" "), a = fitted(weekday, NAME, TAB - 40, 54, 30), b = fitted(number, { ...THIN, tracking: 0 }, TAB - 40, 132, 60), c = fitted(month, { ...LABEL, tracking: 0.2 }, TAB - 40, 30, 20), tab = a.height + 30 + b.height + 30 + c.height;
    await block(board, { x: x0, y, w: width, h }, NIGHT, 0.86, when); await block(board, { x: x0, y, w: TAB, h }, TILE, 1, when); let line1 = y + (h - tab) / 2; line1 = await board.text(a, NAME, "center", x0, x0 + TAB, line1, "day", when) + 30; line1 = await board.text(b, { ...THIN, tracking: 0 }, "center", x0, x0 + TAB, line1, "day", when) + 30; await board.text(c, { ...LABEL, tracking: 0.2, fill: WHITE }, "center", x0, x0 + TAB, line1, "day", when);
    const left = x0 + TAB + 38; line1 = y + (h - day.need) / 2 + 38; for (const row of day.rows) { line1 = await board.text(row.name, NAME, "left", left, x1, line1, "title", when) + 24; line1 = await board.text(row.where, WHERE, "left", left, x1, line1, "venue", when); if (row.who) line1 = await board.text(row.who, { ...LABEL, fill: WHITE }, "left", left, x1, line1 + 22, "guestlist", when); line1 += 50; } y += h + gap; }
  await board.text(site, SITE, "left", x0, x1, y - gap + 46, "site", { still: true }, true); return { layers: board.layers, marks: board.marks, seconds };
}
/** Almost only the video: a strip at the bottom tells one night after the other. */
async function weekStrip(canvas: Canvas, events: PieceEvent[], seconds: number, beat: (at: number) => number): Promise<Design> {
  const board = new Board(canvas), { safe } = canvas, { x0, x1 } = safe, width = x1 - x0, TAB = 190, pad = 34, inner = width - TAB - pad * 2, times = shares(0, seconds, events.length, beat), rows = events.map(event => ({ name: fitted(event.title, NAME, inner, 58, 28, 2), where: fitted(event.venue, WHERE, inner, 30, 20), who: event.guestlist ? fitted(event.guestlist, LABEL, inner, 25, 20) : null })), tallest = Math.max(150, ...rows.map(row => row.name.height + 28 + row.where.height + (row.who ? 24 + row.who.height : 0))), site = siteFit(canvas, width - pad * 2), h = pad + 20 + tallest + 34 + (site.height ? site.height + 30 : 0) + 6, top = safe.y1 - h;
  await block(board, { x: x0, y: safe.y0, w: 640, h: 104 }, NIGHT, 0.82, { still: true }, 52); await brand(board, x0 + 32, x0 + 608, safe.y0 + 18, "left", 34);
  await block(board, { x: x0, y: top, w: width, h }, NIGHT, 0.88, { still: true }, 30); await ticks(board, x0 + pad, x1 - pad, top + pad - 8, times);
  for (const [i, row] of rows.entries()) { const { weekday, date } = dayOf(events[i]), when: Partial<Layer> = { start: times[i].start, end: times[i].end, quick: true, ...(i ? { dx: 70 } : { still: true }) }, y = top + pad + 32, a = fitted(weekday, THIN, TAB - 30, 72, 30), b = fitted(date, WHERE, TAB - 30, 27, 20), left = x0 + pad + TAB, own = row.name.height + 28 + row.where.height + (row.who ? 24 + row.who.height : 0); let line1 = y + (tallest - a.height - 26 - b.height) / 2; line1 = await board.text(a, THIN, "left", x0 + pad, left, line1, "day", when) + 26; await board.text(b, WHERE, "left", x0 + pad, left, line1, "day", when);
    line1 = y + (tallest - own) / 2; line1 = await board.text(row.name, NAME, "left", left, x1 - pad, line1, "title", when) + 28; line1 = await board.text(row.where, WHERE, "left", left, x1 - pad, line1, "venue", when); if (row.who) await board.text(row.who, { ...LABEL, fill: WHITE }, "left", left, x1 - pad, line1 + 24, "guestlist", when); }
  await board.text(site, SITE, "left", x0 + pad, x1 - pad, top + h - 30 - site.height, "site", { still: true }); return { layers: board.layers, marks: board.marks, seconds };
}
/** The looks of the agenda of the week. Each one has to be told from the others at a glance: they are compared. */
export const WEEK_LOOKS = ["list", "one", "ask", "days", "strip"] as const; export type WeekLook = (typeof WEEK_LOOKS)[number];
/** `beat`: the nearest strong beat of the video's music. */
export async function designWeek(canvas: Canvas, all: PieceEvent[], clipSeconds: number, most = 15, look: WeekLook = "list", weekend = false, beat: (at: number) => number = at => at): Promise<Design> {
  const seconds = Math.max(9, Math.min(most, Math.floor(clipSeconds * 10) / 10)), made = look === "one" ? await weekOne(canvas, all, seconds, beat) : look === "ask" ? await weekAsk(canvas, all, seconds, weekend) : look === "days" ? await weekDays(canvas, all, seconds) : look === "strip" ? await weekStrip(canvas, all, seconds, beat) : await weekList(canvas, all, seconds);
  return look === "list" ? made : { ...made, layers: await joined(made.layers, canvas.scale) };
}

// ---- A flyer that is a wide banner: alone it is a thin strip, so the name carries the piece and the banner crosses it ----
export const BANNER_RATIO = 1.6;
export const isBanner = (event: PieceEvent) => !!event.flyer && ratioOf(event) >= BANNER_RATIO;
const cartelera: One = async (board, event) => {
  const { safe, W, video } = board.canvas, { x0, x1 } = safe, width = x1 - x0, gap = 34;
  const venue = label(event.venue, width, 34, 2), [weekday = "", ...rest] = (event.day ?? "").split(" · "), day = fitText([weekday, rest[0]].filter(Boolean).join(" · "), { width, lines: 1, max: 84, min: 40, weight: "ExtraLight", tracking: 0.07 });
  const below: Detail[] = [{ fit: day, style: TITLE, what: "day" }, { fit: label(rest.slice(1).join(" · "), width, 32), style: LABEL, what: "day" }, ...(event.artists ? [{ fit: line(event.artists, width, 32), style: BODY, what: "artists" }] : []), ...invite(event.guestlist), { fit: address(board, width), style: { ...LABEL, fill: WHITE }, what: "site" }];
  // In the photo nothing covers the edges, so the banner takes the whole width. In a video the buttons do.
  const bw = video ? width : W, bx = video ? x0 : 0, bh = bw / ratioOf(event), besides = venue.height + 40 + 64 + bh + 64 + tall(below, gap); let max = 168, name = title(event.title, width, max, 3);
  while (max > 40 && besides + name.fit.height > safe.y1 - safe.y0) name = title(event.title, width, max -= 8, 3); const total = besides + name.fit.height, y = safe.y0 + Math.max(0, safe.y1 - safe.y0 - total) / 2;
  const a = await board.text(venue, LABEL, "left", x0, x1, y, "venue", after(0.1)), b = await board.text(name.fit, name.style, "left", x0, x1, a + 40, "title", after(0.25)) + 64;
  await board.flyer(event, { x: bx, y: b, w: bw, h: bh }, { still: true }, false); if (!video) board.marks.at(-1)!.bleed = true;
  await board.rule(bx, b - 12, bw, { start: 0, dx: -120 }); await board.rule(bx, b + bh + 9, bw, { start: 0, dx: 120 });
  await stack(board, below, "left", x0, x1, b + bh + 64, gap, 0.5);
};

// ---- Kinds of video, to try which one works ----
export const FORMATS = ["still", "short", "hook", "list"] as const;
export type Format = (typeof FORMATS)[number];
export const HOOK_SECONDS = 1.5;
type Motion = { start: number; quick?: boolean; breathe?: boolean };
/** The flyer as large as it goes and, under it, only what is needed. Everything is there from `start` on. */
async function clean(board: Board, event: PieceEvent, motion: Motion): Promise<Box> {
  const { safe } = board.canvas, { x0, x1 } = safe, width = x1 - x0, gap = 32, when: Partial<Layer> = { start: motion.start, quick: motion.quick, still: !motion.quick }, SMALL: Style = { ...LABEL, tracking: 0.16 };
  const where = together([event.venue, event.day], width, SMALL, 46), names = [isBanner(event) ? 3 : 2, 3, 4].map(lines => title(event.title, width, isBanner(event) ? 250 : 168, lines)).find((one, i) => i === 2 || !one.fit.cut)!, site = address(board, width, 34), BADGE = 31, BH = r(BADGE * 62 / 27);
  const guest = event.guestlist ? label(event.guestlist, width - 72, BADGE).width + 68 : 0, short = guest && site.height ? label("KONGNIGHTLIFE.COM", Math.max(1, width - guest - 40), site.size) : site, row = !!guest && !!site.height && !short.cut && short.width + guest + 40 <= width;
  const footTall = row ? BH : (guest ? BH : 0) + (guest && site.height ? 30 : 0) + site.height, words = names.fit.height + where.reduce((sum, fit) => sum + gap + fit.height, 0) + (footTall ? gap + 14 + footTall : 0);
  const size = contain(ratioOf(event), width, safe.y1 - safe.y0 - words - 52), top = safe.y0 + (safe.y1 - safe.y0 - size.h - 52 - words)  * 0.6, box = { x: x0 + (width - size.w) / 2, y: top, ...size }, fills = width - size.w <= 16;
  if (!fills) await board.add({ x: x0 - 2, y: top - 2, w: width + 4, h: size.h + 4 }, `<defs><linearGradient id="p" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#2A1257"/><stop offset=".5" stop-color="#0E0620"/><stop offset="1" stop-color="#2A1257"/></linearGradient></defs><rect x="${x0 - 1.5}" y="${top - 1.5}" width="${width + 3}" height="${size.h + 3}" fill="url(#p)" stroke="${PURPLE}" stroke-width="3"/>`, when);
  await board.flyer(event, box, { ...when, breathe: motion.breathe }, fills);
  let y = await board.text(names.fit, names.style, "left", x0, x1, top + size.h + 52, "title", when);
  for (const fit of where) y = await board.text(fit, { ...SMALL, fill: LILAC }, "left", x0, x1, y + gap, "place", when);
  y += gap + 14; if (guest) await badge(board, event.guestlist!, "left", x0, x1, y, when, BADGE);
  const fit = row ? short : site; await board.text(fit, { ...LABEL, fill: WHITE }, "left", row ? x1 - fit.width : x0, x1, row ? y + (BH - fit.height) / 2 : y + (guest ? BH + 30 : 0), "site", when);
  return box;
}
/** Who, where and which night, as large as they fit. It is there in the first frame. */
async function bigLine(board: Board, event: PieceEvent): Promise<void> {
  const { safe } = board.canvas, { x0, x1 } = safe, width = x1 - x0, when: Partial<Layer> = { start: 0, still: true, end: HOOK_SECONDS }, [weekday = "", date = ""] = (event.day ?? "").split(" · ");
  const big = (text: string, max: number, lines: number, weight: Weight = "Light"): [Fit, Style] => { const style: Style = { weight, tracking: 0.05, fill: WHITE }; return [fitText(text, { width, lines, max, min: 40, leading: 1.18, ...style }), style]; };
  const rows: [Fit, Style, string][] = [[...big(event.title, 300, 4), "hook"], [...big(event.venue, 150, 2, "ExtraLight"), "hook"], [...big([weekday, date].filter(Boolean).join(" · "), 150, 1, "ExtraLight"), "hook"]], gap = 84; rows[1][1].fill = LILAC;
  let y = safe.y0 + 84 + (safe.y1 - safe.y0 - 84 - rows.reduce((sum, [fit]) => sum + fit.height, 0) - gap * 2) * 0.55; await board.rule(x0, y - 84, 300, when);
  for (const [fit, style, what] of rows) y = await board.text(fit, style, "left", x0, x1, y, what, when) + gap;
}
const NIGHT_SECONDS = 2.7, LAST_SECONDS = 0.9;
/** One flyer after the other under the same headline. `weekend`: whoever asks knows that all of them are this weekend's. */
async function listed(board: Board, all: PieceEvent[], weekend: boolean, open: boolean): Promise<void> {
  const { safe } = board.canvas, { x0, x1 } = safe, width = x1 - x0, { common, events } = shared(all), one = new Set(all.map(event => event.venue)).size === 1, gap = 26;
  const head = title(open ? `${all.length} GUESTLISTS` : `${all.length} NIGHTS`, width, 92, 1), under = label(open ? "OPEN ON KONG" : weekend ? "THIS WEEKEND" : one ? all[0].venue : "COMING UP", width, 36, 1), foot: Detail[] = [...invite(common), { fit: address(board, width), style: { ...LABEL, fill: WHITE }, what: "site" }], still: Partial<Layer> = { start: 0, still: true };
  let top = await board.text(head.fit, head.style, "left", x0, x1, safe.y0, "headline", still); top = await board.text(under, LABEL, "left", x0, x1, top + 26, "headline", still) + 26;
  const dash = (width - 20 * (events.length - 1)) / events.length; for (const [i] of events.entries()) { await board.add({ x: x0 + i * (dash + 20), y: top, w: dash, h: 4 }, `<rect x="${x0 + i * (dash + 20)}" y="${top}" width="${dash}" height="4" fill="#4B2A80"/>`, still); await board.rule(x0 + i * (dash + 20), top, dash, { start: i * NIGHT_SECONDS, quick: i > 0, still: !i }); }
  top += 28; const SMALL: Style = { ...LABEL, tracking: 0.16 }, footTall = shown(foot).length ? tall(foot, 28) + 30 : 0;
  const words = events.map(event => [title(event.title, width, 66, 2), ...[...(weekend && one ? together([event.venue, event.day], width, SMALL) : together([one ? null : event.venue, event.day], width, SMALL)), label(event.guestlist ?? "", width, 27)].filter(fit => fit.height).map(fit => ({ fit, style: SMALL }))]), most = Math.max(...words.map(rows => rows.reduce((sum, row) => sum + row.fit.height + gap, 0))), room = safe.y1 - top - footTall - most - 10;
  for (const [i, event] of events.entries()) {
    const size = contain(ratioOf(event), width, room), when: Partial<Layer> = { start: i * NIGHT_SECONDS, ...(i ? { quick: true } : { still: true }), ...(i < events.length - 1 ? { end: (i + 1) * NIGHT_SECONDS } : {}) };
    await board.flyer(event, { x: x0 + (width - size.w) / 2, y: top + (room - size.h) / 2, ...size }, when); let y = top + room + 10 + gap;
    for (const row of words[i]) y = await board.text(row.fit, row.style, "left", x0, x1, y, "night", when) + gap;
  }
  await stack(board, foot, "left", x0, x1, safe.y1 - tall(foot, 28), 28, 0); for (const layer of board.layers.slice(-shown(foot).length)) if (shown(foot).length) Object.assign(layer, { start: 0, still: true, dy: undefined });
}
export async function designFormat(canvas: Canvas, events: PieceEvent[], format: Format, seed: number, weekend = false, open = false): Promise<Design> {
  const board = new Board(canvas), seconds = { still: 8, short: 6.5, hook: HOOK_SECONDS + 7.5, list: Math.round((events.length * NIGHT_SECONDS + LAST_SECONDS) * 10) / 10 }[format];
  await backdrop(board, seed, format === "short" ? "sway" : format === "still" ? "still" : "drift", true);
  if (format === "list") await listed(board, events, weekend, open);
  else if (format === "hook") { await bigLine(board, events[0]); await clean(board, events[0], { start: HOOK_SECONDS, quick: true }); }
  else {
    const box = await clean(board, events[0], { start: 0, breathe: format === "short" });
    // The light around the flyer grows and goes out again once, and the video is back where it began.
    if (format === "short") await board.add({ x: box.x - 16, y: box.y - 16, w: box.w + 32, h: box.h + 32 }, `<rect x="${box.x - 9}" y="${box.y - 9}" width="${box.w + 18}" height="${box.h + 18}" fill="none" stroke="${LILAC}" stroke-width="6"/>`, { still: true, pulse: true });
  }
  return { layers: board.layers, marks: board.marks, seconds };
}

export const ONE_LAYOUTS = ["marco", "columna", "halo", "titular"] as const, MANY_LAYOUTS = ["mosaico", "agenda", "focos"] as const, REAL_LAYOUTS = ["cartel", "costado", "lineas"] as const;
const ones: Record<string, One> = { marco, columna, halo, titular }, manys: Record<string, Many> = { mosaico, agenda, focos }, reals: Record<string, Real> = { cartel, costado, lineas, ventana };

export async function designFlyer(canvas: Canvas, events: PieceEvent[], layout: string, seed: number): Promise<Design> {
  const board = new Board(canvas), seconds = !canvas.video ? 0 : events.length === 1 ? 13 : Math.min(20, Math.max(13, Math.ceil(6 + events.length * 2.4)));
  await backdrop(board, seed);
  if (events.length === 1) await (isBanner(events[0]) ? cartelera : ones[layout])(board, events[0]); else await manys[layout](board, events, seconds);
  return { layers: board.layers, marks: board.marks, seconds };
}
/** `window`: where the clip goes when it does not fill the screen. */
export async function designReal(canvas: Canvas, events: PieceEvent[], layout: string, ratio: number, clipSeconds: number): Promise<Design & { window: Box | null }> {
  const board = new Board(canvas);
  await reals[layout](board, events, ratio);
  return { layers: board.layers, marks: board.marks.filter(mark => mark.what !== "window"), window: board.marks.find(mark => mark.what === "window") ?? null, seconds: Math.min(16, Math.max(12, Math.floor(clipSeconds))) };
}
