// "Scouts KONG" on the office's own machine (script/office-worker-once.ts), the only one with the key of the model. It starts when the
// office has finished, its result is printed and its lock is free; it has a fixed limit, and nothing that happens here changes how that
// run ends. Later in the same job comes KONG's technical team, so a run that was already long leaves the scouts for the next one.
//
// The log of that machine is PUBLIC: one line, with fixed codes and counts. Never a lead, a link, a search, a name or a message of an error.
import { configuredScouts, workScoutDay, type ScoutDeps, type ScoutVisit } from "./scouts-kong";
import { scoutCode } from "./scouts-kong-money";

/** Counted from the start of the process. A busy office ends at about seven minutes; the scouts start until 9.5 and are cut 2.5 later, so at
 * most at twelve: three before the limit of the step (15). What follows in the job has 4 and 7 minutes, and the job 25: two are left. */
export const SCOUTS_OFFICE_LATEST_MS = 9.5 * 60_000, SCOUTS_OFFICE_LIMIT_MS = 2.5 * 60_000;
/** Paused, interrupted or unconfirmed: that machine does nothing else. */
const AFTER = new Set(["idle", "deadline", "busy", "pc-active"]);

/** Only what cannot say anything about anybody. */
export function scoutsPublicLine(visit: Record<string, unknown>): string {
  const code = (value: unknown, rule: RegExp) => typeof value === "string" && rule.test(value), line: Record<string, unknown> = { scouts: code(visit.scouts, /^[a-z_]{2,20}$/) ? visit.scouts : "unknown" };
  if (code(visit.code, /^[A-Z][A-Za-z0-9_]{2,80}$/)) line.code = visit.code; for (const key of ["units", "leads", "drafts"]) if (Number.isSafeInteger(visit[key])) line[key] = visit[key];
  return JSON.stringify(line);
}
/** Never throws and never takes longer than its limit. */
export async function runScoutsAfterOffice(input: { office: string; elapsedMs: number; env?: NodeJS.ProcessEnv; open?: () => Promise<ScoutDeps>; log?: (line: string) => void; limitMs?: number }): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined; const say = (visit: Record<string, unknown>) => { try { (input.log ?? console.log)(scoutsPublicLine(visit)); } catch { /* the office's result is already printed */ } };
  try {
    if (!AFTER.has(input.office)) return; if (!(input.elapsedMs < SCOUTS_OFFICE_LATEST_MS)) return say({ scouts: "no_time" });
    // Without the owner's channel: the report is the website's.
    const limit = input.limitMs ?? SCOUTS_OFFICE_LIMIT_MS, begun = performance.now(), job = (async (): Promise<ScoutVisit> => { const deps = await (input.open ?? (() => configuredScouts(input.env ?? process.env)))(); return workScoutDay({ ...deps, deliver: undefined, endsAt: deps.now() + limit - (performance.now() - begun) }); })();
    say(await Promise.race([job, new Promise<ScoutVisit>(resolve => { timer = setTimeout(() => resolve({ scouts: "cut" }), limit); })]));
  } catch (error) { say({ scouts: "failed", code: scoutCode(error) }); } finally { clearTimeout(timer); }
}
