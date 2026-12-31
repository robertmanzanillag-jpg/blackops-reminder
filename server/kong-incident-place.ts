// The watcher sees a failure from outside: it never knows the file. KONG's own errors sometimes do, and they are already in the
// repair journal. When one of them is clearly the same failure, the incident follows that repair instead of opening a second one
// without a place. When there is doubt, nothing is chosen: a person has to look at it.
import { kongTechTarget, type KongTechIncident } from "@shared/kong-tech-team";
import type { RepairEntry } from "./kong-repair-bridge";

/** KONG may write its error down a little before or after the watcher sees it. */
export const KONG_PLACE_MARGIN_MS = 30 * 60_000;
const plain = (path: string) => { const value = path.split(/[?#]/)[0].replace(/\/+$/, "").toLowerCase(); return value || "/"; };
type Card = Pick<RepairEntry, "key" | "payload" | "status">;

export function kongPlaceOf<T extends Card>(row: Pick<KongTechIncident, "target" | "kind" | "openedAt" | "lastSeenAt" | "evidence">, entries: readonly T[]): T | null {
  const target = kongTechTarget(row.target);
  // Slow or heavy is not an error with a line, and "all of KONG" or the app's files are not one route.
  if (!target || !target.path.startsWith("/") || row.target === "site" || !["caido", "contenido"].includes(row.kind)) return null;
  const from = Date.parse(row.openedAt) - KONG_PLACE_MARGIN_MS, to = Date.parse(row.lastSeenAt) + KONG_PLACE_MARGIN_MS, seen = new Set(row.evidence.map(item => /^HTTP_(\d{3})$/.exec(item.code || "")?.[1]).filter(Boolean));
  const same = entries.filter(({ payload }) => { const own = payload.evidence, at = Date.parse(payload.reportedAt);
    return !payload.sourceTaskId.startsWith("vigilante:") && !!own?.locations.length && !!own.route && plain(own.route) === plain(target.path) && (own.httpMethod ?? "GET") === "GET" && at >= from && at <= to &&
      (own.httpStatus === undefined || !seen.size || seen.has(String(own.httpStatus))); });
  // Two different places for one failure: choosing would be guessing.
  const places = new Set(same.map(({ payload }) => `${payload.evidence!.locations[0].filePath}:${payload.evidence!.locations[0].lineNumber}`));
  return places.size === 1 ? same.sort((a, b) => b.payload.reportedAt.localeCompare(a.payload.reportedAt))[0] : null;
}
