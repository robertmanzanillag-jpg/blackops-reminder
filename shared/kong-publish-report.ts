// First part of the nightly report: can KONG be published, and what would the owner notice. Pure rules, no network, no AI.
// Publishing takes the whole branch, so one change without its tests stops all of them. Unread = not ready, and it is said.
import { KONG_LIST_INCOMPLETE, type KongReleaseState } from "./kong-watch-release";

export const KONG_PUBLISH_CHECKS = 3;
export type KongCheckRun = { name: string; status: string; conclusion: string | null };
export type KongCheckResult = "ok" | "failed" | "skipped" | "cancelled" | "pending" | "few" | "unread" | "other" | "denied" | "notrun";
export type KongPublishCheck = { title: string | null; result: KongCheckResult; /** The three tests were read, the old-style statuses were not allowed. */ statusesDenied?: boolean };
/** Ready only with three different checks, all of them ended in success. */
export function readKongChecks(runs: readonly KongCheckRun[], total: number): KongCheckResult {
  if (total !== runs.length) return "unread";
  const ended = (conclusion: string) => runs.some(run => run.status === "completed" && run.conclusion === conclusion);
  if (runs.some(run => run.status === "completed" && !["success", "skipped", "cancelled"].includes(run.conclusion ?? ""))) return "failed";
  if (ended("cancelled")) return "cancelled";
  if (ended("skipped")) return "skipped";
  if (runs.some(run => run.status !== "completed")) return "pending";
  return new Set(runs.map(run => run.name)).size < KONG_PUBLISH_CHECKS ? "few" : "ok";
}
const WHY: Record<Exclude<KongCheckResult, "ok" | "denied">, string> = { failed: "una prueba no salió bien", skipped: "una prueba se saltó", cancelled: "una prueba se canceló", pending: "sus pruebas no han terminado", few: "le faltan pruebas", unread: "no pude leer sus pruebas", notrun: "sus pruebas no se llegaron a hacer", other: "no pude confirmar de qué cambio se trata" };
/** The cloud sandbox runs the same three tests on the same commit. A test that failed elsewhere still counts; one that never ran, was cancelled or skipped does not. */
export function withKongCloudCheck(result: KongCheckResult, runs: readonly KongCheckRun[] | null, cloud: "success" | "failure" | "error" | null): KongCheckResult {
  if (!cloud) return result;
  if (cloud === "error") return result === "ok" || result === "failed" ? result : "notrun";
  return cloud === "failure" || (runs ?? []).some(run => run.status === "completed" && !["success", "skipped", "cancelled"].includes(run.conclusion ?? "")) ? "failed" : "ok";
}
/** Old-style commit statuses can only take "ready" away; they never count as one of the three tests. */
export function readKongStatuses(result: KongCheckResult, statuses: ReadonlyArray<{ state: string }>, total: number): KongCheckResult {
  if (result !== "ok") return result;
  return total !== statuses.length ? "unread" : statuses.some(row => !["success", "pending"].includes(row.state)) ? "failed" : statuses.some(row => row.state === "pending") ? "pending" : "ok";
}
const ADDRESS = /(?:[a-z][a-z\d+.-]*:\/\/\S*|[\p{L}\p{N}_-]+(?:\.[\p{L}\p{N}_-]+)*\.(?=[\p{L}\p{N}-]*\p{L})[\p{L}\p{N}-]{2,}\S*|\d{1,3}(?:\.\d{1,3}){3}\S*)/giu;
/** Seven digits or more, however they are spaced. */
const PHONE = /[+(]*\p{Nd}(?:[\s().+\p{Pd}]*\p{Nd}){6,}\)?/gu;
/** A title is text written by others: one short line where nothing can be tapped (no address, phone, command, mention or tag). */
export function plainKongTitle(title: string): string | null {
  const text = title.normalize("NFKC").replace(/[。｡]/g, ".").replace(/[\p{C}\p{Zl}\p{Zp}]+/gu, " ").replace(/^\s*(?:feat|fix|hotfix|chore|refactor|perf|test|docs|build|ci|style)(?:\([^)]*\))?!?:\s*/i, "")
    .replace(/[<>`*_[\]@#]+/g, "").replace(ADDRESS, " ").replace(/[/\\]+/g, " ").replace(PHONE, " ").replace(/\s+/g, " ").trim();
  return !/[\p{L}\p{N}]/u.test(text) ? null : text.length > 90 ? `${text.slice(0, 89).trimEnd()}…` : text;
}
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const APPROVALS = "Arreglos automáticos ya revisados que esperan tu visto bueno (no van incluidos):";
/** Is it a report that can name approvals, and does it name this one? */
export const isKongPublishReport = (text: string) => text.startsWith("KONG: ");
export const kongReportApproves = (text: string, pr: number) => isKongPublishReport(text) && text.split("\n").some(line => line.startsWith(APPROVALS) && new RegExp(`#${pr}(?!\\d)`).test(line));
const SHOWN = 8, LEFT_SHOWN = 4;
/** `checks` null = it is not yet time to look at the tests. `failed` = the second watch did not finish this round. */
export function kongPublishLines(input: { release: KongReleaseState | null; failed: boolean; now: number; checks: ReadonlyMap<number, KongPublishCheck> | null; approvals: readonly number[]; /** Many fewer tests than before in what is about to be published. */ dropped?: { from: number; to: number } | null; /** All of it together, tested in the cloud. */ together?: "success" | "failure" | "error" | null }): string[] {
  const { release, checks } = input, no = (why: string) => `KONG: todavía NO publiques: ${why}`;
  const approvals = input.approvals.length ? [`${APPROVALS} ${input.approvals.slice(0, 5).map(pr => `#${pr}`).join(", ")}${input.approvals.length > 5 ? ` y ${input.approvals.length - 5} más` : ""}.`] : [];
  if (input.failed) return [no("la revisión falló y no sé qué hay pendiente."), ...approvals];
  if (!release?.measured || Date.parse(release.checkedAt) !== input.now) return [no(`no pude comprobar qué hay pendiente${release?.reason ? ` (${release.reason})` : ""}.`), ...approvals];
  const incomplete = release.reason === KONG_LIST_INCOMPLETE, blind = release.more + release.direct, total = release.missing.length + blind;
  if (!total) return [incomplete ? no(`${KONG_LIST_INCOMPLETE}.`) : "KONG: nada nuevo que publicar", ...approvals];
  if (!checks) return [`KONG: ${plural(total, "cambio", "cambios")} sin publicar. Sus pruebas se revisan a las 10 de la noche.`, ...approvals];
  // What was never run on its own was run as part of the whole, which is exactly what is published.
  const covered = (check: KongPublishCheck): KongPublishCheck => check.result === "notrun" && input.together === "success" ? { ...check, result: "ok" } : check;
  const rows = release.missing.map(row => ({ ...row, check: covered(checks.get(row.pr) ?? { title: null, result: "unread" as const }) })), ready = rows.filter(row => row.check.result === "ok"), denied = rows.filter(row => row.check.result === "denied").length, left = rows.filter(row => row.check.result !== "ok" && row.check.result !== "denied");
  const name = (row: (typeof rows)[number]) => `${row.check.title ?? "Cambio sin nombre"} (#${row.pr}${row.security ? ", seguridad" : ""})`, stop = (!!input.together && input.together !== "success") || denied > 0 || left.length > 0 || blind > 0 || incomplete, unsure = rows.filter(row => row.proof !== "falta").length;
  return [
    stop ? no(input.together === "failure" ? "todos los cambios juntos no pasan sus pruebas." : input.together === "error" && !left.length && !denied ? "todavía no se ha probado todo junto en la nube." : denied ? `no pude leer las pruebas de ${plural(denied, "cambio", "cambios")}: al acceso de la fábrica le falta el permiso «Checks: solo lectura» en GitHub.` : left.length ? `${left.length} de ${plural(total, "cambio", "cambios")} no ${left.length === 1 ? "está listo" : "están listos"}.` : blind ? `no pude comprobar las pruebas de ${plural(blind, "cambio", "cambios")}.` : `${KONG_LIST_INCOMPLETE}.`) : `KONG: listo para publicar (${plural(total, "cambio", "cambios")})`,
    ...approvals,
    ...(ready.length ? [stop ? "Con sus pruebas bien:" : "Lo que cambia:", ...ready.slice(0, SHOWN).map(row => `- ${name(row)}`), ...(ready.length > SHOWN ? [`- y ${ready.length - SHOWN} más`] : [])] : []),
    ...(left.length ? ["No están listos:", ...left.slice(0, LEFT_SHOWN).map(row => `- ${name(row)}: ${WHY[row.check.result as Exclude<KongCheckResult, "ok" | "denied">]}.`), ...(left.length > LEFT_SHOWN ? [`- y ${left.length - LEFT_SHOWN} más`] : [])] : []),
    ...(blind && (left.length || denied) ? [`Además, de ${plural(blind, "cambio", "cambios")} no pude comprobar las pruebas.`] : []),
    ...(incomplete && (left.length || blind || denied) ? ["La lista puede estar incompleta."] : []),
    ...(ready.some(row => row.check.statusesDenied) ? ["Las tres pruebas se leyeron bien; para mirar también las señales antiguas falta el permiso «Commit statuses: solo lectura» en GitHub."] : []),
    ...(input.dropped ? [`Ojo: ahora se hacen muchas menos pruebas que antes (${input.dropped.to} en vez de ${input.dropped.from}).`] : []),
    ...(unsure ? [`De ${unsure} no pude confirmar si KONG ya ${unsure === 1 ? "lo trae" : "los trae"}.`] : []),
    stop ? "Al publicar salen todos juntos; por eso conviene esperar." : `${input.together === "success" ? "También se probaron todos juntos." : "Cada cambio se probó por separado, no todos juntos."} Publica de madrugada: por la noche es cuando KONG tiene más gente.`,
  ];
}
