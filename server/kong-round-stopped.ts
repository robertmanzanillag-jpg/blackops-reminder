// This app was put in charge of the messages, and something stops its rounds: a setting that is missing, another owner, another
// database. GitHub's job goes on measuring with its messages off, so without this nobody would be told anything. Said once for
// each cause, when it is still there ten minutes later. After it was solved it is news again, but never twice in a day: a cause
// that comes and goes (GitHub's job is often late) would fill the phone. The panel always shows it.
import { createHash } from "node:crypto";
import { z } from "zod";
import type { RepairStore } from "./kong-repair-bridge";

type Env = Readonly<Record<string, string | undefined>>;
export type KongStop = { code: string; text: string };
export const KONG_STOPPED_WAIT_MS = 10 * 60_000, KONG_STOPPED_AGAIN_MS = 24 * 3_600_000;
export const kongStoppedNamespace = (owner: string) => JSON.stringify(["kong-tech-stopped-v1", owner]);
const rowSchema = z.object({ version: z.literal(1), cause: z.string().max(600), since: z.number(), told: z.boolean(),
  /** When each cause was last told. */ said: z.record(z.number()).default({}) }).strict();
const TEXT: Record<string, string> = { github_not_connected: "Replit no tiene acceso de lectura al código de KONG en GitHub." };
export const kongStopMissing = (names: readonly string[]): KongStop[] => names.length ? [{ code: `MISSING:${[...names].sort().join()}`, text: `Falta en los ajustes de Replit: ${names.join(", ")}.` }] : [];
export const kongStopResult = (result: string): KongStop[] => TEXT[result] ? [{ code: result, text: TEXT[result] }] : [];
export const kongStoppedText = (stops: readonly KongStop[]) => `KONG · El equipo técnico está parado en Replit\n${stops.map(item => item.text).join("\n")}\n${stops.some(item => item.code === "MESSAGES_ON_IN_BOTH") ? "Mientras tanto los mensajes los manda GitHub." : "Mientras tanto no te llegan sus avisos ni el informe de las 10."}`;

/** No causes = everything is fine again. Marked before it is sent, and taken back only when it certainly did not leave. */
export async function tellKongStopped(deps: { owner: string; store: RepairStore; env: Env; now: number; deliver: (message: string, tag: string) => Promise<boolean> }, stops: readonly KongStop[]): Promise<boolean> {
  const key = kongStoppedNamespace(deps.owner), cause = stops.map(item => item.code).sort().join(" ").slice(0, 600); let send = false;
  const before = await deps.store.read(key); if (!stops.length && (!before || !rowSchema.parse(JSON.parse(before)).cause)) return false;
  await deps.store.transact(key, async raw => {
    const old = raw ? rowSchema.parse(JSON.parse(raw)) : null, said = Object.fromEntries(Object.entries(old?.said ?? {}).filter(([, at]) => deps.now - at < KONG_STOPPED_AGAIN_MS));
    const row = { ...(old && old.cause === cause ? old : { version: 1 as const, cause, since: deps.now, told: false }), said };
    send = !!cause && !row.told && said[cause] === undefined && deps.env.KONG_TECH_TEAM_MESSAGES_ENABLED === "true" && deps.now - row.since >= KONG_STOPPED_WAIT_MS;
    return JSON.stringify(send ? { ...row, told: true, said: { ...said, [cause]: deps.now } } : row);
  });
  if (!send) return false;
  try { if (await deps.deliver(kongStoppedText(stops), createHash("sha256").update(`parado:${cause}`).digest("hex").slice(0, 32))) return true; } catch { return true; /* unknown is never repeated */ }
  // Only its own mark: meanwhile another process may have told another cause.
  await deps.store.transact(key, async raw => { const { said, ...row } = rowSchema.parse(JSON.parse(raw!)); delete said[cause]; return JSON.stringify({ ...row, said, told: row.cause === cause ? false : row.told }); }); return false;
}
/** The real wiring. It never throws: telling is less important than what it tells about. */
export async function tellConfiguredKongStopped(env: Env, stops: readonly KongStop[]): Promise<void> {
  try {
    const [{ getCouncilStore }, { getSystemUserId }] = await Promise.all([import("./agent-council-store"), import("./user-context")]), owner = getSystemUserId();
    await tellKongStopped({ owner, store: await getCouncilStore(), env, now: Date.now(), deliver: async (message, tag) => (await import("./kong-repair-release")).ownerDelivery(owner, message, tag, "KONG · Equipo técnico") }, stops);
  } catch { console.warn("KONG technical team: the notice could not be written"); }
}
