import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import sharp from "sharp";
import { frameRate, kongMediaMissing, pickLayout, pieceDay, renderKongPiece, type KongPiece, type KongPieceEvent, type KongPieceInput, type KongPieceOptions } from "../server/kong-social-media/index";
import { fetchFlyer, flyerAddress, isPublicAddress, readFlyer, type FlyerNetwork } from "../server/kong-social-media/flyer";
import { designFlyer, designFormat, designReal, designWeek, WEEK_ASK_SECONDS, WEEK_LOOKS, FORMATS, FULL, HOOK_SECONDS, isBanner, MANY_LAYOUTS, ONE_LAYOUTS, PHOTO, REAL_LAYOUTS, VERTICAL, type Canvas, type Mark, type PieceEvent } from "../server/kong-social-media/layouts";
import { cleanText, fitText, measure } from "../server/kong-social-media/text";
import { sampleClip, sampleFlyer, sampleHlg, sampleSong } from "./kong-social-media-fixtures";

const dir = mkdtempSync(join(tmpdir(), "kong-pieces-test-"));
after(() => rmSync(dir, { recursive: true, force: true }));
const flyers = { tall: await sampleFlyer("Tall", 540, 960, 300), square: await sampleFlyer("Square", 700, 700, 200), wide: await sampleFlyer("Wide", 1200, 500, 20), post: await sampleFlyer("Post", 800, 1000, 150) };
const loadFlyer = async (url: string | null) => url && url in flyers ? flyers[url as keyof typeof flyers] : { heldReason: "el evento no tiene flyer" };
const event = (change: Partial<KongPieceEvent> = {}): KongPieceEvent => ({ title: "Nova Ríos", venue: "Sample Room", startsAt: "2027-01-08T03:00:00Z", flyerUrl: "post", artists: ["Nova Ríos"], guestlistFor: "ladies", ...change });
const render = (input: Partial<KongPieceInput>, options: KongPieceOptions = {}) => renderKongPiece({ kind: "flyer_photo", events: [event()], variant: 0, ...input }, { outDir: dir, loadFlyer, ...options });
const made = async (input: Partial<KongPieceInput>, options: KongPieceOptions = {}): Promise<KongPiece> => { const piece = await render(input, options); assert.ok(!("heldReason" in piece), JSON.stringify(piece)); return piece as KongPiece; };
const reason = async (input: Partial<KongPieceInput>, options: KongPieceOptions = {}) => { const piece = await render(input, options); assert.ok("heldReason" in piece, "should be held"); return (piece as { heldReason: string }).heldReason; };
const probe = (path: string) => JSON.parse(execFileSync("ffprobe", ["-v", "error", "-show_streams", "-show_format", "-count_frames", "-of", "json", path], { encoding: "utf8" }));
/** One pixel in the middle of a frame, as the viewer sees it. */
const pixel = (path: string, x: number, y: number, at = 0.5) => [...execFileSync("ffmpeg", ["-v", "error", "-ss", String(at), "-i", path, "-frames:v", "1", "-vf", `crop=8:8:${x}:${y},scale=1:1:in_color_matrix=bt709,format=rgb24`, "-f", "rawvideo", "-"])];

test("text keeps accents, drops emojis and says which letters it cannot write", () => {
  assert.deepEqual(cleanText("  Ñandú ✨ Ünïcode\u200b × Straße "), { text: "ÑANDÚ ÜNÏCODE × STRASSE", missing: [] });
  assert.equal(cleanText("ТЕХНО").text, "ТЕХНО");
  assert.deepEqual(cleanText("DJ 東京").missing, ["東", "京"]);
});
test("text fits its room at any length, and never starts a line with a joiner", () => {
  for (const text of ["A", "", "SUPERCALIFRAGILISTICEXPIALIDOCIOUSSUPERCALIFRAGILISTIC", "ONE + TWO + THREE + FOUR B2B FIVE", "WORD ".repeat(80).trim()]) {
    const fit = fitText(text, { width: 500, lines: 3, max: 80, min: 30, weight: "ExtraLight", tracking: 0.07 });
    assert.ok(fit.lines.length <= 3);
    for (const line of fit.lines) { assert.ok(measure(line, fit.size, "ExtraLight", 0.07) <= 500, line); assert.doesNotMatch(line, /^(?:\+|B2B)/); }
  }
  assert.ok(fitText("WORD ".repeat(80).trim(), { width: 500, lines: 3, max: 80, min: 30, weight: "Light", tracking: 0 }).cut);
});
test("the day is Miami's, and the hour is written only when it is confirmed", () => {
  assert.equal(pieceDay("2027-01-08T03:00:00Z"), "THU · JAN 7");
  assert.equal(pieceDay("2027-01-08T03:00:00Z", true), "THU · JAN 7 · 10 PM");
  assert.equal(pieceDay("2027-01-08", true), "FRI · JAN 8");
  assert.equal(pieceDay("2027-02-31"), null); assert.equal(pieceDay("soon"), null); assert.equal(pieceDay(null), null);
});
test("neighbours in the week never repeat a layout, and the same variant always gives the same one", () => {
  for (const [kind, events, count] of [["flyer_photo", 1, 4], ["flyer_video", 3, 3], ["real_video", 1, 3]] as const) assert.equal(new Set(Array.from({ length: count }, (_, i) => pickLayout(kind, events, i).layout)).size, count);
  assert.deepEqual(pickLayout("flyer_photo", 1, "test-b"), pickLayout("flyer_photo", 1, "test-b"));
  assert.equal(pickLayout("flyer_photo", 1, "halo").layout, "halo");
});

const LONG = "INTERMINABLE PRESENTS: KILO VEGA B2B ÁMBAR LUNA + TONO SUR, NOVA RÍOS & MANY MORE FRIENDS";
const piece = (flyer: keyof typeof flyers, change: Partial<PieceEvent> = {}): PieceEvent => ({ title: "NOVA RÍOS", venue: "SAMPLE ROOM", day: "THU · JAN 7", artists: null, guestlist: "LADIES GUESTLIST", flyer: flyers[flyer], ...change });
function check(marks: Mark[], canvas: Canvas, name: string) {
  const { y0, y1 } = canvas.safe, live = (a: Mark, b: Mark) => (a.start ?? 0) < (b.end ?? 99) - 0.01 && (b.start ?? 0) < (a.end ?? 99) - 0.01;
  for (const mark of marks) {
    // Only a wide banner in a photo goes from edge to edge: nothing covers the sides there.
    const edge = mark.bleed && !canvas.video && mark.kind === "flyer", x0 = edge ? 0 : canvas.safe.x0, x1 = edge ? canvas.W : canvas.safe.x1;
    const where = `${name}: ${mark.kind} ${mark.what} ${JSON.stringify(mark)}`;
    assert.ok(mark.w > 0 && mark.h > 0, where);
    assert.ok(mark.x >= x0 - 1 && mark.y >= y0 - 1 && mark.x + mark.w <= x1 + 1 && mark.y + mark.h <= y1 + 1, `outside the safe area, ${where}`);
    if (mark.kind === "flyer") { assert.ok(Math.abs(mark.w / mark.h - mark.ratio!) < mark.ratio! * 0.02, `flyer out of shape, ${where}`); assert.ok(Math.min(mark.w, mark.h) >= 90, `flyer too small, ${where}`); }
  }
  for (const [i, a] of marks.entries()) for (const b of marks.slice(i + 1)) assert.ok(!live(a, b) || a.x + a.w <= b.x + 1 || b.x + b.w <= a.x + 1 || a.y + a.h <= b.y + 1 || b.y + b.h <= a.y + 1, `${name}: overlap of ${JSON.stringify(a)} and ${JSON.stringify(b)}`);
}
test("one event: every layout keeps the flyer whole, inside the free area and without overlaps", async () => {
  for (const canvas of [PHOTO, VERTICAL]) for (const layout of ONE_LAYOUTS) for (const [name, one] of Object.entries({ post: piece("post"), tall: piece("tall", { guestlist: null, day: null }), wide: piece("wide", { artists: "TONO SUR, MAR & OLA" }), long: piece("square", { title: LONG, venue: "THE VERY LONG NAMED SAMPLE ROOM & GARDEN TERRACE", artists: "TONO SUR, MAR & OLA, KILO VEGA", guestlist: "GUESTLIST FOR EVERYONE · 21+" }) })) {
    const { marks } = await designFlyer(canvas, [one], layout, 1);
    check(marks, canvas, `${layout} ${name} ${canvas.H}`);
    assert.ok(marks.some(mark => mark.what === "site")); assert.ok(!marks.some(mark => mark.cut), `${layout} ${name} cuts a text`);
  }
});
test("left layouts use the whole width: no empty half next to a square or a very tall flyer", async () => {
  for (const canvas of [PHOTO, VERTICAL]) for (const layout of ["titular", "columna"]) for (const shape of ["square", "post", "tall"] as const) {
    const { marks } = await designFlyer(canvas, [piece(shape, { title: "CLAPTONE + D.O.D + JULIA SANDSTORM" })], layout, 0), flyer = marks.find(mark => mark.kind === "flyer")!, width = canvas.safe.x1 - canvas.safe.x0, name = `${layout} ${shape} ${canvas.H}`;
    if (shape === "square") assert.ok(flyer.w > width * 0.75, `${name}: ${flyer.w} of ${width}`);
    if (shape === "tall") assert.ok(marks.some(mark => mark.what === "title" && mark.x > flyer.x + flyer.w), `${name}: words beside the flyer`);
    else assert.ok(Math.abs(flyer.x + flyer.w / 2 - (canvas.safe.x0 + canvas.safe.x1) / 2) < 20, `${name}: centred`);
  }
  for (const canvas of [PHOTO, VERTICAL]) for (const shape of ["square", "post", "tall"] as const) {
    const edge = Math.max(...(await designFlyer(canvas, [piece(shape), piece(shape), piece(shape)], "agenda", 0)).marks.filter(mark => mark.kind === "flyer").map(mark => mark.x + mark.w));
    assert.ok(edge > canvas.safe.x1 - 30, `agenda ${shape} ${canvas.H}: reaches ${edge}`);
  }
});
test("several nights: every layout shows all the flyers whole, without overlaps", async () => {
  const nights = [piece("post"), piece("square", { title: "KILO VEGA + ÁMBAR LUNA", day: "FRI · JAN 8" }), piece("tall", { guestlist: null, day: "SAT · JAN 9" }), piece("wide", { guestlist: "GUESTLIST FOR EVERYONE", title: LONG, day: null }), piece("post", { title: "MAR & OLA" }), piece("square", { title: "SEXTO" })];
  for (const canvas of [PHOTO, VERTICAL]) for (const layout of MANY_LAYOUTS) for (const count of [2, 3, 4, 6]) {
    if (count > 4 && !Array.from({ length: 4 }, (_, i) => pickLayout(canvas.video ? "flyer_video" : "flyer_photo", count, i).layout).includes(layout)) continue;
    const { marks, seconds } = await designFlyer(canvas, nights.slice(0, count), layout, 0);
    check(marks, canvas, `${layout} ${count} ${canvas.H}`);
    assert.ok(marks.filter(mark => mark.kind === "flyer").length >= count);
    assert.ok(!marks.some(mark => mark.cut && mark.what !== "title"), `${layout} ${count} cuts a day or a guestlist`);
    if (canvas.video) assert.ok(seconds >= 12 && seconds <= 20);
  }
});
test("real video: words stay inside the free area; the first layouts leave the middle of the picture clean", async () => {
  const nights = [piece("post"), piece("post", { title: LONG }), piece("post", { title: "SEXTO", guestlist: null })];
  for (const layout of [...REAL_LAYOUTS, "ventana"]) for (const events of [[nights[0]], [piece("post", { title: LONG, artists: "MAR & OLA" })], nights]) {
    const { marks, seconds } = await designReal(VERTICAL, events, layout, 9 / 16, 40);
    check(marks, VERTICAL, `${layout} ${events.length}`); assert.ok(seconds >= 12 && seconds <= 20);
  }
  const { marks } = await designReal(VERTICAL, [nights[0]], "cartel", 9 / 16, 14);
  assert.ok(!marks.some(mark => mark.y + mark.h > 620 && mark.y < 1200), "the middle is for the footage");
});
const agenda = (count: number, change: (i: number) => Partial<PieceEvent> = () => ({})) => Array.from({ length: count }, (_, i): PieceEvent => ({ title: ["NOVA RÍOS", LONG, "KILO VEGA + ÁMBAR LUNA", "MOOD SAMPLE: TONO & SUR", "SEXTO"][i], venue: ["SAMPLE ROOM", "THE VERY LONG NAMED SAMPLE ROOM & GARDEN TERRACE", "OTHER ROOM", "THIRD GARDEN", "FIFTH"][i], day: `${["WED", "FRI", "SAT", "SAT", "SUN"][i]} · JAN ${[6, 8, 9, 9, 10][i]}`, artists: null, guestlist: null, ...change(i) }));
test("the agenda of the week: three to five nights inside the free area, nothing on top of anything, and read on a phone", async () => {
  for (const count of [3, 4, 5]) for (const [name, change] of [["none", () => ({})], ["all", () => ({ guestlist: "LADIES GUESTLIST" })], ["mixed", (i: number) => ({ guestlist: i % 2 ? "GUESTLIST FOR EVERYONE" : null })]] as const) for (const site of [true, false]) {
    const { marks, seconds } = await designWeek({ ...FULL, site }, agenda(count, change), 30); check(marks, FULL, `week ${count} ${name}`); assert.equal(seconds, 15); const of = (what: string) => marks.filter(mark => mark.what === what);
    assert.equal(of("title").length, count); assert.equal(of("venue").length, count); assert.equal(of("site").length, site ? 1 : 0); assert.equal(of("logo").length, 1); assert.ok(of("title").every(mark => mark.h >= 20), JSON.stringify(of("title")));
    if (name === "none") assert.ok(!marks.some(mark => /guestlist|badge/.test(mark.what)), "no list, no word of it");
  }
  assert.equal((await designWeek(FULL, agenda(5), 11.64)).seconds, 11.6, "it never goes round"); assert.equal((await designWeek(FULL, agenda(5), 30, 9)).seconds, 9);
});
test("the looks of the agenda: each one shows every night, inside the free area, with time to read it, and is not like the others", async () => {
  const tops = new Map<string, string>(); for (const look of WEEK_LOOKS) for (const count of look === "list" || look === "days" ? [3, 5] : [3, 4]) for (const list of [null, "GUESTLIST FOR EVERYONE"]) for (const site of [true, false]) for (const length of [30, 9.4]) {
    const all = agenda(count, () => ({ guestlist: list })), { marks, seconds, layers } = await designWeek({ ...FULL, site }, all, length, 15, look, count === 3); check(marks, FULL, `${look} ${count} ${list} ${length}`); assert.equal(seconds, length > 15 ? 15 : 9.4); assert.ok(layers.length);
    const of = (what: string) => marks.filter(mark => mark.what === what); assert.equal(of("title").length, count, look); assert.equal(of("venue").length, count, look); assert.equal(of("site").length, site ? 1 : 0, look); assert.ok(of("logo").length >= 1, look); assert.equal(of("guestlist").length, list ? look === "list" ? 1 : count : 0, look); assert.ok(of("title").filter(mark => mark.cut).length <= 1 /* only the endless one ends in dots */ && of("title").every(mark => (mark.end ?? seconds) - (mark.start ?? 0) >= 2 && mark.h >= 18), `${look} ${JSON.stringify(of("title"))}`);
    if (look === "ask") assert.ok(of("question").length === 4 && of("question").every(mark => mark.end === WEEK_ASK_SECONDS)); if (look === "strip") assert.ok(!marks.some(mark => mark.y > 320 && mark.y < 1000), "the middle is for the video"); if (!site && !list && count === 3 && length === 30) tops.set(look, of("title").map(mark => Math.round(mark.y / 40)).join());
  }
  assert.equal(new Set(tops.values()).size, 5); const beat = await designWeek(FULL, agenda(4), 12, 15, "one", false, at => at + 0.1); assert.deepEqual(beat.marks.filter(mark => mark.what === "title").map(mark => Math.round(mark.start! * 10) / 10), [0, 3.1, 6.1, 9.1], "on the beat");
});
const KINDS = { post: piece("post"), tall: piece("tall", { guestlist: null, day: null }), wide: piece("wide", { guestlist: "GUESTLIST FOR EVERYONE" }), long: piece("square", { title: LONG, venue: "THE VERY LONG NAMED SAMPLE ROOM & GARDEN TERRACE", guestlist: "GUESTLIST FOR EVERYONE · 21+" }) };
const threeNights = [piece("post"), piece("square", { title: "KILO VEGA + ÁMBAR LUNA", venue: "OTHER ROOM", day: "FRI · JAN 8" }), piece("tall", { guestlist: null, venue: "THIRD GARDEN", day: "SAT · JAN 9" })];
test("the kinds of video: whole flyer, inside the free area, nothing on top of anything, and large", async () => {
  for (const format of FORMATS) for (const [name, events] of format === "list" ? [["three", threeNights], ["two long", [KINDS.long, KINDS.wide]], ["four", [...threeNights, KINDS.long]]] as const : Object.entries(KINDS).map(([name, one]) => [name, [one]] as const)) {
    const { marks, seconds } = await designFormat(FULL, [...events], format, 1, true); check(marks, FULL, `${format} ${name}`); assert.equal(marks.filter(mark => mark.kind === "flyer").length, events.length); assert.ok(!marks.some(mark => mark.cut && mark.what !== "night"), `${format} ${name} cuts a text`); assert.ok(marks.some(mark => mark.what === "site"));
    // The picture is full down to where the apps write.
    const bottom = Math.max(...marks.map(mark => mark.y + mark.h)), top = Math.min(...marks.map(mark => mark.y)); if (format !== "list" && name === "post") assert.ok(bottom > 1380 && bottom - top > 1050, `${format}: from ${top} to ${bottom}`);
    const [low, high] = { still: [7, 8], short: [6, 7], hook: [8, 10], list: [5, 12] }[format]; assert.ok(seconds >= low && seconds <= high, `${format} ${seconds}`);
  }
  for (const format of ["still", "short"] as const) assert.ok((await designFormat(FULL, [KINDS.post], format, 1)).marks.every(mark => !mark.start && mark.end === undefined), `${format}: everything from the first frame`);
  const { marks: hook } = await designFormat(FULL, [KINDS.post], "hook", 1), line = hook.filter(mark => mark.what === "hook"); assert.equal(line.length, 3); assert.ok(line.every(mark => mark.start === 0 && mark.end === HOOK_SECONDS)); assert.equal(hook.find(mark => mark.kind === "flyer")!.start, HOOK_SECONDS);
  const { marks: list } = await designFormat(FULL, threeNights, "list", 1, true), shown = list.filter(mark => mark.kind === "flyer"); assert.equal(shown[0].start, 0); assert.ok(shown.every((mark, i) => !i || mark.start === shown[i - 1].end)); assert.ok(shown[1].w > 780, "a square flyer nearly as wide as the screen"); const { marks: open } = await designFormat(FULL, threeNights, "list", 1, false, true); check(open, FULL, "open guestlists"); assert.ok(open.find(mark => mark.what === "headline")!.w > list.find(mark => mark.what === "headline")!.w * 1.2, "3 GUESTLISTS, and not 3 NIGHTS"); assert.ok(!(await designFormat({ ...FULL, site: false }, threeNights, "list", 1)).marks.some(mark => mark.what === "site"));
});
test("a wide banner has its own layout: large name, and the banner across the piece", async () => {
  assert.deepEqual([isBanner(piece("wide")), isBanner(piece("square"))], [true, false]); for (const layout of ONE_LAYOUTS) { const { marks } = await designFlyer(PHOTO, [piece("wide")], layout, 0), flyer = marks.find(mark => mark.kind === "flyer")!; assert.equal(flyer.w, 1080); assert.ok(marks.find(mark => mark.what === "title")!.h > 110, `${layout}: large name`); } assert.equal((await made({ events: [event({ flyerUrl: "wide" })] })).layout, "cartelera");
});
test("the kinds as files: the still one does not move, the short one ends where it began, and the hook is there at once", async () => {
  const frame = (path: string, at: number) => execFileSync("ffmpeg", ["-v", "error", "-ss", String(at), "-i", path, "-frames:v", "1", "-vf", "scale=108:192,format=gray", "-f", "rawvideo", "-"]), apart = (a: Buffer, b: Buffer) => a.reduce((sum, value, i) => sum + Math.abs(value - b[i]), 0) / a.length;
  const still = await made({ kind: "flyer_video", format: "still" }), short = await made({ kind: "flyer_video", format: "short" }), hook = await made({ kind: "flyer_video", format: "hook" }); assert.deepEqual([still, short, hook].map(row => [row.width, row.height, row.audio, row.layout, row.seconds]), [[1080, 1920, "none", "still", 8], [1080, 1920, "none", "short", 6.5], [1080, 1920, "none", "hook", 9]]);
  assert.ok(apart(frame(still.path, 0), frame(still.path, 7.9)) < 0.6); const turn = apart(frame(short.path, 0), frame(short.path, 6.45)), middle = apart(frame(short.path, 0), frame(short.path, 3.25)); assert.ok(turn < 0.8 && middle > turn * 1.5, `${turn} ${middle}`); const first = frame(hook.path, 0); assert.ok(Math.max(...first) > 200, "words in the first frame"); assert.ok(apart(first, frame(hook.path, 2.2)) > 8, "then the flyer");
  const list = await made({ kind: "flyer_video", format: "list", weekend: true, events: [event(), event({ venue: "Other Room", startsAt: "2027-01-09T03:00:00Z", flyerUrl: "square" })] }); assert.equal(list.seconds, 6.3); assert.match(await reason({ kind: "flyer_video", format: "list" }), /de 2 a 4 noches/); assert.match(await reason({ kind: "flyer_video", format: "still", events: [event(), event()] }), /una sola noche/); assert.match(await reason({ kind: "flyer_video", events: [event(), event({ venue: "Other Room" })] }), /lugares distintos/);
});
test("TikTok's file fits where he uploads it: under its limit, same size in pixels, and close to the master", async () => {
  const clip = sampleClip(join(dir, "heavy.mp4"), { seconds: 7, fps: 60, source: "testsrc2=s=1080x1920:r=60:d=7,noise=alls=14:allf=t" }), song = sampleSong(join(dir, "light-song.mp3")), input = { kind: "real_video" as const, clipPath: clip, songPath: song, webAddress: false }, whole = await made(input, { previewSeconds: 2 }), light = await made({ ...input, maxBytes: 900_000 }, { previewSeconds: 2 });
  assert.ok(whole.bytes > 900_000 * 3); assert.ok(light.bytes <= 900_000 && light.bytes > 900_000 * 0.7, String(light.bytes)); assert.notEqual(light.sha256, whole.sha256); const info = probe(light.path), video = info.streams.find((row: any) => row.codec_type === "video"); assert.deepEqual([video.width, video.height, video.avg_frame_rate, video.color_space], [1080, 1920, "30/1", "bt709"]); assert.ok(info.streams.some((row: any) => row.codec_type === "audio")); assert.ok(Math.abs(Number(video.duration) - 2) < 0.1); assert.ok(!JSON.stringify(info).includes("+25.79"));
  assert.equal(probe(whole.path).streams.find((row: any) => row.codec_type === "video").avg_frame_rate, "60/1", "the other networks keep theirs");
  // One that already fits is the master itself, not a second copy.
  const small = { kind: "flyer_video" as const, format: "still" as const }, same = await made(small); assert.ok(same.bytes < 3_600_000); assert.equal((await made({ ...small, maxBytes: 3_600_000 })).sha256, same.sha256); assert.match(await reason({ ...input, maxBytes: 60_000 }, { previewSeconds: 2 }), /no cabe en 0\.1 MB/);
});
test("without the web address nothing of it is written", async () => {
  for (const layout of ONE_LAYOUTS) assert.ok(!(await designFlyer({ ...VERTICAL, site: false }, [piece("post")], layout, 0)).marks.some(mark => mark.what === "site"));
  for (const layout of MANY_LAYOUTS) assert.ok(!(await designFlyer({ ...VERTICAL, site: false }, [piece("post"), piece("wide")], layout, 0)).marks.some(mark => mark.what === "site"));
  for (const layout of REAL_LAYOUTS) assert.ok(!(await designReal({ ...VERTICAL, site: false }, [piece("post")], layout, 0.56, 14)).marks.some(mark => mark.what === "site"));
});

test("photo: 1080x1350 JPG, its hash is the file's, and the same order gives the same file", async () => {
  const one = await made({}), again = await made({}), other = await made({ variant: 1 }), meta = await sharp(one.path).metadata();
  assert.deepEqual([meta.format, meta.width, meta.height, one.width, one.height, one.seconds], ["jpeg", 1080, 1350, 1080, 1350, undefined]);
  assert.equal(one.sha256, createHash("sha256").update(readFileSync(one.path)).digest("hex")); assert.equal(one.sha256, again.sha256); assert.notEqual(one.sha256, other.sha256);
  assert.notEqual((await made({ webAddress: false })).sha256, one.sha256);
});
test("held with a clear reason in Spanish", async () => {
  assert.match(await reason({ events: [event({ flyerUrl: null })] }), /NOVA RÍOS: el evento no tiene flyer/);
  assert.match(await reason({ events: [event({ artists: [] })] }), /Falta el artista/);
  assert.match(await reason({ events: [] }), /No hay eventos/);
  assert.match(await reason({ events: [event(), event({ venue: "Other" })] }), /lugares distintos/);
  assert.match(await reason({ events: Array.from({ length: 7 }, () => event()) }), /caben 6/);
  assert.match(await reason({ events: [event({ title: "Ladies free entry" })] }), /entrada gratis/);
  assert.match(await reason({ events: [event({ title: "東京" })] }), /tipografía/);
  assert.match(await reason({ kind: "real_video" }), /Falta el video real/);
  assert.match(await reason({ kind: "real_video", clipPath: "clip.mp4" }), /No se encuentra/);
  const list = join(dir, "list.mp4"); writeFileSync(list, "#EXTM3U\n#EXTINF:10,\nhttp://127.0.0.1/a.ts\n");
  assert.match(await reason({ kind: "real_video", clipPath: list }), /dañado|tipo conocido/);
  assert.ok("sha256" in await made({ events: [event({ title: "Free Your Mind", artists: ["Kilo Vega"] })] }), "a night may be called Free");
});

test("flyer addresses: only KONG's hosts, and a photo of the club is not a flyer", () => {
  const why = (url: string | null) => { const result = flyerAddress(url); return result instanceof URL ? result.href : result.heldReason; };
  assert.equal(why("/api/image-proxy?url=https%3A%2F%2Fwww.sevenrooms.com%2Fx"), "https://kongnightlife.com/api/image-proxy?url=https%3A%2F%2Fwww.sevenrooms.com%2Fx");
  assert.equal(why("https://dice-media.imgix.net/a.jpg"), "https://dice-media.imgix.net/a.jpg");
  for (const bad of ["http://dice-media.imgix.net/a.jpg", "https://dice-media.imgix.net:8443/a.jpg", "https://u:p@dice-media.imgix.net/a.jpg", "file:///etc/passwd", "data:image/png;base64,AA", "https://dice-media.imgix.net.evil.test/a.jpg", "//evil.test/a.jpg", "https://127.0.0.1/a.jpg", "https://[::1]/a.jpg", "https://"]) assert.doesNotMatch(why(bad), /^https:/, bad);
  for (const none of [null, "", "/uploads/venues/space.webp", "/assets/assets/images/empty-events.f7.png"]) assert.match(why(none), /no tiene flyer/);
});
test("private, reserved and tunnel addresses are refused", () => {
  for (const bad of ["127.0.0.1", "10.1.2.3", "172.20.0.1", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "224.0.0.1", "::1", "::", "fe80::1", "fc00::1", "::ffff:10.0.0.1", "::ffff:8.8.8.8", "64:ff9b::a00:1", "2002:a00:1::", "2001::1", "2001:db8::1", "x"]) assert.equal(isPublicAddress(bad), false, bad);
  for (const good of ["8.8.8.8", "151.101.2.208", "2606:4700::1111", "2001:4860:4860::8888"]) assert.equal(isPublicAddress(good), true, good);
});
test("download: checks every step of a redirect, the address, the size and the type", async () => {
  const jpg = await sharp(flyers.post.image).jpeg().toBuffer(), calls: string[] = [];
  const net = (change: Partial<{ address: string; answers: Record<string, { status: number; location?: string; type?: string; body?: Buffer } | Error> }> = {}): FlyerNetwork => ({
    lookup: async () => [{ address: change.address ?? "151.101.2.208", family: 4 }],
    get: async (url, address) => { calls.push(`${url.href} ${address.address}`); const answer = change.answers?.[url.pathname] ?? { status: 200, type: "image/jpeg", body: jpg }; if (answer instanceof Error) throw answer; return { type: "", body: Buffer.alloc(0), ...answer }; },
  });
  const url = "https://dice-media.imgix.net/a.jpg", why = async (network: FlyerNetwork) => { const result = await fetchFlyer(url, network); return "heldReason" in result ? result.heldReason : "ok"; };
  const good = await fetchFlyer(url, net()); assert.ok("image" in good && good.width === 800 && good.height === 1000);
  calls.length = 0; assert.match(await why(net({ address: "10.0.0.5" })), /red privada/); assert.equal(calls.length, 0, "nothing is asked to a private address");
  assert.match(await why(net({ answers: { "/a.jpg": { status: 302, location: "http://169.254.169.254/latest" } } })), /no es segura/);
  assert.match(await why(net({ answers: { "/a.jpg": { status: 302, location: "https://evil.test/a.jpg" } } })), /lista permitida/);
  assert.equal(await why(net({ answers: { "/a.jpg": { status: 302, location: "/b.jpg" } } })), "ok");
  assert.match(await why(net({ answers: { "/a.jpg": { status: 302, location: "/a.jpg" } } })), /demasiadas vueltas/);
  assert.match(await why(net({ answers: { "/a.jpg": { status: 404 } } })), /404/);
  assert.match(await why(net({ answers: { "/a.jpg": new Error("grande") } })), /pesa demasiado/);
  assert.match(await why(net({ answers: { "/a.jpg": { status: 200, type: "text/html", body: Buffer.from("<html>") } } })), /no lleva a una foto/);
  assert.match(await why(net({ answers: { "/a.jpg": { status: 200, type: "image/svg+xml", body: Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>") } } })), /JPG, PNG o WebP/);
  assert.match(await why(net({ answers: { "/a.jpg": { status: 200, type: "image/jpeg", body: jpg.subarray(0, 900) } } })), /dañado/);
  const tiny = await readFlyer(await sharp(flyers.post.image).resize(100).png().toBuffer()); assert.ok("heldReason" in tiny && /pequeño/.test(tiny.heldReason));
});

test("the frame rate is the clip's own", () => {
  assert.equal(frameRate("30/1", "30/1"), "30"); assert.equal(frameRate("60/1", "21540/361"), "60"); assert.equal(frameRate("30000/1001", "30000/1001"), "30000/1001"); assert.equal(frameRate("240/1", "240/1"), "60"); assert.equal(frameRate("600/1", "29.98/1"), "30000/1001");
});
const ready = spawnSync("ffmpeg", ["-version"]).status === 0 && !(await kongMediaMissing()).length, skip = ready ? false : "ffmpeg is not on this machine";
test("flyer video: 1080x1920, its full length, no sound track, normal colours, nothing left behind", { skip }, async () => {
  const one = await made({ kind: "flyer_video", variant: "marco" }), info = probe(one.path), video = info.streams[0];
  assert.equal(info.streams.length, 1, "no sound track"); assert.equal(one.audio, "none"); assert.equal(one.seconds, 13);
  assert.deepEqual([video.codec_name, video.width, video.height, video.pix_fmt, video.profile, video.r_frame_rate, Number(video.nb_read_frames), video.color_space], ["h264", 1080, 1920, "yuv420p", "High", "30/1", 390, "bt709"]);
  assert.ok(Math.abs(Number(info.format.duration) - 13) < 0.05); assert.equal(one.sha256, createHash("sha256").update(readFileSync(one.path)).digest("hex"));
  // A plain corner of the flyer must keep its colour.
  const place = (await designFlyer(VERTICAL, [piece("post")], "marco", 0)).marks.find(mark => mark.kind === "flyer")!, seen = pixel(one.path, Math.round(place.x + place.w * 0.06), Math.round(place.y + place.h * 0.5), 12.5);
  const source = [...await sharp(flyers.post.image).extract({ left: 46, top: 498, width: 8, height: 8 }).resize(1, 1).removeAlpha().raw().toBuffer()];
  assert.ok(seen.every((value, i) => Math.abs(value - source[i]) < 8), `colour ${seen} should be ${source}`);
  assert.deepEqual(readdirSync(dir).filter(name => name.startsWith(".parts-")), []);
});
test("real video: the sound and the place recorded in the clip never go out; 60 frames stay 60", { skip }, async () => {
  const clip = sampleClip(join(dir, "clip.mov"), { seconds: 7, fps: 60 }), one = await made({ kind: "real_video", clipPath: clip, resolution: "2160p" }, { previewSeconds: 1 }), info = probe(one.path);
  assert.equal(info.streams.length, 1); assert.deepEqual([info.streams[0].r_frame_rate, one.width, one.height], ["60/1", 1080, 1920], "a clip that is not 4K is never enlarged");
  assert.doesNotMatch(JSON.stringify(info), /25\.79|SAMPLE/); assert.ok(!readFileSync(one.path).includes("+25.79"));
  const cut = await made({ kind: "real_video", clipPath: clip, clipStart: 0.5, clipEnd: 6.5 }); assert.equal(cut.seconds, 6); assert.equal(Number(probe(cut.path).streams[0].nb_read_frames), 360);
  assert.match(await reason({ kind: "real_video", clipPath: clip, clipStart: 3, clipEnd: 12 }), /parte elegida/);
  assert.match(await reason({ kind: "real_video", clipPath: sampleClip(join(dir, "small.mp4"), { size: "540x960", seconds: 7 }) }), /demasiado pequeño/);
  assert.match(await reason({ kind: "real_video", clipPath: sampleClip(join(dir, "short.mp4"), { seconds: 2 }) }), /menos de 6/);
  assert.equal((await made({ kind: "real_video", clipPath: sampleClip(join(dir, "wide.mp4"), { size: "1920x1080", seconds: 7 }) }, { previewSeconds: 1 })).layout, "ventana");
});
test("the agenda of the week over a general video: the whole clip, with its own sound and without its place, and its lights brought down", { skip }, async () => {
  const clip = sampleClip(join(dir, "general.mov"), { seconds: 12 }), nights = ["Sample Room", "Other Room", "Third Garden"].map((venue, i) => event({ venue, title: ["Nova Ríos", "Kilo Vega", "Ámbar Luna"][i], artists: ["Nova Ríos"], guestlistFor: null, flyerUrl: null })), one = await made({ kind: "real_video", format: "week", clipPath: clip, events: nights }), info = probe(one.path);
  assert.deepEqual([one.layout, one.width, one.height, info.streams.length, one.audio], ["semana-list", 1080, 1920, 2, "clip"]); assert.equal(info.streams[1].codec_name, "aac"); assert.ok(Math.abs(Number(info.streams[1].duration) - Number(info.streams[0].duration)) < 0.1, "picture and sound end together"); assert.ok(one.seconds! > 11 && one.seconds! <= 12); assert.doesNotMatch(JSON.stringify(info), /25\.79|SAMPLE/);
  const white = join(dir, "white.mp4"); execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "color=white:s=1080x1920:r=30:d=9", "-pix_fmt", "yuv420p", white]); const smoke = await made({ kind: "real_video", format: "week", clipPath: white, events: nights, webAddress: false, maxBytes: 3_600_000 }), sides = [200, 900, 1700].map(y => pixel(smoke.path, 1040, y, 4)[0]);
  assert.ok(sides.every(value => value < 140) && sides[1] < 85, `white smoke stays dark enough for white letters: ${sides}`); assert.ok(readFileSync(smoke.path).length <= 3_600_000); assert.equal(smoke.audio, "none", "a clip without sound goes as before"); assert.equal(probe(smoke.path).streams.length, 1);
  // Real grain and flashes do not fit at full size: smaller in pixels, with its sound, and under the limit. Shorter than nine seconds: it starts again without a jump in the sound.
  const noisy = join(dir, "noisy.mp4"); execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "color=gray:s=1080x1920:r=30:d=7,noise=alls=60:allf=t", "-f", "lavfi", "-i", "sine=f=300:r=48000:d=7", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", noisy]); const light = await made({ kind: "real_video", format: "week", look: "strip", clipPath: noisy, events: nights, webAddress: false, maxBytes: 3_600_000, songPath: sampleSong(join(dir, "other.mp3")) }), is = probe(light.path);
  assert.deepEqual([light.width, light.height, light.seconds, light.audio], [720, 1280, 9, "clip"], "never another song over it"); assert.ok(light.bytes <= 3_600_000 && is.streams.length === 2); const raw = execFileSync("ffmpeg", ["-v", "error", "-i", light.path, "-map", "0:a", "-ac", "1", "-ar", "8000", "-f", "s16le", "-"], { maxBuffer: 1e8 }), loud = (from: number, to: number) => { let most = 0; for (let i = Math.floor(from * 8000); i < to * 8000; i++) most = Math.max(most, Math.abs(raw.readInt16LE(i * 2))); return most; };
  assert.ok(loud(3, 4) > 2000); assert.ok(loud(6.98, 7.02) < loud(3, 4) * 0.35, "down where it starts again"); assert.ok(loud(7.6, 8) > loud(3, 4) * 0.7, "and up again");
  for (const [input, why] of [[{ events: nights.slice(0, 2) }, /de 3 a 5 noches/], [{ events: nights, clipPath: sampleClip(join(dir, "general-wide.mp4"), { size: "1920x1080", seconds: 7 }) }, /vertical/], [{ events: nights, kind: "flyer_video" }, /va sobre un video real/], [{ events: nights, clipPath: undefined }, /Falta el video real/]] as const) assert.match(await reason({ kind: "real_video", format: "week", clipPath: clip, ...input } as Partial<KongPieceInput>), why);
});
test("song: only the supplied file is heard, at normal loudness", { skip }, async () => {
  const clip = sampleClip(join(dir, "clip2.mp4"), { seconds: 7 }), song = sampleSong(join(dir, "song.wav")), one = await made({ kind: "real_video", clipPath: clip, songPath: song }, { previewSeconds: 6 }), audio = probe(one.path).streams[1];
  assert.deepEqual([one.audio, audio.codec_name, audio.sample_rate, audio.channels], ["song", "aac", "48000", 2]);
  const level = (filter: string) => Number(/mean_volume: (-?[\d.]+)/.exec(spawnSync("ffmpeg", ["-hide_banner", "-i", one.path, "-map", "0:a", "-af", `${filter}volumedetect`, "-f", "null", "-"], { encoding: "utf8" }).stderr)![1]);
  assert.ok(level("atrim=1:4,bandpass=f=440:w=20,") < level("atrim=1:4,bandpass=f=220:w=20,") - 20, "the clip's own tone is gone");
  assert.ok(level("atrim=0:0.08,") < level("atrim=1:4,") - 8, "fades in"); assert.ok(level("atrim=5.9:6,") < level("atrim=1:4,") - 8, "fades out");
  const loud = Number(/I:\s+(-?[\d.]+) LUFS\s+Threshold/.exec(spawnSync("ffmpeg", ["-hide_banner", "-i", one.path, "-map", "0:a", "-af", "ebur128", "-f", "null", "-"], { encoding: "utf8" }).stderr)![1]);
  assert.ok(Math.abs(loud + 14) < 1.5, `loudness ${loud}`);
  assert.match(await reason({ kind: "real_video", clipPath: clip, songPath: sampleSong(join(dir, "short.wav"), 3) }), /más corta/);
  // From the moment that the owner says: this one is silent until its eighth second.
  const late = join(dir, "late.wav"); execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "sine=220:d=8", "-af", "adelay=8000:all=1", late]);
  assert.match(await reason({ kind: "real_video", clipPath: clip, songPath: late }, { previewSeconds: 6 }), /no se oye/); assert.equal((await made({ kind: "real_video", clipPath: clip, songPath: late, songStartSeconds: 8 }, { previewSeconds: 6 })).audio, "song");
  assert.match(await reason({ kind: "real_video", clipPath: clip, songPath: late, songStartSeconds: 13 }, { previewSeconds: 6 }), /no le queda tiempo/);
  assert.match(await reason({ kind: "flyer_video", songPath: join(dir, "none.mp3") }), /No se encuentra el archivo de la canción/);
});
test("iPhone HDR (HLG) comes out in BT.709 with its brightness: white is white, mid tones are not washed out", { skip }, async () => {
  const seen: number[] = [];
  for (const signal of [0, 0.38, 0.75, 1]) {
    const one = await made({ kind: "real_video", clipPath: sampleHlg(join(dir, `hlg${signal}.mov`), signal) }, { previewSeconds: 1 }), video = probe(one.path).streams[0];
    assert.deepEqual([video.pix_fmt, video.color_transfer, video.color_space, video.color_primaries], ["yuv420p", "bt709", "bt709", "bt709"]);
    const [r, g, b] = pixel(one.path, 540, 900); assert.ok(Math.max(r, g, b) - Math.min(r, g, b) < 6, `grey stays grey ${[r, g, b]}`); seen.push(g);
  }
  console.log("HLG", seen);
  assert.ok(seen[0] <= 4, `black ${seen}`); assert.ok(seen[1] > 70 && seen[1] < 130, `mid grey ${seen}`); assert.ok(seen[2] > 195 && seen[2] < 245, `reference white ${seen}`); assert.ok(seen[3] > seen[2] && seen[3] >= 235, `highlights ${seen}`);
});
test("4K master only from a 4K clip", { skip }, async () => {
  const clip = sampleClip(join(dir, "four.mp4"), { size: "2160x3840", seconds: 6 }), one = await made({ kind: "real_video", clipPath: clip, resolution: "2160p" }, { previewSeconds: 1 }), info = probe(one.path).streams[0];
  assert.deepEqual([info.width, info.height, one.width, one.height], [2160, 3840, 2160, 3840]);
  assert.equal((await made({ kind: "real_video", clipPath: clip }, { previewSeconds: 1 })).width, 1080);
});
