// After every publish: which merged changes are NOT in what KONG is running. A number in a list proves nothing by
// itself (reverts, rebased branches, short lists), so a change is only called missing when the files say so.
// Titles are only searched for the word "seguridad"; what is stored and said is the number of the pull request.
import { z } from "zod";
import type { KongWatchSignal } from "./kong-watch-alerts";

const sha = z.string().regex(/^[a-f0-9]{40}$/), number = z.number().int().positive().max(999_999_999);
/** KONG leaves out what its build did not record. Without `sha` the block cannot be tied to the running version and is ignored. */
export const kongReleaseSchema = z.object({ sha: sha.optional(), startedAt: z.string().datetime({ offset: true }), mergedPullRequests: z.array(number).max(5000).default([]) }).strip();
export type KongRelease = z.infer<typeof kongReleaseSchema>;
export type KongPull = { base: string; mergedAt: string | null; security: boolean };
/** One step of the release branch: the commit that merged a pull request. `reverted` = some pending commit undoes it. */
export type KongPendingChange = { pr: number; sha: string; parent: string; reverted: boolean };
/** What the release branch has after the running version, newest first. `direct` = steps without a pull request number. */
export type KongPending = { related: boolean; complete: boolean; headSha: string; changes: KongPendingChange[]; direct: number };
export type KongProof = "falta" | "dentro" | "sin probar";
/** File → id of its content, in the commit before the change, the one that merged it, the running one and the tip of the branch. */
export type KongTree = ReadonlyMap<string, string>;
export type KongChangeFiles = { parent: KongTree; merged: KongTree; running: KongTree; head: KongTree };
const UNDO = String.raw`(?:revert\p{L}*|des(?:hac|hag|hiz|hic|hec)\p{L}*|undo\p{L}*|undid|roll(?:s|ed|ing)?[ -]?back|back(?:s|ed|ing)?[ -]?out)`, CANCEL = String.raw`(?:${UNDO}|anul\p{L}*|revers\p{L}*)`;
export const isUndo = (text: string) => new RegExp(`(?:^|[^\\p{L}])${CANCEL}`, "iu").test(text);
/** Undoing a security change is not a security fix. "Anular sesiones robadas (seguridad)" is one: only the word right after counts there. */
export const isSecurityChange = (title: string, labels: readonly string[] = []) => {
  const names = (text: string) => /(^|[^\p{L}])(seguridad|security)($|[^\p{L}])/iu.test(text);
  const undoes = new RegExp(`^\\W*(?:se\\s+)?${UNDO}(?:$|[^\\p{L}])|(?:^|[^\\p{L}])${CANCEL}[^\\p{L}]+(?:(?:de|del|la|el|lo|the|of|pr|cambio|change|merge)[^\\p{L}]+)*(?:seguridad|security)`, "iu").test(title);
  return !undoes && [title, ...labels].some(names);
};

/** Compares files, not history: before the change, after it, what runs, and the tip of the branch. */
export function proveKongChange({ parent, merged, running, head }: KongChangeFiles, reverted: boolean): KongProof {
  const paths = [...new Set([...parent.keys(), ...merged.keys()])].filter(path => parent.get(path) !== merged.get(path)); if (!paths.length) return "sin probar";
  if (paths.every(path => running.get(path) === merged.get(path))) return "dentro";
  // Missing = nothing of it is running, at least one file is still exactly as before, and the branch still carries the change.
  const none = paths.every(path => running.get(path) !== merged.get(path)), untouched = paths.some(path => running.get(path) === parent.get(path) && head.get(path) !== parent.get(path));
  return none && untouched && !reverted ? "falta" : "sin probar";
}

const missingRow = z.object({ pr: number, mergedAt: z.string().nullable(), security: z.boolean().nullable(), before: z.boolean().nullable(), proof: z.enum(["falta", "sin probar"]), tries: z.number().default(0), reads: z.number().default(0) }).strict();
export const KONG_LIST_INCOMPLETE = "la lista de cambios está incompleta";
export const KONG_RELEASE_DETAILS = 60;
export const kongReleaseStateSchema = z.object({ checkedAt: z.string(), sha: z.string(), publishedAt: z.string().nullable(), measured: z.boolean(), reason: z.string().max(200).nullable(),
  missing: z.array(missingRow).max(KONG_RELEASE_DETAILS), inside: z.array(number).max(200), more: z.number(), direct: z.number() }).strict();
export type KongReleaseState = z.infer<typeof kongReleaseStateSchema>;

/** A publish takes minutes: what was merged just before the start was probably never part of it. */
export const KONG_PUBLISH_MARGIN_MS = 15 * 60_000;
const list = (rows: Array<{ pr: number }>) => rows.slice(0, 8).map(row => `#${row.pr}`).join(", ") + (rows.length > 8 ? ` y ${rows.length - 8} más` : "");
export function readKongRelease(input: { runningSha: string | null; startedAt: string | null; watching: boolean; release: KongRelease | null; pending: KongPending | null; reason: string | null; branch: string | null;
  pulls: ReadonlyMap<number, KongPull>; proofs: ReadonlyMap<number, KongProof>; tried: ReadonlySet<number>; asked: ReadonlySet<number>; previous: KongReleaseState | null; now: number }): { state: KongReleaseState | null; signals: KongWatchSignal[] } {
  const { runningSha, previous, pending } = input; if (!runningSha) return { state: previous, signals: [] };
  const own = input.release?.sha === runningSha ? input.release : null, same = previous?.sha === runningSha;
  // The publish time is known only when this watch saw the version change. Otherwise the start may be a later restart.
  const publishedAt = same ? previous!.publishedAt : previous && input.watching ? (own ? new Date(own.startedAt).toISOString() : input.startedAt) : null;
  const base = { checkedAt: new Date(input.now).toISOString(), sha: runningSha, publishedAt }, blank = { missing: [], inside: same ? previous!.inside : [], more: 0, direct: 0 };
  if (!pending || !pending.related) return { state: { ...base, ...blank, measured: false, reason: pending ? "la versión en marcha tiene cambios que no están en la rama configurada" : input.reason }, signals: [] };
  const last = new Map(same ? previous!.missing.map(row => [row.pr, row]) : []);
  const inside = new Set(same ? previous!.inside : []), seen = new Set<number>(), rows: z.infer<typeof missingRow>[] = []; let more = 0, direct = pending.direct;
  for (const change of pending.changes) {
    // Two steps with the same number: one of them is not that pull request. It counts as a step without a number.
    if (seen.has(change.pr)) { direct++; continue; } seen.add(change.pr);
    const pull = input.pulls.get(change.pr), known = input.proofs.get(change.pr);
    if (inside.has(change.pr)) continue;
    if (known === "dentro") { inside.add(change.pr); continue; }
    // The number belongs to a pull request of another branch, or one closed without merging: this step is in the branch
    // anyway, so it is pending, but nothing about that pull request says what it is.
    const foreign = !!pull && (!pull.mergedAt || pull.base !== input.branch);
    if (rows.length >= KONG_RELEASE_DETAILS) { more++; continue; }
    // KONG saying it carries the change, against files that say it does not, is a doubt and not an alarm.
    const proof = known === "falta" && !foreign && !change.reverted && !own?.mergedPullRequests.includes(change.pr) ? "falta" as const : "sin probar" as const;
    rows.push({ pr: change.pr, tries: (last.get(change.pr)?.tries ?? 0) + (input.tried.has(change.pr) ? 1 : 0), reads: (last.get(change.pr)?.reads ?? 0) + (input.asked.has(change.pr) ? 1 : 0), mergedAt: foreign ? null : pull?.mergedAt ?? null, security: pull && !foreign ? pull.security : null, proof, before: !foreign && pull?.mergedAt && publishedAt ? Date.parse(pull.mergedAt) < Date.parse(publishedAt) - KONG_PUBLISH_MARGIN_MS : null });
  }
  const proven = rows.filter(row => row.proof === "falta"), left = proven.filter(row => row.before === true), secure = left.filter(row => row.security), waiting = proven.filter(row => row.security && row.before !== true);
  const normal = left.filter(row => row.security === false), sure = pending.complete && !more && rows.every(row => row.security !== null && row.proof === "falta");
  const verdict = (found: boolean) => found ? "bad" as const : sure ? "ok" as const : "unknown" as const;
  const reason = !pending.complete || more ? KONG_LIST_INCOMPLETE : rows.some(row => row.proof !== "falta" || row.security === null) ? "hay cambios que no pude comprobar" : null;
  return { state: { ...base, measured: true, reason, missing: rows, inside: [...inside].slice(-200), more, direct }, signals: [
    { id: "publicacion:seguridad", confirm: 1, verdict: verdict(secure.length > 0), severity: "critica", text: `La versión publicada de KONG no trae ${secure.length === 1 ? "un arreglo de seguridad" : `${secure.length} arreglos de seguridad`} que ya ${secure.length === 1 ? "estaba fusionado" : "estaban fusionados"}: ${list(secure)}. Hay que volver a publicar.` },
    { id: "publicacion:fuera", confirm: 1, verdict: verdict(normal.length > 0), severity: "alta", text: `Se publicó KONG sin ${normal.length === 1 ? "un cambio que ya estaba fusionado" : `${normal.length} cambios que ya estaban fusionados`}: ${list(normal)}.` },
    { id: "publicacion:espera", verdict: verdict(waiting.length > 0), severity: "alta", text: `Hay ${waiting.length === 1 ? "un arreglo de seguridad fusionado" : `${waiting.length} arreglos de seguridad fusionados`} que todavía no está${waiting.length === 1 ? "" : "n"} en la versión publicada: ${list(waiting)}.` },
  ] };
}
