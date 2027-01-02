import type { KongApproveAnswer, KongAutoAnswer, KongFormat, KongHandNetwork, KongMySongs, KongMyVideos, KongSongNames, KongPiece, KongPieceEdit, KongReport, KongWeek } from "./kong-social-types";

export const KONG_SOCIAL_API = "/api/kong-social";
/** no-answer: it may have arrived, nobody knows. */
export type KongSocialProblem = "session" | "owner" | "changed" | "rule" | "absent" | "no-answer" | "server";
export class KongSocialError extends Error {
  constructor(readonly kind: KongSocialProblem, message: string, readonly problems: string[] = []) { super(message); }
}
const WORDS: Record<KongSocialProblem, string> = {
  session: "Tu sesión terminó. Entra otra vez.", owner: "Solo el dueño puede ver y aprobar las redes de KONG.",
  changed: "La pieza cambió desde que la viste.", rule: "Ese cambio no se puede guardar.",
  absent: "Esta pantalla todavía no está conectada con la fábrica.", "no-answer": "No hubo respuesta. Revisa tu conexión.", server: "El servidor no pudo responder.",
};
async function ask<T>(path: string, good: (answer: any) => boolean, body?: unknown): Promise<T> {
  let response: Response;
  try { response = await fetch(`${KONG_SOCIAL_API}${path}`, { credentials: "same-origin", cache: "no-store", signal: AbortSignal.timeout(30_000), ...body === undefined ? {} : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } }); }
  catch { throw new KongSocialError("no-answer", WORDS["no-answer"]); }
  const answer = await response.json().catch(() => null);
  if (response.ok && good(answer)) return answer as T;
  throw problemOf(response.status, answer);
}
function problemOf(status: number, answer: any): KongSocialError {
  // A server without these routes answers with the page itself, or with 404.
  const kind: KongSocialProblem = status === 401 ? "session" : status === 403 ? "owner" : status === 409 ? "changed" : status === 400 || status === 422 ? "rule" : status === 404 || (status < 300 && answer === null) ? "absent" : "server";
  const problems = Array.isArray(answer?.problems) ? answer.problems.filter((text: unknown) => typeof text === "string") : [];
  return new KongSocialError(kind, kind === "rule" && typeof answer?.error === "string" ? answer.error : WORDS[kind], problems);
}
const one = (answer: any) => typeof answer?.item?.id === "string" && typeof answer.item.hash === "string";
/** Only whether the team is on in this server. */
export const readKongSocialEnabled = async () => (await ask<{ enabled: boolean }>("/enabled", answer => typeof answer?.enabled === "boolean")).enabled;
export const readWeek = (weekOf: string | null) => ask<KongWeek>(`/week${weekOf ? `?weekOf=${weekOf}` : ""}`, answer => Array.isArray(answer?.items) && typeof answer.weekOf === "string");
export const readReport = (day: string) => ask<KongReport>(`/report?day=${day}`, answer => typeof answer?.day === "string");
/** Always with the hashes that were on screen: the server approves only what still is that same piece. */
export const approvePieces = (pieces: Pick<KongPiece, "id" | "hash">[]) => ask<KongApproveAnswer>("/approve", answer => Array.isArray(answer?.items) && Array.isArray(answer.approved) && Array.isArray(answer.changed), { ids: pieces.map(piece => piece.id), hashes: pieces.map(piece => piece.hash) });
export const editPiece = (piece: KongPiece, edit: KongPieceEdit) => ask<{ item: KongPiece }>(`/items/${encodeURIComponent(piece.id)}`, one, { hash: piece.hash, ...edit });
export const markScheduled = (piece: KongPiece, network: KongHandNetwork, scheduled: boolean) => ask<{ item: KongPiece }>(`/items/${encodeURIComponent(piece.id)}/${network}-scheduled`, one, { hash: piece.hash, scheduled });
/** Where the post is, pasted by him. null takes it away. */
export const savePieceLink = (piece: KongPiece, network: KongHandNetwork, url: string | null) => ask<{ item: KongPiece }>(`/items/${encodeURIComponent(piece.id)}/${network}-link`, one, { hash: piece.hash, url });
export const changeFormats = (changes: { id: string; hash: string; format: KongFormat }[]) => ask<{ items: KongPiece[]; changed: string[] }>("/formats", answer => Array.isArray(answer?.items) && Array.isArray(answer.changed), { changes });
const auto = (answer: any) => typeof answer?.auto?.on === "boolean";
export const switchAuto = (on: boolean) => ask<KongAutoAnswer>("/auto", auto, { on });
export const stopAll = () => ask<KongAutoAnswer>("/stop", auto, {});
export const rejectPiece = (piece: KongPiece) => ask<{ item: KongPiece }>(`/items/${encodeURIComponent(piece.id)}/reject`, one, { hash: piece.hash });
const videos = (answer: any) => Array.isArray(answer?.clips) && Array.isArray(answer.venues), songs = (answer: any) => Array.isArray(answer?.songs) && Array.isArray(answer.djs);
export const readVideos = () => ask<KongMyVideos>("/clips", videos);
/** A yes says that he watched it; a no needs nothing else. */
export const judgeVideo = (id: string, use: boolean) => ask<KongMyVideos>(`/clips/${encodeURIComponent(id)}`, videos, use ? { use, ownerLooked: true } : { use });
export const readSongs = () => ask<KongMySongs>("/songs", songs);
export const readSongNames = () => ask<KongSongNames>("/song-names", answer => Array.isArray(answer?.songs));
/** A big file, with its progress. fetch cannot tell how much has left. */
function send<T>(path: string, file: File, type: string, good: (answer: any) => boolean, progress: (percent: number) => void): Promise<T> {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest(); request.open("POST", `${KONG_SOCIAL_API}${path}`); request.withCredentials = true; request.setRequestHeader("Content-Type", type);
    request.upload.onprogress = event => { if (event.lengthComputable) progress(Math.round(100 * event.loaded / event.total)); };
    request.onerror = request.onabort = () => reject(new KongSocialError("no-answer", WORDS["no-answer"]));
    request.onload = () => { let answer: unknown = null; try { answer = JSON.parse(request.responseText); } catch { /* not ours */ } if (request.status < 300 && good(answer)) resolve(answer as T); else reject(problemOf(request.status, answer)); };
    request.send(file);
  });
}
const ending = (file: File) => file.name.split(".").at(-1)!.toLowerCase();
/** general: it goes under the agenda of the week; `venue` is where he filmed it, and is never published. */
export const uploadVideo = (venue: string, file: File, progress: (percent: number) => void, general = false) => send<KongMyVideos>(`/clips/upload?venue=${encodeURIComponent(venue)}${general ? "&general=1" : ""}`, file, file.type.startsWith("video/") ? file.type : ending(file) === "mov" ? "video/quicktime" : "video/mp4", videos, progress);
export const uploadSong = (dj: string, start: number, file: File, progress: (percent: number) => void) => send<KongMySongs>(`/songs?dj=${encodeURIComponent(dj)}&start=${start}`, file, file.type.startsWith("audio/") ? file.type : "audio/mpeg", songs, progress);
