// Reads one event flyer from the internet. Only the hosts where KONG keeps its flyers, only real pictures, with a
// ceiling on size, and never an address inside a private network. Never throws for a bad flyer: it says why.
import { lookup as systemLookup } from "node:dns/promises";
import { request } from "node:https";
import { BlockList, isIP } from "node:net";
import sharp from "sharp";

export const KONG_ORIGIN = "https://kongnightlife.com";
/** Hosts seen in KONG's public events (January 2027). Exact names: a new one is added here on purpose. */
export const FLYER_HOSTS: ReadonlySet<string> = new Set(["kongnightlife.com", "www.kongnightlife.com", "dice-media.imgix.net", "cdn.prod.website-files.com", "assets.shotgun.live", "images.squarespace-cdn.com", "venueeventartist.com", "kong--app.replit.app", "joiabeachmiami.com", "images.posh.vip", "static.wixstatic.com", "www.faena.com", "rosaskyrooftop.com", "bagatelle.com", "fourvenues.com", "symphony.cdn.tambourine.com", "img.evbuc.com", "baolimiami.com", "yk4hgtnhme9mbw06.public.blob.vercel-storage.com"]);
export const FLYER_MAX_BYTES = 12 * 1024 * 1024, FLYER_MAX_PIXELS = 40_000_000, FLYER_MIN_SIDE = 240;
const TIMEOUT_MS = 20_000, MAX_REDIRECTS = 3;

export type Flyer = { image: Buffer; width: number; height: number };
export type FlyerResult = Flyer | { heldReason: string };
export type Address = { address: string; family: number };
export type FlyerNetwork = { lookup: (host: string) => Promise<Address[]>; get: (url: URL, address: Address, maxBytes: number, timeoutMs: number) => Promise<{ status: number; location?: string; type: string; body: Buffer }> };
const held = (why: string) => ({ heldReason: why });

const blocked = new BlockList();
for (const [net, bits] of [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 3]] as const) blocked.addSubnet(net, bits, "ipv4");
// Inside the public IPv6 block: tunnels that carry another address (Teredo, 6to4) and documentation.
for (const [net, bits] of [["2001::", 23], ["2001:db8::", 32], ["2002::", 16], ["3fff::", 20]] as const) blocked.addSubnet(net, bits, "ipv6");
const publicV6 = new BlockList(); publicV6.addSubnet("2000::", 3, "ipv6");
export function isPublicAddress(address: string): boolean {
  const kind = isIP(address);
  return kind === 4 ? !blocked.check(address, "ipv4") : kind === 6 ? publicV6.check(address, "ipv6") && !blocked.check(address, "ipv6") : false;
}

const network: FlyerNetwork = {
  lookup: host => systemLookup(host, { all: true }),
  // Connects to the address that was just checked; the name is not asked again.
  get: (url, address, maxBytes, timeoutMs) => new Promise((resolve, reject) => {
    const call = request(url, { method: "GET", headers: { accept: "image/jpeg,image/png,image/webp", "accept-encoding": "identity" }, servername: url.hostname, agent: false,
      lookup: ((_host: string, options: { all?: boolean }, done: (error: Error | null, address: unknown, family?: number) => void) => options?.all ? done(null, [address]) : done(null, address.address, address.family)) as never });
    const timer = setTimeout(() => call.destroy(new Error("tiempo")), timeoutMs);
    call.on("close", () => clearTimeout(timer));
    call.on("error", reject);
    call.on("response", response => {
      const status = response.statusCode || 0, head = { status, location: response.headers.location, type: String(response.headers["content-type"] || "") };
      if (status !== 200) { resolve({ ...head, body: Buffer.alloc(0) }); call.destroy(); return; }
      if (Number(response.headers["content-length"] || 0) > maxBytes) { call.destroy(new Error("grande")); return; }
      const parts: Buffer[] = []; let size = 0;
      response.on("data", (part: Buffer) => { size += part.length; if (size > maxBytes) call.destroy(new Error("grande")); else parts.push(part); });
      response.on("error", reject);
      response.on("aborted", () => reject(new Error("cortado")));
      response.on("end", () => resolve({ ...head, body: Buffer.concat(parts) }));
    });
    call.end();
  }),
};

/** KONG's own "no picture" images and photos of the club are not the flyer of a night. */
const notAFlyer = (path: string) => /empty-events|placeholder|\/uploads\/venues\//i.test(path);
export function flyerAddress(raw: string | null | undefined): URL | { heldReason: string } {
  const text = typeof raw === "string" ? raw.trim() : "";
  if (!text) return held("el evento no tiene flyer");
  let url: URL;
  try { url = new URL(text, KONG_ORIGIN); } catch { return held("la dirección del flyer está mal escrita"); }
  if (url.protocol !== "https:" || url.username || url.password || url.port) return held("la dirección del flyer no es segura");
  if (!FLYER_HOSTS.has(url.hostname)) return held(`el flyer está en un sitio que no está en la lista permitida (${url.hostname.slice(0, 80)})`);
  let path = url.href;
  try { path = decodeURIComponent(path); } catch { /* keep as is */ }
  return notAFlyer(path) ? held("el evento no tiene flyer propio, solo una foto genérica") : url;
}

/** The first bytes decide, not what the server says: an SVG or a web page never reaches the image reader. */
function pictureKind(body: Buffer): boolean {
  return body.length > 16 && (body.readUInt16BE(0) === 0xffd8 || body.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) || (body.toString("latin1", 0, 4) === "RIFF" && body.toString("latin1", 8, 12) === "WEBP"));
}
/** Checked and turned upright, without see-through parts and without the data hidden in the file. */
export async function readFlyer(body: Buffer): Promise<FlyerResult> {
  if (body.length > FLYER_MAX_BYTES) return held("el flyer pesa demasiado");
  if (!pictureKind(body)) return held("el flyer no es una foto JPG, PNG o WebP");
  try {
    const { data, info } = await sharp(body, { limitInputPixels: FLYER_MAX_PIXELS, failOn: "error" }).rotate().flatten({ background: "#000" }).resize(2160, 2160, { fit: "inside", withoutEnlargement: true }).png({ compressionLevel: 3 }).toBuffer({ resolveWithObject: true });
    if (Math.min(info.width, info.height) < FLYER_MIN_SIDE) return held("el flyer es demasiado pequeño para verse bien");
    return { image: data, width: info.width, height: info.height };
  } catch { return held("el flyer está dañado o es demasiado grande"); }
}

export async function fetchFlyer(raw: string | null | undefined, net: FlyerNetwork = network): Promise<FlyerResult> {
  let from = raw;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const url = flyerAddress(from);
    if (!(url instanceof URL)) return url;
    let addresses: Address[];
    try { addresses = await net.lookup(url.hostname); } catch { return held("no se encontró el sitio del flyer"); }
    if (!addresses.length || !addresses.every(row => isPublicAddress(row.address))) return held("el sitio del flyer apunta a una red privada");
    try {
      const answer = await net.get(url, addresses[0], FLYER_MAX_BYTES, TIMEOUT_MS);
      if (answer.status >= 300 && answer.status < 400 && answer.location) { from = new URL(answer.location, url).href; continue; }
      if (answer.status !== 200) return held(`el flyer no abre (respuesta ${answer.status})`);
      if (answer.type && !/^(?:image\/|application\/octet-stream|binary\/octet-stream)/i.test(answer.type)) return held("la dirección del flyer no lleva a una foto");
      return await readFlyer(answer.body);
    } catch (error) { return held((error as Error)?.message === "grande" ? "el flyer pesa demasiado" : "el flyer no se pudo descargar"); }
  }
  return held("la dirección del flyer da demasiadas vueltas");
}
