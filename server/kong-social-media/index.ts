// KONG's pictures and videos for the social pages: flyer photo, flyer video, and real video with text on top.
// Only ffmpeg and local code: no paid service, no generated images, nothing published from here.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import sharp from "sharp";
import { fetchFlyer, type FlyerResult } from "./flyer";
import { designFlyer, designFormat, designReal, designWeek, FULL, isBanner, MANY_LAYOUTS, ONE_LAYOUTS, PHOTO, REAL_LAYOUTS, VERTICAL, WEEK_MAX, WEEK_MIN, type WeekLook, type Box, type Canvas, type Format, type Layer, type PieceEvent } from "./layouts";
import { cleanText } from "./text";

export type KongPieceEvent = {
  title: string; venue: string; startsAt: string | null; flyerUrl: string | null; artists: string[]; guestlistFor: "ladies" | "everyone" | "men" | null;
  /** The hour is written only with true: KONG also keeps dates whose hour is not known. */
  timeConfirmed?: boolean;
  /** Minimum age, only when KONG's event says it. Written next to the guestlist. Absent = nothing is written. */
  minimumAge?: number | null;
};
export type KongPieceInput = {
  kind: "flyer_photo" | "flyer_video" | "real_video"; events: KongPieceEvent[];
  /** A number (the place in the week: 0, 1, 2…) goes through the layouts in order, so neighbours never match. Also the name of a layout, or any text. */
  variant: number | string;
  /** Another kind of flyer_video: a still photo, a short one that loops, one that opens with a big line, or several nights one after the other. Absent = the animated flyer. */
  format?: Format | "week"; /** For the list and for the agenda of a week: every night is of this weekend. */ weekend?: boolean; /** Only for the agenda of a week: which of its looks. That one keeps the sound of its own video. */ look?: WeekLook; /** Only for the list: it is of open guestlists, and not of nights. */ open?: boolean;
  /** Song file handed over by the owner. Without it the video has no sound at all. */
  songPath?: string; clipPath?: string;
  /** Where the song starts, in seconds. Absent = from the beginning. */
  songStartSeconds?: number;
  /** Part of the clip to use, in seconds. Together they set the length of the video (6 to 30 s). */
  clipStart?: number; clipEnd?: number;
  /** false = without "kongnightlife.com" on the picture (TikTok). */
  webAddress?: boolean;
  /** The video may not weigh more than this: it is made again from its own master, in two passes. */
  maxBytes?: number;
  /** "2160p" = 2160x3840 for YouTube and Facebook, only when the clip really is that large; otherwise the piece comes in 1080x1920. */
  resolution?: "1080p" | "2160p";
};
export type KongPiece = { path: string; sha256: string; width: number; height: number; seconds?: number; layout: string; /** clip: the sound of the video itself. */ audio: "song" | "clip" | "none"; bytes: number };
/** Held pieces are not errors: the reason is plain Spanish, for the owner. */
export type KongPieceResult = KongPiece | { heldReason: string };
/** `previewSeconds` makes a shorter video, for tests. */
export type KongPieceOptions = { outDir?: string; previewSeconds?: number; loadFlyer?: (url: string | null) => Promise<FlyerResult> };

export const KONG_PIECE_MAX_EVENTS = 6, KONG_CLIP_MIN_SECONDS = 6;
const RATES = ["24000/1001", "24", "25", "30000/1001", "30", "50", "60000/1001", "60"] as const;
const rate = (text: string) => { const [a, b = "1"] = String(text || "0").split("/"); return Number(b) ? Number(a) / Number(b) : 0; };
/** The frame rate of the clip. Phones vary a little around it; slow motion recorded at 120 or 240 goes out at 60. */
export function frameRate(nominal: string, average: string): string {
  const named = rate(nominal), real = rate(average) || named, target = Math.abs(named - real) / (real || 1) < 0.01 ? named : real;
  return RATES.reduce<string>((best, one) => Math.abs(rate(one) - target) < Math.abs(rate(best) - target) ? one : best, "30");
}
class Held extends Error {}
const hold = (why: string): never => { throw new Held(why.charAt(0).toUpperCase() + why.slice(1) + "."); };

// ---- Words ----
const GUESTLIST = { ladies: "LADIES GUESTLIST", men: "MEN'S GUESTLIST", everyone: "GUESTLIST FOR EVERYONE" } as const;
function words(raw: string, what: string): string {
  const { text, missing } = cleanText(raw || "");
  if (missing.length) hold(`${what} tiene letras que la tipografía no puede escribir (${missing.slice(0, 5).join(" ")})`);
  if (/\b(?:FREE|GRATIS)\b.{0,24}\b(?:ENTRY|ENTRANCE|ADMISSION|GUEST ?LIST|BEFORE|ENTRADA)\b|\b(?:ENTRY|ENTRANCE|ADMISSION|GUEST ?LIST|ENTRADA)\b.{0,12}\b(?:FREE|GRATIS)\b/.test(text)) hold(`${what} promete entrada gratis`);
  if (/MIAMI NIGHTLIFE APP/.test(text)) hold(`${what} llama a KONG de una forma que no se usa`);
  return text;
}
/** When it goes among the others. A day without an hour is that day at noon in Miami, never midnight in London, which is still the evening before. */
export const pieceMoment = (startsAt: string | null): number => { const text = (startsAt || "").trim(); return Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(text) ? `${text}T17:00:00Z` : text); };
/** "FRI · JAN 2", in Miami's day. The hour only when it is confirmed. */
export function pieceDay(startsAt: string | null, timeConfirmed = false): string | null {
  const text = (startsAt || "").trim(), wall = /^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?)?$/.exec(text);
  const date = new Date(wall ? `${wall[1]}T${wall[2] ?? "12"}:${wall[3] ?? "00"}:00Z` : text);
  // new Date("2027-02-31…Z") rolls over to March: a day that does not exist is left out.
  if (!/^\d{4}-\d{2}-\d{2}/.test(text) || Number.isNaN(date.getTime()) || (wall && date.toISOString().slice(0, 10) !== wall[1])) return null;
  const part = (options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-US", { timeZone: wall ? "UTC" : "America/New_York", ...options }).format(date).toUpperCase();
  const hour = timeConfirmed && (!wall || wall[2]) ? part({ hour: "numeric", minute: "2-digit" }).replace(":00", "").replace(/\s+/g, " ") : "";
  return [part({ weekday: "short" }), part({ month: "short", day: "numeric" }), hour].filter(Boolean).join(" · ");
}
function readEvent(event: KongPieceEvent): PieceEvent {
  const artists = (event.artists || []).map(name => words(name, "un artista")).filter(Boolean), named = words(event.title, "el título"), title = named || artists.join(" + ");
  if (!title) hold("falta el nombre del evento");
  const venue = words(event.venue, "el lugar");
  if (!venue) hold(`falta el lugar de ${title}`);
  const inside = (name: string) => ` ${title.replace(/[^\p{L}\p{N}]+/gu, " ")} `.includes(` ${name.replace(/[^\p{L}\p{N}]+/gu, " ").trim()} `);
  const extra = artists.every(inside) ? [] : artists;
  return { title, venue, artists: extra.join(", ") || null, day: pieceDay(event.startsAt, event.timeConfirmed), guestlist: event.guestlistFor ? GUESTLIST[event.guestlistFor] + (Number.isInteger(event.minimumAge) && event.minimumAge! >= 16 && event.minimumAge! <= 25 ? ` · ${event.minimumAge}+` : "") : null };
}

// ---- Layout of the week ----
/** With five or six nights, the one that would leave the flyers too small is skipped. */
const CROWDED = { flyer_photo: ["mosaico", "agenda"], flyer_video: ["focos", "agenda"] };
export function pickLayout(kind: KongPieceInput["kind"], events: number, variant: number | string): { layout: string; seed: number } {
  const all: readonly string[] = kind === "real_video" ? REAL_LAYOUTS : events > 4 ? CROWDED[kind] : events > 1 ? MANY_LAYOUTS : ONE_LAYOUTS, text = String(variant).trim(), named = all.indexOf(text);
  const seed = named >= 0 ? named : /^\d{1,9}$/.test(text) ? Number(text) : createHash("sha256").update(text).digest().readUInt32BE(0);
  return { layout: all[seed % all.length], seed };
}

// ---- ffmpeg ----
const tool = (name: "ffmpeg" | "ffprobe") => process.env[`KONG_SOCIAL_${name.toUpperCase()}_PATH`]?.trim() || name;
function run(name: "ffmpeg" | "ffprobe", args: string[], timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(tool(name), args, { stdio: ["ignore", "pipe", "pipe"] }); let out = "", error = "";
    const timer = setTimeout(() => { error += " tiempo agotado"; child.kill("SIGKILL"); }, timeoutMs);
    child.stdout.on("data", part => { if (out.length < 1_000_000) out += part; });
    child.stderr.on("data", part => { error = (error + part).slice(-2000); });
    child.on("error", problem => { clearTimeout(timer); reject(new Error(`No se pudo usar ${name}: ${problem.message}`)); });
    child.on("close", code => { clearTimeout(timer); code === 0 ? resolve(out || error) : reject(new Error(`${name} falló: ${error.trim()}`)); });
  });
}
/** What this machine lacks to make the videos. Empty = ready. */
export async function kongMediaMissing(): Promise<string[]> {
  const missing: string[] = [];
  try { await run("ffprobe", ["-version"], 10_000); } catch { missing.push("ffprobe"); }
  try {
    const have = (text: string, name: string) => new RegExp(`\\s${name}\\s`).test(text), filters = await run("ffmpeg", ["-hide_banner", "-filters"], 10_000), encoders = await run("ffmpeg", ["-hide_banner", "-encoders"], 10_000);
    for (const name of ["overlay", "perspective", "rotate", "loop", "fade", "lutyuv", "zscale", "tonemap"]) if (!have(filters, name)) missing.push(`filtro ${name} de ffmpeg`);
    for (const name of ["libx264", "aac"]) if (!have(encoders, name)) missing.push(`códec ${name} de ffmpeg`);
  } catch { missing.push("ffmpeg"); }
  return missing;
}

type Probe = { seconds: number; width: number; height: number; hdr: "hlg" | "pq" | null; fps: string; audio: boolean };
/** Files on this machine only. A playlist or a text file that points somewhere else is refused. */
async function probe(path: string, of: "del video" | "de la canción"): Promise<Probe> {
  const info = isAbsolute(path) ? await stat(path).catch(() => null) : null;
  if (!info?.isFile() || !info.size) hold(`no se encuentra el archivo ${of}`);
  let data: any;
  try { data = JSON.parse(await run("ffprobe", ["-v", "error", "-protocol_whitelist", "file", "-show_entries", "format=format_name,duration:stream=codec_type,width,height,duration,color_transfer,r_frame_rate,avg_frame_rate:stream_disposition=attached_pic:stream_side_data=rotation", "-of", "json", `file:${path}`], 30_000)); } catch { hold(`el archivo ${of} está dañado o no se puede leer`); }
  const names = String(data.format?.format_name || "").split(",");
  if (!names.some(name => ["mov", "mp4", "matroska", "webm", "mp3", "wav", "aiff", "flac", "ogg", "aac"].includes(name))) hold(`el archivo ${of} no es de un tipo conocido`);
  const streams: any[] = data.streams || [], video = streams.find(row => row.codec_type === "video" && !row.disposition?.attached_pic), turned = Math.abs(Number(video?.side_data_list?.find((row: any) => row.rotation !== undefined)?.rotation || 0)) % 180 === 90;
  const seconds = Number(video?.duration || data.format?.duration || 0);
  return { seconds, width: Number(video?.[turned ? "height" : "width"] || 0), height: Number(video?.[turned ? "width" : "height"] || 0), hdr: video?.color_transfer === "arib-std-b67" ? "hlg" : video?.color_transfer === "smpte2084" ? "pq" : null, fps: frameRate(video?.r_frame_rate, video?.avg_frame_rate), audio: streams.some(row => row.codec_type === "audio") };
}

const LOUD = "loudnorm=I=-14:TP=-1.5:LRA=11";
/** Measures the part of the song that will be heard, so it ends at the usual loudness of the networks without pumping. */
async function loudness(path: string, from: number, seconds: number, quiet?: true): Promise<string> {
  const said = await run("ffmpeg", ["-hide_banner", "-nostdin", "-nostats", "-protocol_whitelist", "file", "-ss", String(from), "-t", String(seconds), "-i", `file:${path}`, "-map", "0:a:0", "-af", `${LOUD}:print_format=json`, "-f", "null", "-"], 60_000), row = JSON.parse(/\{[^{}]*"input_i"[^{}]*\}/.exec(said)?.[0] ?? "{}");
  if (!Number.isFinite(Number(row.input_i ?? NaN)) || Number(row.input_i) < -60) { if (quiet) return ""; hold("la canción no se oye en la parte que se usa"); }
  return `${LOUD}:linear=true:measured_I=${Number(row.input_i)}:measured_TP=${Number(row.input_tp)}:measured_LRA=${Number(row.input_lra)}:measured_thresh=${Number(row.input_thresh)}:offset=${Number(row.target_offset)}`;
}

/** Where the music hits hardest near a moment, so that a change of picture falls on the beat. Without sound, or if it cannot be read, the moment itself. */
async function beats(folder: string, path: string, start: number, seconds: number): Promise<(at: number) => number> {
  try { const file = join(folder, "beat.raw"); await run("ffmpeg", ["-hide_banner", "-nostdin", "-v", "error", "-y", "-protocol_whitelist", "file", "-ss", String(start), "-t", String(seconds), "-i", `file:${path}`, "-map", "0:a:0", "-af", "lowpass=f=160", "-ac", "1", "-ar", "4000", "-f", "s16le", file], 60_000);
    const raw = await readFile(file), HOP = 80, power = Array.from({ length: Math.floor(raw.length / 2 / HOP) }, (_, i) => { let sum = 0; for (let k = 0; k < HOP; k++) sum += raw.readInt16LE((i * HOP + k) * 2) ** 2; return Math.sqrt(sum / HOP); });
    return at => { let best = at, most = 0; for (let i = Math.max(1, Math.ceil((at - 0.3) * 50)); i <= Math.min(power.length - 1, Math.floor((at + 0.3) * 50)); i++) { const rise = power[i] - power[i - 1]; if (rise > most) { most = rise; best = i / 50; } } return most > 200 ? best : at; };
  } catch { return at => at; }
}
/** In a clip that is longer than the piece: where to begin so that the largest rise of its music comes inside, a third of the way in. */
async function liveliest(folder: string, path: string, total: number, seconds: number): Promise<number> {
  if (total - seconds < 0.5) return 0;
  try { const file = join(folder, "rise.raw"); await run("ffmpeg", ["-hide_banner", "-nostdin", "-v", "error", "-y", "-protocol_whitelist", "file", "-i", `file:${path}`, "-map", "0:a:0", "-ac", "1", "-ar", "4000", "-f", "s16le", file], 60_000);
    const raw = await readFile(file), HOP = 400, power = Array.from({ length: Math.floor(raw.length / 2 / HOP) }, (_, i) => { let sum = 0; for (let k = 0; k < HOP; k++) sum += raw.readInt16LE((i * HOP + k) * 2) ** 2; return Math.sqrt(sum / HOP); }), mean = (from: number, to: number) => power.slice(from, to).reduce((sum, value) => sum + value, 0) / (to - from);
    let at = 0, most = 0; for (let i = 15; i + 15 <= power.length; i++) { const rise = mean(i, i + 15) / (mean(i - 15, i) + 50); if (rise > most) { most = rise; at = i / 10; } } return most < 1.15 ? 0 : Math.round(Math.min(total - seconds, Math.max(0, at - seconds / 3)) * 10) / 10;
  } catch { return 0; }
}
const ease = (from: number, start: number, length: number) => from ? `+(${from})*pow(1-clip((t-${start})/${length}\\,0\\,1)\\,3)` : "";
type Clip = { path: string; probe: Probe; box: Box; start: number; /** White lights and smoke come down, so that the words over them are read at every moment. */ calm?: boolean; /** What was heard when it was filmed goes out with it. */ sound?: string };
async function encode(folder: string, canvas: Canvas, layers: Layer[], seconds: number, out: string, clip: Clip | null, song: { path: string; from: number } | null): Promise<void> {
  const S = canvas.scale, W = canvas.W * S, H = canvas.H * S, FPS = clip?.probe.fps ?? "30", args = ["-hide_banner", "-nostdin", "-loglevel", "error", "-y", "-filter_complex_threads", "2", "-filter_threads", "2"], steps: string[] = [], frames = Math.round(seconds * rate(FPS)), SETTLE = `setpts=N/(${FPS})/TB`;
  let base: string, next = 0;
  if (clip) {
    args.push("-protocol_whitelist", "file", ...(clip.probe.seconds - clip.start < seconds ? ["-stream_loop", "-1"] : ["-ss", String(clip.start)]), "-t", String(seconds + 1), "-i", `file:${clip.path}`); next++;
    const [x, y, w, h] = [clip.box.x * S, clip.box.y * S, clip.box.w * S, clip.box.h * S], size = `scale=${w}:${h}:force_original_aspect_ratio=increase:flags=lanczos+accurate_rnd`;
    // HDR phones: light is undone, brought to the normal range (the brightest lights are compressed, the rest keeps its contrast) and written as BT.709.
    const color = clip.probe.hdr
      ? `${size},crop=${w}:${h},format=yuv420p10le,zscale=tin=${clip.probe.hdr === "hlg" ? "arib-std-b67" : "smpte2084"}:min=2020_ncl:pin=2020:rin=tv:t=linear:npl=250,format=gbrpf32le,zscale=p=709,tonemap=mobius:param=0.3:desat=0:peak=4,zscale=t=709:m=709:p=709:r=tv:d=error_diffusion`
      : `${size}:out_color_matrix=bt709:out_range=tv,crop=${w}:${h}`;
    steps.push(`[0:v:0]fps=${FPS},${color},setsar=1,format=yuv420p${clip.calm ? ",lutyuv=y='16+(val-16)*(1-0.5*(val-16)/219)':u='128+(val-128)*0.88':v='128+(val-128)*0.88'" : ""}${w === W && h === H ? "" : `,pad=${W}:${H}:${x}:${y}:black`},trim=end_frame=${frames},${SETTLE}[b0]`);
    base = "b0";
  } else { steps.push(`color=black:s=${W}x${H}:r=${FPS}:d=${seconds},format=yuv420p[b0]`); base = "b0"; }
  for (const [i, layer] of layers.entries()) {
    const file = join(folder, `${i}.png`); await writeFile(file, layer.png); args.push("-i", file);
    const w = layer.w * S, h = layer.h * S, start = Number(layer.start.toFixed(2)), end = layer.end === undefined ? null : Number(layer.end.toFixed(2)), chain = [`[${next++}:v]scale=out_color_matrix=bt709:out_range=tv,format=yuva420p`, `loop=loop=${frames - 1}:size=1:start=0`, SETTLE];
    // The flyer comes closer very slowly and ends at its exact size, so it never leaves its place.
    if (layer.push) { const k = `0.02*(1-min(on/${frames}\\,1))`; chain.push(`perspective=x0=-W*${k}:y0=-H*${k}:x1=W+W*${k}:y1=-H*${k}:x2=-W*${k}:y2=H+H*${k}:x3=W+W*${k}:y3=H+H*${k}:interpolation=cubic:sense=source:eval=frame`); }
    // There and back in the length of the video: the last frame meets the first one.
    if (layer.breathe) { const k = `0.014*(1-cos(2*PI*on/${frames}))/2`; chain.push(`perspective=x0=-W*${k}:y0=-H*${k}:x1=W+W*${k}:y1=-H*${k}:x2=-W*${k}:y2=H+H*${k}:x3=W+W*${k}:y3=H+H*${k}:interpolation=cubic:sense=destination:eval=frame`); }
    if (layer.pulse) chain.push(`fade=t=in:st=0:d=${seconds / 2}:alpha=1`, `fade=t=out:st=${seconds / 2}:d=${seconds / 2}:alpha=1`);
    if (layer.spin) chain.push(`rotate=a=t*0.22:c=none:ow=${w}:oh=${h}`);
    const moves = !layer.still && (layer.dx !== undefined || layer.dy !== undefined || layer.start > 0);
    if (moves) chain.push(`fade=t=in:st=${start}:d=${layer.quick ? 0.2 : 0.5}:alpha=1`);
    if (end !== null) chain.push(`fade=t=out:st=${Number((end - 0.3).toFixed(2))}:d=0.3:alpha=1`);
    steps.push(`${chain.join(",")}[l${i}]`);
    const x = `${layer.x * S}${ease((layer.dx ?? 0) * S, start, 0.9)}${layer.drift ? `+${layer.drift}*sin(t*0.35)` : ""}${layer.sway ? `+${layer.sway}*sin(2*PI*t/${seconds})` : ""}`, y = `${layer.y * S}${ease((layer.dy ?? 0) * S, start, 0.9)}${layer.drift ? `+${layer.drift}*sin(t*0.22)` : ""}`;
    const time = start > 0 || end !== null ? `:enable='between(t\\,${start}\\,${end ?? seconds})'` : "";
    steps.push(`[${base}][l${i}]overlay=x='${x}':y='${y}'${time}:format=yuv420:shortest=0[b${i + 1}]`); base = `b${i + 1}`;
  }
  const maps = ["-map", `[${base}]`];
  if (song) { args.push("-protocol_whitelist", "file", "-ss", String(song.from), "-i", `file:${song.path}`); steps.push(`[${next}:a:0]atrim=0:${seconds},${await loudness(song.path, song.from, seconds)},aresample=48000,aformat=channel_layouts=stereo,afade=t=in:d=0.4,afade=t=out:st=${seconds - 1}:d=1[a]`); maps.push("-map", "[a]", "-c:a", "aac", "-b:a", "320k"); } else if (clip?.sound) { const D = clip.probe.seconds, loops = D - clip.start < seconds; // Where it starts again the sound goes down and up: no click and no cut note.
    steps.push(`[0:a:0]aresample=48000:async=1:first_pts=0,atrim=0:${seconds},asetpts=N/SR/TB,${loops ? `volume='clip(min(if(lt(t\\,${D / 2})\\,1\\,mod(t\\,${D})/0.3)\\,if(gt(t\\,${seconds - 0.3})\\,1\\,(${D}-mod(t\\,${D}))/0.3))\\,0\\,1)':eval=frame,` : ""}${clip.sound},aresample=48000,aformat=channel_layouts=stereo,apad=whole_dur=${seconds},atrim=0:${seconds},afade=t=in:d=0.3,afade=t=out:st=${seconds - 0.8}:d=0.8[a]`); maps.push("-map", "[a]", "-c:a", "aac", "-b:a", "160k"); } else maps.push("-an");
  args.push("-filter_complex", steps.join(";"), ...maps, "-frames:v", String(frames), "-r", FPS, "-c:v", "libx264", "-preset", "medium", "-crf", "16", "-maxrate", S === 2 ? "60M" : "24M", "-bufsize", S === 2 ? "60M" : "24M", ...(S === 2 ? ["-rc-lookahead", "20"] : []), "-threads", "2", "-profile:v", "high", "-pix_fmt", "yuv420p", "-g", String(Math.round(rate(FPS) * 2)),
    "-color_primaries", "bt709", "-color_trc", "bt709", "-colorspace", "bt709", "-color_range", "tv",
    // Phone clips carry the place where they were filmed: nothing of that goes out.
    "-map_metadata", "-1", "-map_chapters", "-1", "-fflags", "+bitexact", "-flags:v", "+bitexact", "-movflags", "+faststart", "-f", "mp4", out);
  await run("ffmpeg", args, 20 * 60_000);
}

/** The same video in a smaller file: same size in pixels (a real video goes in 720p with less grain, because lights and smoke would break into squares), and every bit where it is seen most. Over 30 frames it keeps one of every two. */
async function lighten(master: string, folder: string, out: string, seconds: number, max: number, filmed = false): Promise<void> {
  const info = await probe(master, "del video"), fps = rate(info.fps) > 31 ? rate(info.fps) / 2 : 0, sound = info.audio ? 128_000 : 0, log = join(folder, "pass");
  for (const part of [0.96, 0.88, 0.78]) {
    const bits = Math.floor(max * 8 * part / seconds - sound); if (bits < 300_000) break;
    const pass = (n: 1 | 2) => run("ffmpeg", ["-hide_banner", "-nostdin", "-loglevel", "error", "-y", "-filter_threads", "2", "-i", `file:${master}`, "-map", "0:v:0", ...(n === 2 && sound ? ["-map", "0:a:0", "-c:a", "aac", "-b:a", String(sound)] : ["-an"]), ...(fps ? ["-r", String(fps)] : []), ...(filmed ? ["-vf", "hqdn3d=1.5:1.5:4:4,scale=720:1280:flags=lanczos"] : []), "-c:v", "libx264", "-preset", "slow", "-rc-lookahead", "30", "-b:v", String(bits), "-maxrate", String(bits * 3), "-bufsize", String(bits * 4), "-pass", String(n), "-passlogfile", log, "-threads", "2", "-profile:v", "high", "-pix_fmt", "yuv420p", "-g", "120", "-color_primaries", "bt709", "-color_trc", "bt709", "-colorspace", "bt709", "-color_range", "tv", "-map_metadata", "-1", "-map_chapters", "-1", "-fflags", "+bitexact", "-flags:v", "+bitexact", ...(n === 1 ? ["-f", "null", "-"] : ["-movflags", "+faststart", "-f", "mp4", out])], 10 * 60_000);
    await pass(1); await pass(2); if ((await stat(out)).size <= max) return;
  }
  hold(`el video no cabe en ${(max / 1e6).toFixed(1)} MB sin perder demasiada calidad`);
}

async function photo(canvas: Canvas, layers: Layer[], out: string): Promise<void> {
  const { W, H } = canvas, parts = await Promise.all(layers.map(async layer => {
    // sharp refuses a part outside the canvas: keep only what is inside.
    const left = Math.max(0, layer.x), top = Math.max(0, layer.y), width = Math.min(W, layer.x + layer.w) - left, height = Math.min(H, layer.y + layer.h) - top;
    return width > 0 && height > 0 ? { left, top, input: await sharp(layer.png).extract({ left: left - layer.x, top: top - layer.y, width, height }).png({ compressionLevel: 3 }).toBuffer() } : null;
  }));
  const flat = await sharp({ create: { width: W, height: H, channels: 3, background: "#000" } }).composite(parts.filter(part => part !== null)).png({ compressionLevel: 3 }).toBuffer();
  await sharp(flat).jpeg({ quality: 93, chromaSubsampling: "4:4:4" }).toFile(out);
}

// ---- The piece ----
async function make(input: KongPieceInput, options: KongPieceOptions): Promise<KongPiece> {
  if (!input.events?.length) hold("no hay eventos para esta pieza");
  if (input.events.length > KONG_PIECE_MAX_EVENTS) hold(`son ${input.events.length} eventos y en una pieza caben ${KONG_PIECE_MAX_EVENTS}`);
  const events = input.events.map(readEvent), real = input.kind === "real_video";
  const format = input.kind === "flyer_video" && input.format !== "week" ? input.format : undefined, week = real && input.format === "week"; if (week && (events.length < WEEK_MIN || events.length > WEEK_MAX)) hold(`la agenda de la semana lleva de ${WEEK_MIN} a ${WEEK_MAX} noches`); if (input.format === "week" && !real) hold("la agenda de la semana va sobre un video real");
  if (format === "list" ? events.length < 2 || events.length > 4 : format && events.length !== 1) hold(format === "list" ? "la lista lleva de 2 a 4 noches" : "ese formato lleva una sola noche");
  if (format !== "list" && !week && new Set(events.map(event => event.venue)).size > 1) hold("los eventos son de lugares distintos y la pieza es de un solo lugar");
  const order = input.events.map((event, i) => ({ i, at: pieceMoment(event.startsAt) })).sort((a, b) => (Number.isNaN(a.at) ? Infinity : a.at) - (Number.isNaN(b.at) ? Infinity : b.at) || a.i - b.i).map(row => row.i);
  const { layout, seed } = pickLayout(input.kind, events.length, input.variant), canvas: Canvas = { ...(input.kind === "flyer_photo" ? PHOTO : format || week ? FULL : VERTICAL), site: input.webAddress !== false };
  let clip: Clip | null = null;
  if (!real) {
    for (const i of order) if (!(input.events[i].artists || []).some(name => cleanText(name).text)) hold(`falta el artista de ${events[i].title}`);
    for (const i of order) { const flyer = await (options.loadFlyer ?? fetchFlyer)(input.events[i].flyerUrl); if ("heldReason" in flyer) hold(`${events[i].title}: ${flyer.heldReason}`); else events[i].flyer = flyer; }
  }
  const ready = order.map(i => events[i]);
  let design: Awaited<ReturnType<typeof designFlyer>>, used = layout;
  if (real) {
    if (!input.clipPath) hold("falta el video real");
    const info = await probe(input.clipPath!, "del video");
    if (!info.width || !info.height) hold("el archivo del video no trae imagen");
    if (info.seconds < KONG_CLIP_MIN_SECONDS) hold(`el video dura menos de ${KONG_CLIP_MIN_SECONDS} segundos`);
    const start = input.clipStart ?? 0, length = (input.clipEnd ?? info.seconds) - start, chosen = input.clipStart !== undefined || input.clipEnd !== undefined;
    if (chosen && !(start >= 0 && length >= KONG_CLIP_MIN_SECONDS && length <= 30 && start + length <= info.seconds + 0.05)) hold(`la parte elegida del video no sirve: debe durar entre ${KONG_CLIP_MIN_SECONDS} y 30 segundos y estar dentro del video`);
    const ratio = info.width / info.height, covers = (w: number, h: number) => info.width >= w && info.height >= h;
    if (week) { if (ratio > 0.8 || !covers(canvas.W, canvas.H)) hold("el video general tiene que ser vertical, de 1080 por 1920 o más"); const most = input.maxBytes ? 12 : 15, look = input.look ?? "list", temp = await mkdtemp(join(tmpdir(), "kong-beat-")); let from = start, sound = "";
      try { if (info.audio && !chosen) from = await liveliest(temp, input.clipPath!, info.seconds, most); const heard = Math.min(most, info.seconds - from); sound = info.audio ? await loudness(input.clipPath!, from, heard, true) : ""; design = await designWeek(canvas, ready, info.seconds - from, most, look, input.weekend === true, sound ? await beats(temp, input.clipPath!, from, heard) : undefined); } finally { await rm(temp, { recursive: true, force: true }); }
      used = `semana-${look}`; clip = { path: input.clipPath!, probe: info, box: { x: 0, y: 0, w: canvas.W, h: canvas.H }, start: from, calm: look !== "strip", ...(sound ? { sound } : {}) }; } else {
    // Never enlarged: a clip that is not vertical, or that is smaller than the screen, goes in the window.
    if (ratio > 0.8 || !covers(canvas.W, canvas.H)) used = "ventana";
    if (input.resolution === "2160p" && covers(canvas.W * 2, canvas.H * 2) && used !== "ventana") canvas.scale = 2;
    const made = await designReal(canvas, ready, used, ratio, info.seconds), box = made.window ?? { x: 0, y: 0, w: canvas.W, h: canvas.H };
    if (box.w % 2) box.w++; if (box.h % 2) box.h++;
    if (!covers(box.w, box.h)) hold(`el video es demasiado pequeño (${info.width}x${info.height}) y se vería borroso: hace falta el original`);
    design = chosen ? { ...made, seconds: Math.round(length * 10) / 10 } : made; clip = { path: input.clipPath!, probe: info, box, start }; }
  } else if (format) { design = await designFormat(canvas, ready, format, seed, input.weekend === true, input.open === true); used = format; } else { design = await designFlyer(canvas, ready, layout, seed); if (ready.length === 1 && isBanner(ready[0])) used = "cartelera"; }
  if (options.previewSeconds) design.seconds = options.previewSeconds;
  const from = input.songStartSeconds ?? 0;
  if (input.songPath && canvas.video && !week) {
    const song = await probe(input.songPath, "de la canción");
    if (!song.audio) hold("el archivo de la canción no tiene sonido");
    if (!(from >= 0) || song.seconds - from < design.seconds) hold(from > 0 ? "desde ese momento, a la canción no le queda tiempo para todo el video" : "la canción es más corta que el video");
  }

  const outDir = options.outDir ?? join(tmpdir(), "kong-social-media"); await mkdir(outDir, { recursive: true });
  const folder = await mkdtemp(join(outDir, ".parts-")), extension = canvas.video ? "mp4" : "jpg", draft = join(folder, `piece.${extension}`);
  try {
    if (canvas.video) await encode(folder, canvas, design.layers, design.seconds, draft, clip, input.songPath && !week ? { path: input.songPath, from } : null); else await photo(canvas, design.layers, draft);
    let done = draft, filmed = false; if (canvas.video && input.maxBytes && (await stat(draft)).size > input.maxBytes) { done = join(folder, "light.mp4"); filmed = week; await lighten(draft, folder, done, design.seconds, input.maxBytes, filmed); }
    const file = await readFile(done), sha256 = createHash("sha256").update(file).digest("hex"), path = join(outDir, `${sha256}.${extension}`);
    await rename(done, path);
    return { path, sha256, width: filmed ? 720 : canvas.W * canvas.scale, height: filmed ? 1280 : canvas.H * canvas.scale, ...(canvas.video ? { seconds: design.seconds } : {}), layout: used, audio: clip?.sound ? "clip" : canvas.video && input.songPath && !week ? "song" : "none", bytes: file.length };
  } finally { await rm(folder, { recursive: true, force: true }); }
}

let turn: Promise<unknown> = Promise.resolve();
/** One piece at a time, so a full week never runs the machine out of memory. */
export function renderKongPiece(input: KongPieceInput, options: KongPieceOptions = {}): Promise<KongPieceResult> {
  const mine = turn.then(() => make(input, options)).catch((error): KongPieceResult => { if (error instanceof Held) return { heldReason: error.message }; throw error; });
  turn = mine.catch(() => undefined);
  return mine;
}
