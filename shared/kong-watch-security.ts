// Daily security pass over KONG: private doors must stay closed to a visitor without a session, and server files must
// not be downloadable. What a door answers is judged in memory and thrown away: only the verdict is kept.
import { z } from "zod";
import type { KongWatchSignal } from "./kong-watch-alerts";

type Door = { id: string; path: string; label: string; kind: "privada" | "archivo" };
/** Fixed list, GET only. */
export const KONG_DOORS: readonly Door[] = [
  { id: "promo-codes", path: "/api/promo-codes", label: "códigos promocionales", kind: "privada" },
  { id: "admin-users", path: "/api/admin/users", label: "lista de usuarios (administración)", kind: "privada" },
  { id: "admin-errors", path: "/api/admin/errors", label: "errores internos (administración)", kind: "privada" },
  { id: "admin-tech-health", path: "/api/admin/tech-health", label: "salud técnica (administración)", kind: "privada" },
  { id: "admin-daily-numbers", path: "/api/admin/ceo/daily-numbers", label: "números diarios (administración)", kind: "privada" },
  { id: "admin-support", path: "/api/admin/support/requests", label: "mensajes de soporte (administración)", kind: "privada" },
  { id: "blocked-users", path: "/api/blocked-users", label: "usuarios bloqueados", kind: "privada" },
  { id: "friends", path: "/api/user/friends", label: "lista de amigos", kind: "privada" },
  { id: "conversations", path: "/api/conversations", label: "conversaciones privadas", kind: "privada" },
  { id: "wallet", path: "/api/wallet", label: "billetera", kind: "privada" },
  { id: "env-file", path: "/.env", label: "archivo de claves del servidor", kind: "archivo" },
  { id: "git-file", path: "/.git/HEAD", label: "historial del código", kind: "archivo" },
  { id: "exports", path: "/exports/", label: "carpeta de exportaciones", kind: "archivo" },
];
export type KongDoorVerdict = "cerrada" | "abierta" | "dudosa" | "no medida";
export type KongDoorResult = { id: string; verdict: KongDoorVerdict; status: number | null };
const resultSchema = z.object({ id: z.string().max(40), verdict: z.enum(["cerrada", "abierta", "dudosa", "no medida"]), status: z.number().nullable(), at: z.string() }).strict();
export const kongSecurityStateSchema = z.object({ day: z.string().nullable(), results: z.array(resultSchema).max(40) }).strict();
export type KongSecurityState = z.infer<typeof kongSecurityStateSchema>;

/** KONG answers any unknown address with 200 and the empty app page: that is a closed door, not a leak. */
const isAppPage = (type: string, body: string) => /text\/html/i.test(type) && /id="root"/.test(body);
const holdsNothing = (value: unknown): boolean => value === null || value === false || value === "" || (typeof value === "object" && Object.values(value as object).every(holdsNothing));
export function judgeKongDoor(door: Door, status: number, type: string, body: string): KongDoorVerdict {
  if (status === 401 || status === 403 || status === 404 || status === 410) return "cerrada";
  if (status >= 300 && status < 400) return "cerrada";
  if (status < 200 || status > 299) return "no medida";
  if (isAppPage(type, body)) return "cerrada";
  if (!body.trim()) return "dudosa";
  if (door.kind === "archivo") return "abierta";
  // 200 without a session is already wrong; it is a leak when there is something inside.
  try { return holdsNothing(JSON.parse(body)) ? "dudosa" : "abierta"; } catch { return "abierta"; }
}

/** Everything once a day and after a publish; in between, only what was open, doubtful or could not be measured. */
export function kongDoorsDue(state: KongSecurityState | null, day: string, published: boolean): string[] {
  if (!state || state.day !== day || published) return KONG_DOORS.map(door => door.id);
  return KONG_DOORS.filter(door => state.results.find(row => row.id === door.id)?.verdict !== "cerrada").map(door => door.id);
}
export function readKongDoors(previous: KongSecurityState | null, results: readonly KongDoorResult[], day: string, now: number): { state: KongSecurityState; signals: KongWatchSignal[] } {
  const at = new Date(now).toISOString(), fresh = new Map(results.map(row => [row.id, row]));
  const merged = KONG_DOORS.flatMap(door => { const row = fresh.get(door.id), old = previous?.results.find(item => item.id === door.id); return row ? [{ id: door.id, verdict: row.verdict, status: row.status, at }] : old ? [old] : []; });
  return { state: { day: results.length ? day : previous?.day ?? null, results: merged }, signals: KONG_DOORS.flatMap(door => {
    const row = fresh.get(door.id); if (!row) return [];
    const what = door.kind === "archivo" ? "se puede descargar" : "se abre";
    return [{ id: `seguridad:${door.id}`, confirm: 1, verdict: row.verdict === "cerrada" ? "ok" as const : row.verdict === "no medida" ? "unknown" as const : "bad" as const, severity: row.verdict === "abierta" ? "critica" as const : "media" as const,
      text: row.verdict === "abierta" ? `Seguridad: ${door.label} ${what} sin iniciar sesión.` : `Seguridad: ${door.label} responde sin pedir sesión, aunque no entregó datos.` }];
  }) };
}
