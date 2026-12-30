// After every publish: which merged changes are NOT in what KONG is running. Titles are only searched for the word
// "seguridad"; what is stored and said is the number of the pull request.
import { z } from "zod";
import type { KongWatchSignal } from "./kong-watch-alerts";

const sha = z.string().regex(/^[a-f0-9]{40}$/), number = z.number().int().positive().max(999_999_999);
/** KONG leaves out what its build did not record. Without `sha` the block cannot be tied to the running version and is ignored. */
export const kongReleaseSchema = z.object({ sha: sha.optional(), startedAt: z.string().datetime({ offset: true }), mergedPullRequests: z.array(number).max(5000).default([]) }).strip();
export type KongRelease = z.infer<typeof kongReleaseSchema>;
/** `security: null` = its title and labels could not be read. */
export type KongPull = { base: string; mergedAt: string | null; security: boolean };
export type KongPending = { numbers: number[]; complete: boolean };
export const isSecurityChange = (texts: readonly string[]) => texts.some(text => /(^|[^\p{L}])(seguridad|security)($|[^\p{L}])/iu.test(text));

const missingRow = z.object({ pr: number, mergedAt: z.string().nullable(), security: z.boolean().nullable(), before: z.boolean().nullable() }).strict();
export const KONG_RELEASE_DETAILS = 20;
export const kongReleaseStateSchema = z.object({ checkedAt: z.string(), sha: z.string(), publishedAt: z.string().nullable(), measured: z.boolean(), reason: z.string().max(120).nullable(), missing: z.array(missingRow).max(KONG_RELEASE_DETAILS), more: z.number() }).strict();
export type KongReleaseState = z.infer<typeof kongReleaseStateSchema>;

/** Numbers that are in the release branch and not in the running version. */
export const missingKongPulls = (runningSha: string, release: KongRelease | null, pending: KongPending) => {
  const inside = new Set(release?.sha === runningSha ? release.mergedPullRequests : []);
  return [...new Set(pending.numbers)].filter(value => !inside.has(value));
};
const list = (rows: Array<{ pr: number }>) => rows.slice(0, 8).map(row => `#${row.pr}`).join(", ") + (rows.length > 8 ? ` y ${rows.length - 8} más` : "");
export function readKongRelease(input: { runningSha: string | null; bootAt: string | null; release: KongRelease | null; pending: KongPending | null; reason: string | null; branch: string | null; pulls: ReadonlyMap<number, KongPull>; previous: KongReleaseState | null; now: number }): { state: KongReleaseState | null; signals: KongWatchSignal[] } {
  const { runningSha, previous } = input; if (!runningSha) return { state: previous, signals: [] };
  const own = input.release?.sha === runningSha ? input.release : null, same = previous?.sha === runningSha;
  // The first start of this version is the publish; a later restart of the same version is not.
  const publishedAt = (same ? previous!.publishedAt : null) ?? (own ? new Date(own.startedAt).toISOString() : input.bootAt), base = { checkedAt: new Date(input.now).toISOString(), sha: runningSha, publishedAt };
  if (!input.pending) return { state: { ...base, measured: false, reason: input.reason, missing: same ? previous!.missing : [], more: 0 }, signals: [] };
  const numbers = missingKongPulls(runningSha, own, input.pending), rows = numbers.flatMap(pr => {
    const pull = input.pulls.get(pr); if (pull && (!pull.mergedAt || pull.base !== input.branch)) return []; // merged somewhere else
    return [{ pr, mergedAt: pull?.mergedAt ?? null, security: pull ? pull.security : null, before: pull?.mergedAt && publishedAt ? Date.parse(pull.mergedAt) < Date.parse(publishedAt) : null }];
  });
  const left = rows.filter(row => row.before === true), secure = left.filter(row => row.security), waiting = rows.filter(row => row.security && row.before !== true), sure = input.pending.complete && rows.every(row => row.security !== null);
  const verdict = (bad: boolean) => bad ? "bad" as const : sure ? "ok" as const : "unknown" as const;
  const order = [...secure, ...waiting, ...rows.filter(row => !secure.includes(row) && !waiting.includes(row))];
  return { state: { ...base, measured: true, reason: input.pending.complete ? null : "la lista de cambios está incompleta", missing: order.slice(0, KONG_RELEASE_DETAILS), more: Math.max(0, order.length - KONG_RELEASE_DETAILS) }, signals: [
    { id: "publicacion:seguridad", confirm: 1, verdict: verdict(secure.length > 0), severity: "critica", text: `La versión publicada de KONG no trae ${secure.length === 1 ? "un arreglo de seguridad" : `${secure.length} arreglos de seguridad`} que ya ${secure.length === 1 ? "estaba fusionado" : "estaban fusionados"}: ${list(secure)}. Hay que volver a publicar.` },
    { id: "publicacion:fuera", confirm: 1, verdict: verdict(left.length > secure.length), severity: "alta", text: `Se publicó KONG sin ${left.length - secure.length === 1 ? "un cambio que ya estaba fusionado" : `${left.length - secure.length} cambios que ya estaban fusionados`}: ${list(left.filter(row => !row.security))}.` },
    { id: "publicacion:espera", verdict: verdict(waiting.length > 0), severity: "alta", text: `Hay ${waiting.length === 1 ? "un arreglo de seguridad fusionado" : `${waiting.length} arreglos de seguridad fusionados`} que todavía no está${waiting.length === 1 ? "" : "n"} en la versión publicada: ${list(waiting)}.` },
  ] };
}
