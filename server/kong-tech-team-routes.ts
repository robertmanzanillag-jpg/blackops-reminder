import type { Express, Request } from "express";
import { kongTechView, parseKongTechState } from "@shared/kong-tech-team";
import { getAuthenticatedCurrentUserId, getSystemUserId } from "./user-context";

/** Owner-only, read-only. `view: null` = the watcher has never run, so the office shows nothing. */
export function registerKongTechTeamRoutes(app: Express, options: { read?: () => Promise<string | null>; owner?: (req: Request) => boolean; now?: () => number } = {}) {
  const owner = options.owner || ((req: Request) => { const id = getAuthenticatedCurrentUserId(req); return !!id && id === getSystemUserId(); });
  const read = options.read || (async () => (await (await import("./agent-council-store")).getCouncilStore()).read((await import("./kong-tech-team")).kongTechNamespace(getSystemUserId())));
  app.get("/api/kong-tech-team", async (req, res) => {
    res.set("Cache-Control", "no-store");
    if (!owner(req)) return res.status(403).json({ code: "KONG_TECH_OWNER_REQUIRED" });
    try { return res.json({ view: kongTechView(parseKongTechState(await read()), (options.now || Date.now)()) }); }
    catch { return res.status(503).json({ code: "KONG_TECH_UNAVAILABLE" }); }
  });
}
