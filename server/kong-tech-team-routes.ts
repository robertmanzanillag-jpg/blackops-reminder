import type { Express, Request } from "express";
import { kongTechView, parseKongTechState } from "@shared/kong-tech-team";
import { getAuthenticatedCurrentUserId, getSystemUserId } from "./user-context";

/** Owner-only, read-only. Off in this server = `enabled: false`, nothing is read and the office neither shows nor polls it. */
export function registerKongTechTeamRoutes(app: Express, options: { read?: () => Promise<string | null>; owner?: (req: Request) => boolean; now?: () => number; enabled?: () => boolean } = {}) {
  const owner = options.owner || ((req: Request) => { const id = getAuthenticatedCurrentUserId(req); return !!id && id === getSystemUserId(); });
  const read = options.read || (async () => (await (await import("./agent-council-store")).getCouncilStore()).read((await import("./kong-tech-team")).kongTechNamespace(getSystemUserId())));
  app.get("/api/kong-tech-team", async (req, res) => {
    res.set("Cache-Control", "no-store");
    if (!owner(req)) return res.status(403).json({ code: "KONG_TECH_OWNER_REQUIRED" });
    if (!(options.enabled || (() => process.env.KONG_TECH_TEAM_ENABLED === "true"))()) return res.json({ enabled: false, view: null });
    try { return res.json({ enabled: true, view: kongTechView(parseKongTechState(await read()), (options.now || Date.now)()) }); }
    catch { return res.status(503).json({ code: "KONG_TECH_UNAVAILABLE" }); }
  });
}
