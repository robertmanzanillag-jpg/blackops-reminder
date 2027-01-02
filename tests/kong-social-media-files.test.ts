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

const piece = (flyer: keyof typeof flyers, change: Partial<PieceEvent> = {}): PieceEvent => ({ title: "NOVA RÍOS", venue: "SAMPLE ROOM", day: "THU · JAN 7", artists: null, guestlist: "LADIES GUESTLIST", flyer: flyers[flyer], ...change });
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
