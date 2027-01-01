// Invented flyers, clip and song for the tests and the samples. All of them say SAMPLE: no real event, artist or place.
import { execFileSync } from "node:child_process";
import sharp from "sharp";
import { drawLine, fitText } from "../server/kong-social-media/text";

export async function sampleFlyer(name: string, width: number, height: number, hue: number): Promise<{ image: Buffer; width: number; height: number }> {
  const small = Math.min(width, height), fit = fitText(name.toUpperCase(), { width: width * 0.8, lines: 4, max: Math.round(small * 0.13), min: 12, weight: "Medium", tracking: 0.02 }), tag = Math.round(small * 0.045);
  const rings = Array.from({ length: 7 }, (_, i) => `<circle cx="${width * 0.68}" cy="${height * 0.34}" r="${small * (0.07 + i * 0.075)}" fill="none" stroke="hsl(${hue + i * 9},85%,${70 - i * 6}%)" stroke-width="${small * 0.018}"/>`).join("");
  const text = fit.lines.map((line, i) => drawLine(line, width * 0.08, height * 0.9 - fit.height + i * fit.size * fit.leading, fit.size, "Medium", 0.02, "#FFFFFF")).join("");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><defs><linearGradient id="a" x2="1" y2="1"><stop offset="0" stop-color="hsl(${hue},70%,38%)"/><stop offset="1" stop-color="hsl(${hue + 60},75%,14%)"/></linearGradient></defs><rect width="${width}" height="${height}" fill="url(#a)"/>${rings}<rect x="4" y="4" width="${width - 8}" height="${height - 8}" fill="none" stroke="#FFE14D" stroke-width="8"/>${drawLine("SAMPLE", width * 0.08, height * 0.07, tag, "Medium", 0.3, "#FFE14D")}${text}</svg>`;
  return { image: await sharp(Buffer.from(svg)).png().toBuffer(), width, height };
}
/** Moving lights with a tone as "venue audio" and a place written in the file, as a phone does. */
export function sampleClip(path: string, options: { size?: string; seconds?: number; fps?: number; source?: string } = {}): string {
  const { size = "1080x1920", seconds = 14, fps = 30 } = options;
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", options.source ?? `gradients=s=${size}:r=${fps}:d=${seconds}:c0=0x120022:c1=0xC040FF:c2=0x0060FF:c3=0xFF9050:nb_colors=4:speed=0.03:seed=4`, "-f", "lavfi", "-i", `sine=440:d=${seconds}`,
    "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", "-metadata", "location=+25.79-080.19/", "-metadata", "title=SAMPLE", path]);
  return path;
}
/** Flat 10-bit HLG, as an iPhone writes it: one brightness (0 to 1 of the signal) on the whole picture. */
export function sampleHlg(path: string, signal: number, seconds = 7): string {
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", `color=black:s=1080x1920:r=30:d=${seconds},format=yuv420p10le,geq=lum=${Math.round(64 + signal * 876)}:cb=512:cr=512`, "-c:v", "libx265", "-preset", "ultrafast", "-x265-params", "log-level=error:colorprim=bt2020:transfer=arib-std-b67:colormatrix=bt2020nc", "-tag:v", "hvc1", "-color_primaries", "bt2020", "-color_trc", "arib-std-b67", "-colorspace", "bt2020nc", path]);
  return path;
}
export function sampleSong(path: string, seconds = 30): string { execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", `sine=220:d=${seconds}`, path]); return path; }
