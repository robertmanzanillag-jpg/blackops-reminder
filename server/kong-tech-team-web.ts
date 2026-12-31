// The timer of the KONG technical team inside the published web app (Replit), from pull request 678. It helps while the app is
// awake; it does not wake it. What it runs is the shared round (server/kong-round.ts), the same as the call that does wake it.
import { createRepairPullLoop } from "./kong-repair-pull";

type Env = Readonly<Record<string, string | undefined>>;
/** Only the published app: the editor's copy has its own database, so its claims would not be shared. */
export const kongTechWebEnabled = (env: Env = process.env) => env.REPLIT_DEPLOYMENT === "1" && env.KONG_TECH_TEAM_WEB_ENABLED === "true" && env.KONG_TECH_TEAM_ENABLED === "true";

let stopLoop: (() => void) | undefined;
export function startConfiguredKongTechTeam(env: Env, run: () => Promise<unknown>): boolean {
  if (stopLoop || !kongTechWebEnabled(env)) return false;
  stopLoop = createRepairPullLoop({ enabled: true, run: () => run().catch(() => { console.warn("KONG technical team: round not finished"); }),
    setInterval: (tick, ms) => { const timer = setInterval(tick, ms); timer.unref(); return timer; }, clearInterval: id => clearInterval(id as ReturnType<typeof setInterval>) });
  process.once("SIGTERM", stopLoop); process.once("SIGINT", stopLoop);
  return true;
}
export function stopConfiguredKongTechTeam() { stopLoop?.(); stopLoop = undefined; }
