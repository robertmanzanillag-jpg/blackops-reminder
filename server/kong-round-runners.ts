// Two places may do the round: GitHub's job and the published app. They only respect each other when they look at the same
// database and the same owner, and only one of them may send messages. This file finds out, and says why when it is not so.
// GitHub's job goes first: it is the app that refuses.
import { createHash } from "node:crypto";
import { z } from "zod";
import type { RepairStore } from "./kong-repair-bridge";

type Env = Readonly<Record<string, string | undefined>>;
/** Signed at every visit, every 15 minutes. */
export const KONG_RUNNER_FRESH_MS = 2 * 3_600_000;
/** The same for every owner on purpose: this is where a different owner is noticed. */
export const KONG_RUNNERS_ROW = JSON.stringify(["kong-tech-runners-v1"]);
const runner = z.object({ at: z.number(), owner: z.string().max(64), messages: z.boolean() }).strict();
const rowSchema = z.object({ version: z.literal(1), runners: z.record(runner), /** When both were last seen in this database, by owner. */ proven: z.record(z.number()) }).strict();
type Row = z.infer<typeof rowSchema>;
const parse = (raw: string | null): Row => raw ? rowSchema.parse(JSON.parse(raw)) : { version: 1, runners: {}, proven: {} };
export const kongOwnerMark = (owner: string) => createHash("sha256").update(`kong-round:${owner}`).digest("hex").slice(0, 16);
export type KongRefusal = { code: "MESSAGES_ON_IN_BOTH" | "OWNER_NOT_SHARED" | "DATABASE_NOT_SHARED" | "DATABASE_NOT_PROVEN"; text: string };
const TEXT: Record<KongRefusal["code"], string> = {
  MESSAGES_ON_IN_BOTH: "Los mensajes están encendidos en GitHub y en Replit. Deja KONG_TECH_TEAM_MESSAGES_ENABLED encendido en un solo lado.",
  OWNER_NOT_SHARED: "GitHub y Replit tienen dueños distintos (DEFAULT_USER_ID); cada uno mandaría su propio informe.",
  DATABASE_NOT_SHARED: "GitHub trabajó hace poco, pero no dejó rastro en la base de datos de esta app: son dos bases distintas (DATABASE_URL).",
  DATABASE_NOT_PROVEN: "No pude comprobar que GitHub y esta app usen la misma base de datos. Lo intento otra vez en la próxima vuelta.",
};

export async function signKongRunner(store: RepairStore, input: { by: string; owner: string; env: Env; now: number }): Promise<void> {
  await store.transact(KONG_RUNNERS_ROW, async raw => { const row = parse(raw); row.runners[input.by] = { at: input.now, owner: kongOwnerMark(input.owner), messages: input.env.KONG_TECH_TEAM_MESSAGES_ENABLED === "true" }; return JSON.stringify(rowSchema.parse(row)); });
}

export type KongRunnerSigns = { /** Last sign that GitHub's office job left in this same database, or null. */ heartbeat: () => Promise<number | null>;
  /** Last time that job finished well, as GitHub tells it; null = it never did. Throws when it cannot be known. */ githubRun: () => Promise<number | null> };
/** Empty = this app may do the round. */
export async function kongRunnersProblem(store: RepairStore, input: { owner: string; env: Env; now: number } & KongRunnerSigns): Promise<KongRefusal[]> {
  const { now } = input, mine = kongOwnerMark(input.owner), row = parse(await store.read(KONG_RUNNERS_ROW)), fresh = (at: number | null) => at !== null && now - at < KONG_RUNNER_FRESH_MS, problem = (code: KongRefusal["code"]) => [{ code, text: TEXT[code] }];
  const github = row.runners.github && fresh(row.runners.github.at) ? row.runners.github : null;
  if (github && github.owner !== mine) return problem("OWNER_NOT_SHARED");
  if (github?.messages && input.env.KONG_TECH_TEAM_MESSAGES_ENABLED === "true") return problem("MESSAGES_ON_IN_BOTH");
  // The office job signs its presence in the same database, whatever its own switches say.
  const shared = !!github || fresh(await input.heartbeat().catch(() => null));
  if (shared) { if (now - (row.proven[mine] ?? 0) > KONG_RUNNER_FRESH_MS / 2) await store.transact(KONG_RUNNERS_ROW, async raw => { const next = parse(raw); next.proven[mine] = now; return JSON.stringify(next); }); return []; }
  let run: number | null;
  // Without an answer from GitHub, what was already proven in this database is enough: the watch does not stop because of GitHub.
  try { run = await input.githubRun(); } catch { return row.proven[mine] ? [] : problem("DATABASE_NOT_PROVEN"); }
  return fresh(run) ? problem("DATABASE_NOT_SHARED") : [];
}

export const configuredKongSigns = (request: typeof fetch = fetch): KongRunnerSigns => ({
  heartbeat: async () => { const seen = await (await import("./office-cloud-store")).officeCloudStore.getHeartbeat(); return seen?.workerId.startsWith("office-cloud-") ? Date.parse(seen.lastSeenAt) : null; },
  githubRun: async () => {
    // Public repository, public answer: no credential is needed or sent.
    const response = await request("https://api.github.com/repos/robertmanzanillag-jpg/blackops-reminder/actions/workflows/office-worker-cloud.yml/runs?status=success&per_page=1", { method: "GET", redirect: "error", signal: AbortSignal.timeout(10_000), headers: { Accept: "application/vnd.github+json" } });
    if (!response.ok) throw Error("GITHUB_READ_FAILED"); const runs = (await response.json())?.workflow_runs; if (!Array.isArray(runs)) throw Error("GITHUB_READ_INVALID");
    if (!runs.length) return null; const at = Date.parse(runs[0].updated_at); if (!Number.isFinite(at)) throw Error("GITHUB_READ_INVALID"); return at;
  } });
