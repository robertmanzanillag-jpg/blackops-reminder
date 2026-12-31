// KONG's pull request checks run in a cloud sandbox (server/kong-api-checks.ts). This file: what is stored and when it is believed.
import { z } from "zod";
export const KONG_API_CHECK_CONTEXT = "KONG · pruebas en la nube";
/** Bounds of one run: the session stops at about 20 cents by itself; 30 are set aside and never more than that is charged. */
export const KONG_API_CHECK_BUDGET_CENTS = 20, KONG_API_CHECK_HOLD_MICRO_USD = 300_000;
const sha = z.string().regex(/^[a-f0-9]{40}$/), iso = z.string().datetime(), id = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/), count = z.number().int().nonnegative(), result = z.enum(["success", "failure", "error"]);
/** `behind` = the pull request does not contain any published version that was measured: it needs updating, nothing was run. */
const outcome = z.enum(["success", "failure", "error", "behind"]);
/** What the published version ran, job by job: nobody is green with less. `plan` = the commands it was measured with. */
const baseline = z.object({ sha, plan: z.string().max(64), pass: z.array(count).max(10), /** All its tests, when there were many fewer than in the version before. */ dropped: z.object({ from: count, to: count }).strict().nullable() }).strict();
const active = z.object({ sha, key: z.string().max(100), startedAt: iso, tip: z.boolean(), plan: z.string().max(64), jobs: z.array(z.number().int().positive()).max(10), atLeast: z.array(count).max(10), commands: z.object({ start: z.string().max(400), wait: z.string().max(400) }).strict(), files: z.array(id).max(5), sessionId: id.nullable() }).strict();
/** `error` = the tests were not run (machine, network, time). It is not a failed test, and it is tried again a few times. */
const done = z.object({ sha, result: outcome, text: z.string().max(140), at: iso, attempts: z.number().int().positive(), told: z.boolean() }).strict();
export const KONG_API_CHECK_ATTEMPTS = 3, KONG_API_CHECK_RETRY_MS = 30 * 60_000;
export const kongApiCheckStateSchema = z.object({ version: z.literal(1), setup: z.object({ hash: z.string(), agentId: id, environmentId: id }).strict().nullable(), day: z.string(), started: count, active: active.nullable(), /** Newest last. */ baselines: z.array(baseline).max(30),
  /** Sessions whose creation was never confirmed: looked for one more day, so none runs or is paid for unseen. */
  ghosts: z.array(z.object({ key: z.string().max(100), at: iso, /** The one it was started with: the current one may be another. */ agentId: id }).strict()).max(10),
  /** Finished sessions still at the platform, with KONG's code inside, and until when at the latest. Kept here until they are really deleted. */
  kept: z.array(z.object({ id, until: iso }).strict()).max(400),
  /** Files of ours may be uploaded: set before the first one, cleared only after a complete sweep with the switch off. */
  uploads: z.boolean(),
  /** The sandbox does not work the way this needs: nothing starts until this code changes. */
  halted: z.object({ code: z.string().max(40), version: z.string().max(64) }).strict().nullable(), done: z.array(done).max(400) }).strict();
export type KongApiCheckState = z.infer<typeof kongApiCheckStateSchema>;
export type KongApiCheckActive = z.infer<typeof active>;
export const kongApiCheckNamespace = (owner: string) => JSON.stringify(["kong-api-checks-v1", owner]);
export const parseKongApiCheckState = (raw: string | null): KongApiCheckState => raw ? kongApiCheckStateSchema.parse(JSON.parse(raw)) : { version: 1, setup: null, day: "", started: 0, active: null, baselines: [], ghosts: [], kept: [], uploads: false, halted: null, done: [] };
/** Something to stop, pay for or delete, although the switch is off. */
export const kongChecksPending = (state: KongApiCheckState) => !!state.active || state.ghosts.length > 0 || state.kept.length > 0 || state.uploads;

const report = z.object({ v: z.literal(1), sha, state: z.enum(["done", "stopped", "unsafe", "other_commit", "lost"]), jobs: z.array(z.object({ steps: count, failed: count.nullable(), exit: z.number().int(), machine: z.boolean(), pass: count, fail: count, cancelled: count, skipped: count, seconds: count }).strict()).max(10) }).strict();
export type KongSessionEvent = { type: string; id?: string; name?: string; input?: unknown; tool_use_id?: string; is_error?: boolean | null; content?: Array<{ type: string; text?: string }> };
export type KongCheckVerdict = { result: z.infer<typeof result>; text: string; /** Tests of each job, only when green. */ pass?: number[]; /** Trying again cannot help. */ halt?: string };
/** The model only presses the button. What counts is the platform's own record of what ran: exactly our two commands, in order,
 * and the answer the last one gave. Whatever the model writes is never read. */
export function judgeKongSession(run: Pick<KongApiCheckActive, "sha" | "jobs" | "commands" | "atLeast">, events: readonly KongSessionEvent[]): KongCheckVerdict {
  const error = (text: string, halt?: string) => ({ result: "error" as const, text: `No se hicieron: ${text}`, ...(halt ? { halt } : {}) }), failure = (text: string) => ({ result: "failure" as const, text: text.slice(0, 140) }), used = events.filter(event => /tool_use$/.test(event.type));
  const command = (event: KongSessionEvent) => { const input = event.input as { command?: unknown; restart?: unknown } | null; return event.type === "agent.tool_use" && event.name === "bash" && !input?.restart ? input?.command : null; };
  if (!used.length || used.some((event, index) => command(event) !== (index ? run.commands.wait : run.commands.start))) return error("no se siguieron los pasos fijados.");
  const answers = events.filter(event => event.type === "agent.tool_result" && event.tool_use_id === used.at(-1)!.id), answer = answers[0]?.content;
  const line = answers.length === 1 && !answers[0].is_error && answer?.length === 1 && answer[0].type === "text" ? /^KONG-CHECK result (\{[^\n]*\})\s*$/.exec(answer[0].text ?? "")?.[1] : undefined;
  if (answer?.[0]?.text?.trim() === "KONG-CHECK missing") return error("los archivos no llegaron a la máquina.", "FILES_NOT_FOUND");
  if (!line) return error("no llegaron a terminar.");
  let read: z.infer<typeof report>; try { read = report.parse(JSON.parse(line)); } catch { return error("el resultado no se entiende."); }
  if (read.sha !== run.sha || read.state === "other_commit") return error("era otra versión.");
  if (read.state === "unsafe") return error("la máquina no permite aislar el código.", "NOT_ISOLATED");
  if (read.state === "lost") return error("la máquina se detuvo a mitad.");
  if (used.length < 2) return error("no llegaron a terminar.");
  const bad = read.jobs.map((job, index) => ({ job, index })).filter(({ job }) => job.failed !== null || job.exit !== 0), where = bad.map(({ job, index }) => `prueba ${index + 1}, paso ${(job.failed ?? 0) + 1}`).join("; ");
  if (bad.some(({ job }) => !job.machine)) return failure(`Fallan ${bad.length} de ${run.jobs.length}: ${where}.`);
  if (bad.length) return error(`falló la máquina o la red (${where}).`.slice(0, 120));
  if (read.state !== "done" || read.jobs.length !== run.jobs.length || read.jobs.some((job, index) => job.steps !== run.jobs[index])) return error("quedaron incompletas.");
  const sum = (name: "pass" | "fail" | "cancelled" | "skipped") => read.jobs.reduce((total, job) => total + job[name], 0), wrong = sum("fail") + sum("cancelled"), few = read.jobs.findIndex((job, index) => job.pass < (run.atLeast[index] ?? 0));
  if (wrong || !sum("pass")) return failure(`Las cuentas no cuadran: ${sum("pass")} bien, ${wrong} mal.`);
  if (sum("skipped")) return failure(`${sum("skipped")} pruebas se saltaron; así no está listo.`);
  if (few >= 0) return failure(`Hay menos pruebas que en la versión publicada (prueba ${few + 1}: ${read.jobs[few].pass} de ${run.atLeast[few]}).`);
  return { result: "success", text: `${run.jobs.length} de ${run.jobs.length} bien · ${sum("pass")} pruebas`, pass: read.jobs.map(job => job.pass) };
}
/** Believed only when our own record and the latest mark on the commit, written by one of our accounts, say the same. */
export function trustedKongApiCheck(state: KongApiCheckState, sha: string, statuses: ReadonlyArray<{ context: string; state: string; creator: string | null; at: string }>, accounts: ReadonlySet<string>): "success" | "failure" | "error" | null {
  const own = state.done.find(row => row.sha === sha), marks = statuses.filter(row => row.context === KONG_API_CHECK_CONTEXT).sort((a, b) => b.at.localeCompare(a.at));
  // "Not run" is never good news, so our own record is enough.
  if (own?.result === "error" || own?.result === "behind") return "error";
  if (!own || !marks[0]) return null;
  return marks[0].creator && accounts.has(marks[0].creator.toLowerCase()) && marks[0].state === own.result ? own.result : null;
}
export const kongApiCheckAccounts = (env: Readonly<Record<string, string | undefined>>) => new Set((env.KONG_REPAIR_SOURCE_ACTORS || "robertmanzanillag-jpg").split(",").map(name => name.trim().toLowerCase()).filter(Boolean));
/** The floor for a pull request: the newest published version it contains, measured with the commands in use now. */
export async function kongFloor(state: KongApiCheckState, plan: string, contains: (sha: string) => Promise<boolean>) {
  for (const row of state.baselines.filter(item => item.plan === plan).reverse().slice(0, 10)) if (await contains(row.sha)) return row;
  return null;
}
/** Many fewer tests in what is about to be published than in what KONG runs now, or than in the version before when that one was not measured. */
export function kongTestsDropped(state: KongApiCheckState | null, live: string | null, tip: string | null) {
  const next = state?.baselines.find(row => row.sha === tip), now = state?.baselines.find(row => row.sha === live), total = (pass: number[]) => pass.reduce((sum, value) => sum + value, 0);
  if (!next) return null; if (!now) return next.dropped;
  return total(next.pass) < total(now.pass) * 0.9 ? { from: total(now.pass), to: total(next.pass) } : null;
}
