import type { Express } from "express";
import { readFile } from "node:fs/promises";
import { getAuthenticatedCurrentUserId, getSystemUserId } from "./user-context";
import { resolveAiModel } from "../shared/ai-model-policy";
import { configuredSoftwareFactoryStore } from "./software-factory-store-provider";
import { readFactoryOrderProposals, readFactoryRecoveredBuild } from "./software-factory-order-evidence";
import { summarizeOwnerOrderAdmission } from "./software-factory-company";
import { selfHealOfficeView } from "./office-self-heal";
import { admissionsToday, apiReadinessLabel, deriveFactoryAgents, orderShortLabel, ORDER_REASON_LABEL, type FactoryAgentsView, type FactoryAgentOrder, type FactoryAgentRow } from "../shared/software-factory-agents";
import { applyFactoryOperatorActivationWindow, FACTORY_OPERATOR_LEGACY_ORDER_ID } from "./software-factory-asistente-operator";
import { getSoftwareFactoryOperatorRuntimeStatus, type SoftwareFactoryOperatorRuntimeStatus } from "./software-factory-asistente-runtime";

type Store = Pick<typeof configuredSoftwareFactoryStore, "status" | "list" | "projects"> & Partial<Pick<typeof configuredSoftwareFactoryStore, "apiBudgetStatus" | "getCompletedJob">>;

/** Its real state, from its last stored round (server/scouts-kong.ts). Never makes one. */
async function readScoutRows(): Promise<FactoryAgentRow[]> { if (process.env.SCOUTS_KONG_ENABLED !== "true") return []; const { configuredScoutRows } = await import("./scouts-kong"); return configuredScoutRows(); }

async function readAutoAdmit(): Promise<{ enabled: boolean; since?: string; mappedIds?: string[]; historicalOrderIds?: string[]; maxPerDay: number | null } | undefined> {
  const path = process.env.SOFTWARE_FACTORY_OPERATOR_CONFIG?.trim();
  const inline = process.env.SOFTWARE_FACTORY_OPERATOR_CONFIG_JSON?.trim();
  try {
    let raw: any;
    if (inline) raw = JSON.parse(inline);
    else if (path) raw = JSON.parse(await readFile(path, "utf8"));
    else if (process.env.SOFTWARE_FACTORY_ENABLED === "true") {
      const owner = process.env.SOFTWARE_FACTORY_OWNER_ID?.trim() || process.env.DEFAULT_USER_ID?.trim();
      const since = process.env.SOFTWARE_FACTORY_AUTOSTART_SINCE?.trim();
      if (!owner || !since) return undefined;
      raw = await import("./software-factory-asistente-operator").then(({ buildDefaultAsistenteOperatorConfig }) => buildDefaultAsistenteOperatorConfig(owner, since));
    } else return undefined;
    const policy = applyFactoryOperatorActivationWindow(raw, process.env);
    return { enabled: policy.autoAdmit?.enabled === true, since: policy.autoAdmit?.since,
      mappedIds: policy.orders.map(o => o.id),
      historicalOrderIds: (policy.autoAdmit?.historicalOrderIds ?? []).filter(id => id === FACTORY_OPERATOR_LEGACY_ORDER_ID),
      maxPerDay: Number.isSafeInteger(policy.autoAdmit?.maxPerDay) ? policy.autoAdmit!.maxPerDay! : null };
  } catch { return undefined; }
}

/** Read-only owner board: every factory agent with a status derived from persisted state. No AI calls. */
export function registerSoftwareFactoryAgentsRoutes(app: Express, options: { /** The team "Scouts KONG"; empty while it is off. */ readScouts?: () => Promise<FactoryAgentRow[]>; store?: Store; readCouncil?: (owner: string) => Promise<any>; readConfig?: typeof readAutoAdmit; now?: () => Date; readCooldownRaw?: (owner: string) => Promise<string | null>; readOperatorStatus?: () => SoftwareFactoryOperatorRuntimeStatus; redes?: () => Promise<FactoryAgentRow> } = {}) {
  const store = options.store ?? configuredSoftwareFactoryStore;
  const now = options.now ?? (() => new Date());
  const readCouncil = options.readCouncil ?? (async (owner: string) => {
    const { getCouncilStore } = await import("./agent-council-store");
    return (await getCouncilStore()).readFactoryBoard(owner);
  });
  const redes = options.redes ?? (async () => (await import("./kong-social-runtime")).configuredKongTeamCard());
  const readConfig = options.readConfig ?? readAutoAdmit;
  const readOperatorStatus = options.readOperatorStatus ?? getSoftwareFactoryOperatorRuntimeStatus;
  app.get("/api/software-factory/agents", async (req, res) => {
    res.set("Cache-Control", "no-store");
    const owner = getAuthenticatedCurrentUserId(req);
    if (!owner) return res.status(401).json({ error: "Inicia sesión para consultar la fábrica." });
    if (owner !== getSystemUserId()) return res.status(403).json({ error: "La fábrica pertenece al propietario configurado." });
    try {
      const at = now();
      const [state, jobs, projects] = await Promise.all([store.status(owner), store.list(owner), store.projects(owner)]);
      const [council, config, api] = await Promise.all([
        readCouncil(owner).catch(() => undefined), readConfig().catch(() => undefined),
        store.apiBudgetStatus ? store.apiBudgetStatus(owner).catch(() => undefined) : Promise.resolve(undefined)]);
      const { readProviderCooldowns, describeActiveProvider, AI_PROVIDER_COOLDOWN_OWNER } = await import("./ai-provider-credit-cooldown");
      const readRaw = options.readCooldownRaw ?? (async (key: string) => (await (await import("./agent-council-store")).getCouncilStore()).read(key));
      const cooldowns = await readProviderCooldowns({ read: () => readRaw(AI_PROVIDER_COOLDOWN_OWNER) }, at);
      // The web process may not hold the factory's Anthropic key: "configured" means the key or the flag is visible here.
      const claudeVisible = !!process.env.ANTHROPIC_API_KEY?.trim() || process.env.FACTORY_ANTHROPIC_FALLBACK_ENABLED?.trim().toLowerCase() === "true";
      const provider = { readable: cooldowns.readable, ...describeActiveProvider({ active: cooldowns.active, openAiConfigured: true, anthropicConfigured: claudeVisible }) };
      const orders: FactoryAgentOrder[] | undefined = Array.isArray(council?.company?.orders) ? council.company.orders : undefined;
      const summary = summarizeOwnerOrderAdmission(orders as any, config, at);
      const proposals = store.getCompletedJob ? await readFactoryOrderProposals({ owner, jobs, projects, getCompletedJob: (k, id) => store.getCompletedJob!(k, id), getRecoveredBuild: options.store ? undefined : readFactoryRecoveredBuild, now: at.getTime() }).catch(() => ({ proposals: [] })) : { proposals: [] };
      const orderText = new Map((orders ?? []).map(o => [o.id, o.text]));
      const usedCents = state.fixedCents + state.spentCents + state.reservedCents;
      const apiAny = api as { reason?: unknown; paidAdmissionReady?: unknown; remainingMicroUsd?: unknown } | undefined;
      const view: FactoryAgentsView = {
        checkedAt: at.toISOString(), paused: state.paused,
        operator: readOperatorStatus(),
        api: { ...apiReadinessLabel(apiAny?.reason, apiAny?.paidAdmissionReady), remainingMicroUsd: typeof apiAny?.remainingMicroUsd === "number" ? apiAny.remainingMicroUsd : null },
        provider,
        models: { openai: resolveAiModel({ provider: "openai", task: "code_build", env: process.env }).model, anthropic: resolveAiModel({ provider: "anthropic", task: "code_build", env: process.env }).model },
        budget: { month: state.month, limitCents: state.limitCents, usedCents, remainingCents: Math.max(0, state.limitCents - usedCents), configured: state.configured },
        admissions: { today: admissionsToday(jobs, at.getTime()), cap: config?.maxPerDay ?? null },
        openOrders: summary.ordersReadable ? { readable: true, total: summary.openOwnerOrders, reasons: Object.entries(summary.reasons).sort((a, b) => b[1] - a[1]).map(([code, count]) => ({ code, label: ORDER_REASON_LABEL[code] ?? code, count })) } : { readable: false, total: 0, reasons: [] },
        pullRequests: proposals.proposals.slice().sort((a, b) => Date.parse(b.completedAt) - Date.parse(a.completedAt)).slice(0, 5)
          .filter(p => /^https:\/\/github\.com\//.test(p.prUrl)).map(p => ({ url: p.prUrl, orderLabel: orderShortLabel(orderText.get(p.orderId)), completedAt: p.completedAt })),
        agents: [...deriveFactoryAgents({ jobs, orders, now: at.getTime(), selfHeal: selfHealOfficeView(council?.officeExecution?.selfHeal, council?.officeExecution?.roleWork, at.getTime(), process.env.OFFICE_SELF_HEAL_ENABLED === "true" || council?.officeExecution?.selfHeal !== undefined) }), ...await (options.readScouts ?? (options.store ? async () => [] : readScoutRows))().catch(() => []), await redes()],
        jobsListComplete: jobs.length < 100,
      };
      res.json(view);
    } catch { res.status(503).json({ error: "No se pudo leer el registro persistente de la fábrica. No se confirma actividad." }); }
  });
}
