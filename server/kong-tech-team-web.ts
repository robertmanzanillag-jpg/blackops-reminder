// The KONG technical team's round inside the published web app (Replit). Same round, same rows and same claims as
// script/kong-tech-team.ts, so the web and the cloud office job share one history and never repeat a message.
// This app only runs while somebody keeps it awake: this loop uses that time, it does not create it.
import { configuredKongTechTeam, runKongTechTeam, type KongTechDeps } from "./kong-tech-team";
import { createRepairPullLoop, pullConfiguredRepairSources } from "./kong-repair-pull";

type Env = Readonly<Record<string, string | undefined>>;
/** Longer than any healthy round. Past it, the machine was paused in the middle. */
export const KONG_TECH_WEB_STALE_MS = 5 * 60_000;

/** Only the published app: the editor's copy has its own database, so its claims would not be shared. */
export const kongTechWebEnabled = (env: Env = process.env) => env.REPLIT_DEPLOYMENT === "1" && env.KONG_TECH_TEAM_WEB_ENABLED === "true" && env.KONG_TECH_TEAM_ENABLED === "true";

/** A paused machine must not record its own pause as a KONG failure, nor send what it wrote before the pause. */
export function guardKongTechRound(deps: KongTechDeps): KongTechDeps {
  const started = deps.now(), stale = () => deps.now() - started > KONG_TECH_WEB_STALE_MS, { deliver } = deps;
  return { ...deps,
    watch: async () => { const pass = await deps.watch(); if (stale()) throw Error("KONG_TECH_WEB_PAUSED"); return pass; },
    // `false` = not sent for certain: the next round after an hour tries again.
    ...(deliver ? { deliver: async (message: string, tag: string) => stale() ? false : deliver(message, tag) } : {}) };
}

async function webRound() {
  // First, so the round sees a fresh reading. It joins the web's own reading if there is one.
  await pullConfiguredRepairSources().catch(() => undefined);
  let token = process.env.KONG_FACTORY_GITHUB_TOKEN?.trim();
  // Replit's GitHub connection, the one the handoff already uses. Without it the report says "no medido".
  if (!token) try { token = ((await (await (await import("./github-client")).getGitHubClient()).auth()) as { token?: string }).token; } catch { /* not connected */ }
  const result = await runKongTechTeam(guardKongTechRound(await configuredKongTechTeam({ ...process.env, ...(token ? { KONG_FACTORY_GITHUB_TOKEN: token } : {}) })));
  const { state, ...counts } = result;
  if (state !== "not_due" || ("messagesSent" in result && result.messagesSent)) console.log(JSON.stringify({ kongTech: state, ...counts }));
}

let stopLoop: (() => void) | undefined;
export function startConfiguredKongTechTeam(env: Env = process.env, run: () => Promise<unknown> = webRound): boolean {
  if (stopLoop || !kongTechWebEnabled(env)) return false;
  stopLoop = createRepairPullLoop({ enabled: true, run: () => run().catch(() => { console.warn("KONG technical team: round not finished"); }),
    setInterval: (tick, ms) => { const timer = setInterval(tick, ms); timer.unref(); return timer; }, clearInterval: id => clearInterval(id as ReturnType<typeof setInterval>) });
  process.once("SIGTERM", stopLoop); process.once("SIGINT", stopLoop);
  return true;
}
export function stopConfiguredKongTechTeam() { stopLoop?.(); stopLoop = undefined; }
