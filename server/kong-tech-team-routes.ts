import type { Express, Request } from "express";
import { kongTechView, parseKongTechState } from "@shared/kong-tech-team";
import { parseKongWatchState } from "@shared/kong-watch-alerts";
import { kongWatchView } from "@shared/kong-watch-view";
import { getAuthenticatedCurrentUserId, getSystemUserId } from "./user-context";
import { startConfiguredKongTechTeam } from "./kong-tech-team-web";

/** Owner-only, read-only. Off in this server = `enabled: false`, nothing is read and the office neither shows nor polls it. */
export function registerKongTechTeamRoutes(app: Express, options: { read?: () => Promise<string | null>; owner?: (req: Request) => boolean; now?: () => number; enabled?: () => boolean; watch?: () => Promise<string | null>; watchEnabled?: () => boolean } = {}) {
  const owner = options.owner || ((req: Request) => { const id = getAuthenticatedCurrentUserId(req); return !!id && id === getSystemUserId(); });
  // Off unless this is the published app with KONG_TECH_TEAM_WEB_ENABLED; the page itself stays read-only.
  if (!options.read) startConfiguredKongTechTeam();
  const read = options.read || (async () => (await (await import("./agent-council-store")).getCouncilStore()).read((await import("./kong-tech-team")).kongTechNamespace(getSystemUserId())));
  const watch = options.watch || (async () => (await (await import("./agent-council-store")).getCouncilStore()).read((await import("./kong-watch-v2")).kongWatchNamespace(getSystemUserId())));
  // `null` = off or never ran; `"unreadable"` = on, but its state could not be read. The first watch is shown either way.
  const second = async () => { if (!(options.watchEnabled || (() => process.env.KONG_TECH_WATCH_V2 === "true"))()) return null; try { return kongWatchView(parseKongWatchState(await watch()), (options.now || Date.now)()); } catch { return "unreadable" as const; } };
  app.get("/api/kong-tech-team", async (req, res) => {
    res.set("Cache-Control", "no-store");
    if (!owner(req)) return res.status(403).json({ code: "KONG_TECH_OWNER_REQUIRED" });
    if (!(options.enabled || (() => process.env.KONG_TECH_TEAM_ENABLED === "true"))()) return res.json({ enabled: false, view: null });
    try { return res.json({ enabled: true, view: kongTechView(parseKongTechState(await read()), (options.now || Date.now)()), watch: await second() }); }
    catch { return res.status(503).json({ code: "KONG_TECH_UNAVAILABLE" }); }
  });
}
