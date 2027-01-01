// "Redes KONG" with the real pieces of this server: its database, the Social Hub and the clock. Loaded only when somebody asks.
import type { FactoryAgentRow } from "@shared/software-factory-agents";
import type { CeoAlertGateDeps, CeoAlertGateResult } from "./ceo-alert-gate";
import { kongMayGo, kongSocialEnabled, kongTeamCard, visitKongSocial, type KongDeps } from "./kong-social";

let made: Promise<KongDeps> | null = null;
export function configuredKongSocial(env: NodeJS.ProcessEnv = process.env): Promise<KongDeps> {
  return made ??= (async () => {
    const [{ createKongStore }, { createCouncilPool }, { getSystemUserId }, { getSocialHub, socialHubReady }, { kvFlushOrThrow, kvRefresh }, { loadTokens, tokenStoreStatus }, { postgresMediaStore }, { kongRenderer, kongRendererLacks }] = await Promise.all([import("./kong-social-store"), import("./agent-council-store"), import("./user-context"), import("./social-hub/routes"), import("./social-hub/persist"), import("./social-hub/oauth"), import("./social-hub/media"), import("./kong-social-render")]);
    const owner = getSystemUserId();
    return { owner, env, store: createKongStore(await createCouncilPool("redes-kong") as never, owner), now: Date.now, request: fetch, media: postgresMediaStore(), render: kongRenderer, lacks: kongRendererLacks, publish: () => getSocialHub().runDue(), tell: (causes: string[]) => tellKongOwner(owner, causes, env),
      hub: { ready: socialHubReady, refresh: async () => { await kvRefresh("state"); await kvRefresh("tokens"); }, flush: kvFlushOrThrow, hub: getSocialHub, accounts: () => { const rows = loadTokens().map(({ network, accountId, label, connectedAt }) => ({ network, accountId, label, connectedAt })); return { rows, problem: tokenStoreStatus().readError }; } } };
  })().catch(error => { made = null; throw error; });
}
/** Through the door that already writes to the owner: one message for a problem, no repeats, and one more when it is over. */
export async function tellKongOwner(owner: string, causes: string[], env: NodeJS.ProcessEnv = process.env, open?: () => Promise<CeoAlertGateDeps | null>): Promise<CeoAlertGateResult | null> {
  const gate = await import("./ceo-alert-gate"), deps = await (open ?? (() => gate.defaultCeoAlertGateDeps(owner, env)))(); if (!deps) return null;
  return gate.runCeoAlertGate({ scope: ["redes-kong"], problems: causes.length ? [{ key: "parado", source: "redes-kong", kind: "owner", title: `Las redes de KONG se pararon. ${causes.join(" ")}`, ownerAction: "abre Redes KONG en la oficina y mira qué falta. El equipo lo sigue intentando solo." }] : [] }, deps);
}
/** For the hub, right before it sends one of our pieces. With the team off, nothing of it goes out. */
export async function configuredKongGuard(hubId: string, env: NodeJS.ProcessEnv = process.env): Promise<string | null> { return kongSocialEnabled(env) ? kongMayGo(await configuredKongSocial(env), hubId) : "Redes KONG está apagado: lo que estaba en cola espera."; }
let running: Promise<Record<string, unknown>> | null = null;
/** Never throws: the clock that starts it has other work. One at a time in this server. */
export function runConfiguredKongSocial(env: NodeJS.ProcessEnv = process.env): Promise<Record<string, unknown>> {
  if (!kongSocialEnabled(env)) return Promise.resolve({ redesKong: "disabled" });
  return running ??= configuredKongSocial(env).then(visitKongSocial).catch(() => ({ redesKong: "failed" })).finally(() => { running = null; });
}
/** While this server is awake. When it sleeps, the office's clock wakes it (server/kong-round-routes.ts). */
export function startKongSocialTimer(env: NodeJS.ProcessEnv = process.env, everyMs = 5 * 60_000) { if (kongSocialEnabled(env)) setInterval(() => void runConfiguredKongSocial(env), everyMs).unref(); }
export async function configuredKongTeamCard(env: NodeJS.ProcessEnv = process.env): Promise<FactoryAgentRow> {
  const base: FactoryAgentRow = { id: "redes-kong", label: "Redes KONG", group: "redes", state: "en_espera", queued: 0, lastCompletedAt: null }; if (!kongSocialEnabled(env)) return { ...base, detail: "Apagado. Se enciende con KONG_SOCIAL_ENABLED." };
  try { return await kongTeamCard(await configuredKongSocial(env)); } catch { return { ...base, state: "bloqueado", blocked: { reason: "No pude leer su estado.", code: null, at: new Date().toISOString() } }; }
}
