import type { Express, Request } from "express";
import { KONG_TECH_ONLY_MIAMI, kongTechOutside, kongTechView, parseKongTechState, type KongTechState } from "@shared/kong-tech-team";
import { parseKongWatchState } from "@shared/kong-watch-alerts";
import { kongWatchView } from "@shared/kong-watch-view";
import { kongSignalsNamespace, kongSignalsView } from "@shared/kong-watch-signals";
import { kongAreasView, parseKongAreasState } from "@shared/kong-watch-areas";
import { kongAreasNamespace, kongWatchAreas } from "./kong-watch-areas";
import { kongWatchSignals, parseKongSignalsState } from "./kong-watch-signals";
import { kongTechWebEnabled } from "./kong-tech-team-web";
import { getAuthenticatedCurrentUserId, getSystemUserId } from "./user-context";

/** The last message was not taken by any channel. */
export const KONG_NO_CHANNEL = "El último mensaje no pudo salir: Telegram no lo aceptó o no está conectado. Revisa TELEGRAM_BOT_TOKEN en Replit. Se intenta otra vez cada hora.";
/** Owner-only, read-only. Off in this server = `enabled: false`, nothing is read and the office neither shows nor polls it. */
export function registerKongTechTeamRoutes(app: Express, options: { read?: () => Promise<string | null>; owner?: (req: Request) => boolean; now?: () => number; enabled?: () => boolean; watch?: () => Promise<string | null>; watchEnabled?: () => boolean; signals?: () => Promise<string | null>; signalsEnabled?: () => boolean; areas?: () => Promise<string | null>; areasEnabled?: () => boolean; /** Names of what GitHub's job watches differently, while this app does rounds. */ differs?: () => Promise<string[]>; /** Why this app is not doing its part. */ stopped?: () => Promise<string[]> } = {}) {
  const owner = options.owner || ((req: Request) => { const id = getAuthenticatedCurrentUserId(req); return !!id && id === getSystemUserId(); });
  const read = options.read || (async () => (await (await import("./agent-council-store")).getCouncilStore()).read((await import("./kong-tech-team")).kongTechNamespace(getSystemUserId())));
  const watch = options.watch || (async () => (await (await import("./agent-council-store")).getCouncilStore()).read((await import("./kong-watch-v2")).kongWatchNamespace(getSystemUserId())));
  // `null` = off or never ran; `"unreadable"` = on, but its state could not be read. The first watch is shown either way.
  const second = async () => { if (!(options.watchEnabled || (() => process.env.KONG_TECH_WATCH_V2 === "true"))()) return null; try { return kongWatchView(parseKongWatchState(await watch()), (options.now || Date.now)()); } catch { return "unreadable" as const; } };
  const signals = options.signals || (async () => (await (await import("./agent-council-store")).getCouncilStore()).read(kongSignalsNamespace(getSystemUserId())));
  const told = async () => { if (!(options.signalsEnabled || (() => kongWatchSignals(process.env)))()) return {}; try { return { signals: kongSignalsView(parseKongSignalsState(await signals()), (options.now || Date.now)()) }; } catch { return { signals: "unreadable" as const }; } };
  const areasOn = options.areasEnabled || (() => kongWatchAreas(process.env)), areas = options.areas || (async () => (await (await import("./agent-council-store")).getCouncilStore()).read(kongAreasNamespace(getSystemUserId())));
  const cities = async () => { if (!areasOn()) return {}; try { return { areas: kongAreasView(parseKongAreasState(await areas()), (options.now || Date.now)()) }; } catch { return { areas: "unreadable" as const }; } };
  const differs = async () => { try { const names = await (options.differs || (async () => kongTechWebEnabled() ? (await (await import("./kong-round")).readKongRound(await (await import("./agent-council-store")).getCouncilStore(), getSystemUserId(), process.env)).differs : []))(); return names.length ? { differs: names } : {}; } catch { return {}; } };
  // Only the published app, which is the one in charge. A message that could not leave cannot be told by another message: it is said here.
  const stopped = async (state: KongTechState) => { const messages = kongTechWebEnabled() && process.env.KONG_TECH_TEAM_MESSAGES_ENABLED === "true" && state.messages.at(-1)?.state === "unavailable" ? [KONG_NO_CHANNEL] : [];
    try { const texts = await (options.stopped || (async () => { if (!kongTechWebEnabled()) return []; const missing = (await import("./kong-round-routes")).kongRoundMissing(process.env); if (missing.length) return (await import("./kong-round-stopped")).kongStopMissing(missing).map(item => item.text); return (await (await import("./kong-round")).kongProblems()).map(item => item.text); }))(); return [...texts, ...messages]; } catch { return messages; } };
  app.get("/api/kong-tech-team", async (req, res) => {
    res.set("Cache-Control", "no-store");
    if (!owner(req)) return res.status(403).json({ code: "KONG_TECH_OWNER_REQUIRED" });
    if (!(options.enabled || (() => process.env.KONG_TECH_TEAM_ENABLED === "true"))()) return res.json({ enabled: false, view: null });
    try { const state = parseKongTechState(await read()), view = kongTechView(state, (options.now || Date.now)()), why = await stopped(state);
      const own: { signals?: Awaited<ReturnType<typeof told>>["signals"] } = await told(), all: { areas?: Awaited<ReturnType<typeof cities>>["areas"] } = await cities();
      // Only what was really measured leaves the list of what is not.
      const money = own.signals && own.signals !== "unreadable" ? own.signals.rows.find(row => row.id === "money")?.text ?? "no medido" : "no medido";
      const outside = kongTechOutside({ payments: money === "no medido" ? null : money.includes("no medido") ? "some" : "all", cities: !!all.areas && all.areas !== "unreadable" && all.areas.cities > 0 });
      if (view) view.notMeasured = view.notMeasured.map(text => text === KONG_TECH_ONLY_MIAMI ? outside : text);
      return res.json({ enabled: true, view, watch: await second(), ...own, ...all, ...await differs(), ...(why.length ? { stopped: why } : {}) }); }
    catch { return res.status(503).json({ code: "KONG_TECH_UNAVAILABLE" }); }
  });
}
