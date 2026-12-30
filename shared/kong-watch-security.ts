// Daily security pass over KONG: private doors must stay closed to a visitor without a session, and server files must
// not be downloadable. What a door answers is judged in memory and thrown away: only the verdict is kept.
import { z } from "zod";
import type { KongWatchSignal } from "./kong-watch-alerts";

/** `env` and `git` are judged by what those files look like; `archivo` is any other download. */
export type KongDoor = { id: string; path: string; label: string; kind: "privada" | "archivo" | "env" | "git" };
/** Well-known files of any server. KONG's own private addresses never live in this public repository. */
export const KONG_FILE_DOORS: readonly KongDoor[] = [
  { id: "env", path: "/.env", label: "archivo de claves del servidor", kind: "env" },
  { id: "git", path: "/.git/HEAD", label: "historial del código", kind: "git" },
];
const privateDoor = z.object({ path: z.string().regex(/^\/[A-Za-z0-9._~/-]{1,200}$/).refine(path => !path.includes("//") && !path.includes("..")), label: z.string().trim().min(1).max(80), file: z.boolean().optional() }).strict();
/** KONG_WATCH_PRIVATE_DOORS: a JSON list of { path, label, file? }. Absent or not understood = null = "no medido", never an error. */
export function parseKongPrivateDoors(raw: string | undefined, idOf: (path: string) => string): KongDoor[] | null {
  if (!raw?.trim()) return null;
  try {
    const rows = z.array(privateDoor).min(1).max(16).parse(JSON.parse(raw)).map(row => ({ id: idOf(row.path), path: row.path, label: row.label, kind: row.file ? "archivo" as const : "privada" as const }));
    return new Set(rows.map(row => row.id)).size === rows.length ? rows : null;
  } catch { return null; }
}
export type KongDoorVerdict = "cerrada" | "abierta" | "dudosa" | "no medida";
export type KongDoorResult = { id: string; verdict: KongDoorVerdict; status: number | null };
const resultSchema = z.object({ id: z.string().max(12), label: z.string().max(80), verdict: z.enum(["cerrada", "abierta", "dudosa", "no medida"]), status: z.number().nullable(), at: z.string() }).strict();
export const kongSecurityStateSchema = z.object({ day: z.string().nullable(), privateList: z.boolean(), results: z.array(resultSchema).max(40) }).strict();
export type KongSecurityState = z.infer<typeof kongSecurityStateSchema>;

export type KongDoorAnswer = { status: number; type: string; body: string; cut: boolean; location: string | null; challenged: boolean };
/** KONG answers any unknown address with 200 and the empty app page: that is a closed door, not a leak. */
const isAppPage = (type: string, body: string) => /text\/html/i.test(type) && /id="root"/.test(body);
const isChallenge = (body: string) => /just a moment|attention required|checking your browser|verify you are human|cf-chl|cdn-cgi\/challenge|cloudflare/i.test(body);
/** Words about the answer itself, not somebody's data. Only at the top: inside a list the same words are a record. */
const ABOUT = /^(error|errors|message|msg|code|status|statusCode|success|ok|authenticated|loggedIn|total|count|page|pages|limit|offset|pageSize|hasMore|nextCursor|cursor|timestamp|requestId|generatedAt|meta|pagination)$/i;
const filled = (value: unknown): boolean => value === null || value === undefined || value === false || value === 0 || value === "" ? false : typeof value === "object" ? Object.values(value as object).some(filled) : true;
const holdsData = (value: unknown): boolean => !!value && typeof value === "object" && !Array.isArray(value) ? Object.entries(value).some(([name, item]) => !ABOUT.test(name) && filled(item)) : filled(value);
const refuses = (value: unknown) => !!value && typeof value === "object" && !Array.isArray(value) && (["error", "errors"].some(key => !!(value as Record<string, unknown>)[key]) || (value as { success?: unknown }).success === false || (value as { authenticated?: unknown }).authenticated === false);
const denial = (body: string) => /unauthori[sz]ed|forbidden|not authenticated|authentication required|log ?in|sign ?in|session|no autorizad|inicia/i.test(body.slice(0, 2000));
/** "abierta" needs data in sight; "cerrada" needs KONG itself saying no. Anything in between was not measured. */
export function judgeKongDoor(door: Pick<KongDoor, "kind">, answer: KongDoorAnswer): KongDoorVerdict {
  const { status, type, body } = answer, html = /text\/html/i.test(type);
  if (isAppPage(type, body) && status >= 200 && status < 300) return "cerrada";
  if (answer.challenged || (html && isChallenge(body))) return "no medida";
  if (status === 401 || status === 403) return html ? "no medida" : "cerrada";
  if (status === 404 || status === 410) return "cerrada";
  if (status >= 300 && status < 400) return /^(?:https:\/\/(?:www\.)?kongnightlife\.com)?\/(?:(?:login|log-in|signin|sign-in|auth)(?:[/?#].*)?)?$/i.test(answer.location || "") ? "cerrada" : "no medida";
  if (status < 200 || status > 299) return "no medida";
  if (!body.trim()) return "dudosa";
  if (door.kind === "env") return /^\s*(?:export\s+)?[A-Z][A-Z0-9_]*\s*=/m.test(body) && !html ? "abierta" : "no medida";
  if (door.kind === "git") return /^(?:ref: refs\/|[a-f0-9]{40}\s*$)/.test(body) ? "abierta" : "no medida";
  if (door.kind === "archivo" && html) return /index of|directory listing|listing directory/i.test(body) ? "abierta" : "no medida";
  if (html) return "no medida";
  // A cut answer is longer than any refusal.
  if (answer.cut) return "abierta";
  let data: unknown;
  try { data = JSON.parse(body); } catch { return door.kind === "archivo" || /csv|zip|octet-stream|spreadsheet/i.test(type) ? "abierta" : "no medida"; }
  if (holdsData(data)) return "abierta";
  return refuses(data) ? denial(body) ? "cerrada" : "no medida" : "dudosa";
}

/** Everything once a day and after a publish; in between, only what was open, doubtful or could not be measured. */
export function kongDoorsDue(doors: readonly KongDoor[], state: KongSecurityState | null, day: string, published: boolean): KongDoor[] {
  if (!state || state.day !== day || published) return [...doors];
  return doors.filter(door => state.results.find(row => row.id === door.id)?.verdict !== "cerrada");
}
export function readKongDoors(input: { doors: readonly KongDoor[]; privateList: boolean; previous: KongSecurityState | null; results: readonly KongDoorResult[]; day: string; now: number }): { state: KongSecurityState; signals: KongWatchSignal[] } {
  const { doors, previous, results } = input, at = new Date(input.now).toISOString(), fresh = new Map(results.map(row => [row.id, row]));
  const merged = doors.flatMap(door => { const row = fresh.get(door.id), old = previous?.results.find(item => item.id === door.id); return row ? [{ id: door.id, label: door.label, verdict: row.verdict, status: row.status, at }] : old ? [old] : []; });
  return { state: { day: results.length ? input.day : previous?.day ?? null, privateList: input.privateList, results: merged }, signals: doors.flatMap(door => {
    const row = fresh.get(door.id); if (!row) return [];
    const what = door.kind === "privada" ? "se abre" : "se puede descargar";
    return [{ id: `seguridad:${door.id}`, confirm: 1, verdict: row.verdict === "cerrada" ? "ok" as const : row.verdict === "no medida" ? "unknown" as const : "bad" as const, severity: row.verdict === "abierta" ? "critica" as const : "media" as const,
      text: row.verdict === "abierta" ? `Seguridad: ${door.label} ${what} sin iniciar sesión.` : `Seguridad: ${door.label} responde sin pedir sesión, aunque no entregó datos.` }];
  }) };
}
