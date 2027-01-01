// The files of "Redes KONG" before they go in the queue: the master as it was made, and each network's own limits, as it
// documents them. Nothing is shrunk here: what does not fit waits, with the reason.
import { KONG_NETWORK_NAME, type KongMedia, type KongNetwork, type KongSocialKind } from "@shared/kong-social";
import { mediaSha256, type MediaStore } from "./social-hub/media";

const MB = 1024 * 1024;
/** TikTok is posted by hand from the browser, which takes files of 3.8 MB at most. Only TikTok's own file is made this small. */
export const KONG_TIKTOK_MAX_BYTES = 3_600_000;
/** YouTube and Facebook take the 4K master when there is one; the others, the 1080p one. */
export const kongFileFor = (row: { kind: KongSocialKind; media: KongMedia | null; media4k?: KongMedia | null }, network: KongNetwork) => row.kind !== "flyer_photo" && (network === "youtube" || network === "facebook") && row.media4k ? row.media4k : row.media;
export function kongFileProblem(network: KongNetwork, kind: KongSocialKind, file: KongMedia): string | null {
  const bytes = file.bytes ?? NaN, name = KONG_NETWORK_NAME[network], seconds = file.seconds ?? NaN, no = (why: string) => `${name}: ${why}`; if (!(bytes > 0)) return no("no se sabe cuánto pesa el archivo.");
  if (kind === "flyer_photo") return network !== "facebook" ? no("no lleva fotos.") : bytes > 10 * MB ? no(`la foto pesa ${(bytes / MB).toFixed(1)} MB y el máximo es 10.`) : null;
  if (!(seconds >= 3)) return no("el video tiene que durar 3 segundos o más."); if (!(file.height > file.width)) return no("el video no es vertical."); const mbps = bytes * 8 / seconds / 1e6;
  if (network === "instagram") return bytes > 300 * MB ? no(`el video pesa ${Math.round(bytes / MB)} MB y el máximo es 300.`) : mbps > 25 ? no(`el video va a ${Math.round(mbps)} Mbps y el máximo es 25.`) : seconds > 900 ? no("el video pasa de 15 minutos.") : file.width > 1920 ? no("el video es más ancho de lo que acepta.") : null;
  if (network === "facebook") return seconds > 90 ? no(`el video dura ${Math.round(seconds)} segundos y un Reel admite 90.`) : file.width < 540 || file.height < 960 ? no("el video tiene poca resolución para un Reel.") : Math.abs(file.width / file.height - 9 / 16) > 0.01 ? no("un Reel tiene que ser de 9 por 16.") : null;
  if (network === "youtube") return seconds > 180 ? no("un Short dura 3 minutos como mucho.") : null;
  return null;
}
/** The stored file is the one that he approved, byte by byte. */
export async function kongStoredProblem(store: MediaStore, file: KongMedia): Promise<string | null> {
  const head = await store.head(file.url.split("/").at(-1)!); if (!head) return "El archivo ya no está guardado.";
  return await mediaSha256(store, head) === file.sha256 ? null : "El archivo guardado no es el que aprobaste.";
}
