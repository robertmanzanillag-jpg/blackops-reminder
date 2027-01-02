// What the office's clock starts for "Scouts KONG" (server/kong-round-routes.ts): first, what he already tapped and did not undo leaves,
// in case this server slept or was restarted in those ten seconds; then the day's own piece of work, which cannot send anything.
// Switched off it only deletes what is older than 30 or 90 days, once a day, if there is anything.
import { configuredScouts, runScoutsKong, scoutsEnabled } from "./scouts-kong";
import { refreshScoutAgenda } from "./scouts-kong-nights";
import { configuredScoutPosts, releaseScoutSends } from "./scouts-kong-send";

let cleaned = 0;
/** Never throws: nothing of this may reach KONG's round. Null = nothing to say. */
export async function runConfiguredScouts(env: NodeJS.ProcessEnv = process.env, parts: { purge?: () => Promise<number>; now?: () => number } = {}): Promise<Record<string, unknown> | null> {
  if (!scoutsEnabled(env)) {
    const at = (parts.now ?? Date.now)(); if (at - cleaned < 24 * 3_600_000) return null; cleaned = at;
    try { const gone = await (parts.purge ?? (async () => { const [{ getScoutStore }, { getSystemUserId }] = await Promise.all([import("./scouts-kong-store"), import("./user-context")]); return (await getScoutStore()).purgeWhileOff(getSystemUserId(), Date.now()); }))(); return gone ? { scouts: "disabled", deleted: gone } : null; } catch { cleaned = 0; return { scouts: "purge_failed" }; }
  }
  try { const deps = await configuredScouts(env); /* the office's machine works only while this is recent */ await deps.store.markWeb(deps.owner, deps.now()).catch(() => undefined); /* what waits may offer a guestlist: first, which ones are open at this moment */ if (deps.kong) await refreshScoutAgenda(deps.store, deps.owner, deps.kong, deps.now, true).catch(() => undefined); let released: number | "failed" = 0; try { released = await releaseScoutSends({ owner: deps.owner, store: deps.store, env, now: deps.now, posts: configuredScoutPosts(env) }); } catch { released = "failed"; } return { ...await runScoutsKong(deps), released }; } catch { return { scouts: "failed" }; }
}
