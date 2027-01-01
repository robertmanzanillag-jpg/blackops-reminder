// What "Scouts KONG" may spend, and the only place where it spends. At most 2 USD a day, and only what the month leaves over once
// the office and the factory have what they need until it ends. Every call is set aside first in this team's own account, in the
// monthly authority (OpenAI's 150 USD) and in the shared credit ledger, the same as every other paid call of the office.
//
// Two rules, as with KONG's tests (server/kong-check-money.ts), keep one odd call from stopping everybody else: in the shared accounts
// it is never left "unknown" (without a clear answer it is charged whole), and it is never charged more than what was set aside there.
// What it really cost is kept in this team's own account. If that is more than what was set aside, the bound was wrong: the scouts,
// and only they, spend nothing else that day, and the report says why.
import type { CreditPacerLedgerState, PacerSnapshot } from "./credit-pacer";
import { safeFailureCode } from "./office-worker-once";
import type { createSharedOpenAiCreditLedger } from "./shared-openai-credit-ledger";
import { factoryTextActualMicroUsd, factoryTextMaximumMicroUsd } from "./factory-api-token-cost";
import { factoryResponseModelMatches, readOpenAiCacheUsage } from "./factory-api-cache-usage";
import type { FactoryApiPrice } from "./factory-api-invocation";
import { scoutDay, scoutSha } from "@shared/scouts-kong";
import { SCOUT_DAY_MS, type ScoutStore } from "./scouts-kong-store";

export const SCOUT_DAY_LIMIT_MICRO_USD = 2_000_000;
/** On top of the office's pace, so that a repair of KONG (0.25 USD at most each) always finds room. */
export const SCOUT_REPAIRS_KEEP_MICRO_USD = 5_000_000;
/** Until there are three whole days of this month or the last one to measure, most of the month is taken as needed. */
const UNKNOWN_PACE_SHARE = 0.8, PACE_DAYS = 7, PACE_MIN_DAYS = 3;
/** Web search: 10 USD per 1,000 calls, and what it reads is billed as input. https://developers.openai.com/api/docs/pricing (read 2027-01-01). */
export const SCOUT_SEARCH_MICRO_USD = 10_000;
/** https://developers.openai.com/api/docs/guides/tools-web-search (read 2027-01-01): the search context never passes 128k tokens. */
const SEARCH_CONTEXT_TOKENS = 128_000;
const utcDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const usd = (micro: number) => (Math.floor(micro / 10_000) / 100).toFixed(2);
export type ScoutBudget = { allowedMicroUsd: number; why: string };

/** The smaller of 2 USD and what is left over. `snapshot` null = it could not be read, and then nothing is spent. */
export function scoutBudget(input: { now: number; ownTodayMicroUsd: number; snapshot: PacerSnapshot | null; monthLeftMicroUsd: number | null; history?: Pick<CreditPacerLedgerState, "days">[]; ownByUtcDay?: Record<string, number> }): ScoutBudget {
  const { now, snapshot, ownTodayMicroUsd: own } = input, none = (why: string) => ({ allowedMicroUsd: 0, why });
  if (!snapshot || input.monthLeftMicroUsd === null) return none("no pude leer cuánto queda del mes, así que no gasto");
  if (snapshot.rows.some(row => row.status === "unknown")) return none("la oficina tiene un gasto sin confirmar y no se gasta nada hasta aclararlo");
  const date = new Date(now), ends = Math.min(Date.parse(snapshot.expiresAt), Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1)), today = utcDay(now);
  if (!(ends > now)) return none("el crédito del mes está vencido");
  const cost = (row: PacerSnapshot["rows"][number]) => row.status === "settled" ? row.actualMicroUsd ?? 0 : row.reservedMicroUsd, others: Record<string, number> = {}; let used = 0;
  for (const row of snapshot.rows) { used += cost(row); if (row.kind !== "scouts") others[row.createdAt.slice(0, 10)] = (others[row.createdAt.slice(0, 10)] ?? 0) + cost(row); }
  const start = Date.parse(`${today}T00:00:00Z`), opened = snapshot.observedAt.slice(0, 10), days: number[] = [];
  for (let back = 1; back <= 40 && days.length < PACE_DAYS; back++) { const day = utcDay(start - back * SCOUT_DAY_MS);
    // The day the grant was opened is only part of a day. Before it, what the office kept of the last month.
    if (day > opened) days.push(others[day] ?? 0); else { const old = input.history?.flatMap(row => row.days).find(row => row.day === day); if (old) days.push(Math.max(0, old.spentMicroUsd - (input.ownByUtcDay?.[day] ?? 0))); } }
  const left = Math.min(Math.max(0, snapshot.grantMicroUsd - used), Math.max(0, input.monthLeftMicroUsd)), daysLeft = Math.max(1, Math.ceil((ends - start) / SCOUT_DAY_MS)), spentToday = others[today] ?? 0;
  const known = days.length >= PACE_MIN_DAYS, mean = days.reduce((sum, value) => sum + value, 0) / (days.length || 1), last = days.slice(0, PACE_MIN_DAYS).reduce((sum, value) => sum + value, 0) / PACE_MIN_DAYS;
  // A rise of the last days counts at once; a fall, little by little.
  const pace = known ? Math.max(mean, last) : (left + spentToday) / daysLeft * UNKNOWN_PACE_SHARE;
  const needed = Math.max(0, pace - spentToday) + pace * (daysLeft - 1) + SCOUT_REPAIRS_KEEP_MICRO_USD, over = Math.floor(left + own - needed), allowed = Math.max(0, Math.min(SCOUT_DAY_LIMIT_MICRO_USD, over));
  const office = `${known ? `la oficina y la fábrica gastan ${usd(pace)} al día` : "aún no hay tres días para medir a la oficina y la fábrica y les aparto casi todo"}; quedan ${usd(left)} para ${daysLeft} ${daysLeft === 1 ? "día" : "días"}`;
  return { allowedMicroUsd: allowed, why: allowed >= SCOUT_DAY_LIMIT_MICRO_USD ? `el tope completo: ${office}` : allowed > 0 ? `menos del tope porque ${office}` : `nada de sobra: ${office}` };
}

type Ledger = Pick<ReturnType<typeof createSharedOpenAiCreditLedger>, "reserve" | "settle" | "reservation" | "executionWindow" | "paceSnapshot">;
export type ScoutAuthority = { reserve(key: string, sha256: string, microUsd: number): Promise<boolean>; settle(key: string, microUsd: number, evidenceSha256: string): Promise<boolean>; /** What is left of OpenAI's month, and of the whole. Null = not open. */ left(): Promise<number | null> };
export type ScoutAccounts = { ledger: Ledger; authority: ScoutAuthority; price: FactoryApiPrice; /** Null = this machine has no key of the model: it reads and closes accounts, and cannot ask anything. */ apiKey: string | null; history?: () => Promise<Pick<CreditPacerLedgerState, "days">[]> };
export type ScoutCall = { purpose: string; key: string; system: string; input: string; maxOutputTokens: number; /** One web search, without these sites. */ search?: { blocked: string[] } };
export type ScoutAnswer = { text: string; sources: string[]; microUsd: number };
/** NO_MONEY = refused before anything left; NO_KEY = this machine cannot ask, and nothing was set aside; LOST = charged whole, without a usable answer. */
export class ScoutMoneyError extends Error { constructor(readonly code: "NO_MONEY" | "NO_KEY" | "LOST" | "REJECTED" | "REPEATED", message: string) { super(message); } }
const HELD_MS = 4 * 60_000;
/** The key of the model, if this machine has one. The website has none: the paid work is done by the office's own machine (server/scouts-kong-office.ts). */
export const scoutModelKey = (env: Readonly<Record<string, string | undefined>>): string | null => { const key = env.OPENAI_API_KEY?.trim() ?? ""; return /^sk-[A-Za-z0-9_-]{20,300}$/.test(key) ? key : null; };
/** Why something could not be read, as a fixed code: never a message, which could name a server or a person. */
export const scoutCode = (error: unknown): string => error instanceof Error ? /^([A-Z][A-Z0-9_]{2,80}):/.exec(error.message)?.[1] ?? safeFailureCode(error) : "UNKNOWN";

export function createScoutMoney(deps: { owner: string; store: Pick<ScoutStore, "run" | "settings">; accounts: () => Promise<ScoutAccounts>; now: () => number; fetch?: typeof fetch }) {
  const { owner, store, now } = deps; let opened: Promise<ScoutAccounts> | null = null;
  const accounts = () => opened ??= deps.accounts().catch(error => { opened = null; throw error; });
  const budget = async (): Promise<ScoutBudget & { spentMicroUsd: number; /** Why it could not be read; null = it was. */ code: string | null }> => {
    const at = now(), own = await store.run(async c => (await c.query("SELECT COALESCE(SUM(COALESCE(actual_micro_usd, maximum_micro_usd)) FILTER (WHERE day_miami = $2), 0)::bigint AS today, COALESCE(bool_or(actual_micro_usd > maximum_micro_usd) FILTER (WHERE day_miami = $2), false) AS over FROM scout_spend WHERE owner_user_id = $1", [owner, scoutDay(at)])).rows[0]), spent = Number(own.today);
    if (own.over) return { allowedMicroUsd: 0, spentMicroUsd: spent, why: "una consulta costó más de lo que aparté; hoy no gasto más y hay que mirarlo", code: null };
    try {
      const book = await accounts(), [snapshot, left, history, days] = await Promise.all([book.ledger.paceSnapshot(), book.authority.left(), book.history?.().catch(() => []) ?? [], store.run(async c => (await c.query("SELECT to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day, SUM(COALESCE(actual_micro_usd, maximum_micro_usd))::bigint AS n FROM scout_spend WHERE owner_user_id = $1 AND created_at > $2 GROUP BY 1", [owner, new Date(at - 45 * SCOUT_DAY_MS)])).rows)]);
      return { ...scoutBudget({ now: at, ownTodayMicroUsd: spent, snapshot, monthLeftMicroUsd: left, history, ownByUtcDay: Object.fromEntries(days.map(row => [row.day, Number(row.n)])) }), spentMicroUsd: spent, code: left === null ? "SCOUT_MONTH_NOT_READY" : null };
    } catch (error) { return { ...scoutBudget({ now: at, ownTodayMicroUsd: spent, snapshot: null, monthLeftMicroUsd: null }), spentMicroUsd: spent, code: scoutCode(error) }; }
  };
  // Each owner's calls apart: the same piece of the same day of another owner is another call.
  const named = (key: string) => `${scoutSha(owner).slice(0, 12)}:${key}`;
  const ids = (key: string) => ({ ledger: `scouts:${scoutSha(key)}`, authority: `api:scouts:${scoutSha(key)}` });
  /** Safe to repeat: the real cost is written down first, and what a shared account had already closed is taken as it is. */
  const close = async (key: string, microUsd: number, evidence: string) => {
    const own = await store.run(async c => (await c.query("UPDATE scout_spend SET actual_micro_usd = $2 WHERE key = $1 AND state = 'held' RETURNING maximum_micro_usd", [key, microUsd])).rows[0]);
    // What this team set aside is the limit too: the shared ledger may no longer have the row (another month).
    const most = Math.min(microUsd, own ? Number(own.maximum_micro_usd) : microUsd);
    const book = await accounts(), id = ids(key), row = await book.ledger.reservation(id.ledger); let amount = Math.min(most, row?.reservedMicroUsd ?? most);
    if (row?.status === "settled") amount = row.actualMicroUsd ?? amount; else if (row?.status === "reserved") await book.ledger.settle({ key: id.ledger, actualMicroUsd: amount, evidenceId: `scouts:${scoutSha(`${key}:${evidence}`)}` });
    try { if (!await book.authority.settle(id.authority, amount, scoutSha(`${key}:${evidence}`))) throw Error("SCOUT_SETTLE_FAILED"); } catch (error) { if (!/^FACTORY_API_(?:RESERVATION_REQUIRED|SETTLEMENT_CONFLICT|UNKNOWN_REQUIRES_RECONCILIATION)$/.test((error as Error).message)) throw error; }
    await store.run(c => c.query("UPDATE scout_spend SET state = 'settled' WHERE key = $1 AND state = 'held'", [key]));
  };
  const hold = async (key: string, purpose: string, microUsd: number) => {
    const limit = await budget(), at = now(), day = scoutDay(at);
    await store.run(async c => {
      await store.settings(c, owner, true);
      if ((await c.query("SELECT 1 FROM scout_spend WHERE key = $1", [key])).rows.length) throw new ScoutMoneyError("REPEATED", "esa consulta ya se pagó y no se repite");
      const spent = Number((await c.query("SELECT COALESCE(SUM(COALESCE(actual_micro_usd, maximum_micro_usd)), 0)::bigint AS n FROM scout_spend WHERE owner_user_id = $1 AND day_miami = $2", [owner, day])).rows[0].n);
      if (spent + microUsd > limit.allowedMicroUsd) throw new ScoutMoneyError("NO_MONEY", limit.allowedMicroUsd ? "se terminó el cupo de hoy" : limit.why);
      await c.query("INSERT INTO scout_spend(key, owner_user_id, day_miami, purpose, maximum_micro_usd, state, created_at) VALUES ($1,$2,$3,$4,$5,'held',$6)", [key, owner, day, purpose, microUsd, new Date(at)]);
    });
    const id = ids(key);
    try { const book = await accounts(); if (!await book.authority.reserve(id.authority, scoutSha(key), microUsd) || !(await book.ledger.reserve({ key: id.ledger, consumer: "office", requestSha256: scoutSha(key), maximumMicroUsd: microUsd })).admitted) throw Error("refused"); await book.ledger.executionWindow(id.ledger); return book; }
    catch { await close(key, 0, "no salió").catch(() => undefined); throw new ScoutMoneyError("NO_MONEY", "la caja de la oficina no dio cupo"); }
  };
  return {
    budget,
    /** Calls whose process died: nobody knows if they were billed, so they count whole. */
    async recover() { const old = await store.run(async c => (await c.query("SELECT key, COALESCE(actual_micro_usd, maximum_micro_usd) AS cost FROM scout_spend WHERE owner_user_id = $1 AND state = 'held' AND created_at < $2 ORDER BY created_at LIMIT 50", [owner, new Date(now() - HELD_MS)])).rows); let failed: unknown; for (const row of old) try { await close(row.key, Number(row.cost), "sin respuesta"); } catch (error) { failed ??= error; } if (failed) throw failed; return old.length; },
    async call(raw: ScoutCall, signal?: AbortSignal): Promise<ScoutAnswer> {
      const input = { ...raw, key: named(raw.key) };
      const { price, apiKey } = await accounts().catch(() => { throw new ScoutMoneyError("NO_MONEY", "la caja de la oficina no está disponible"); });
      if (!apiKey) throw new ScoutMoneyError("NO_KEY", "eso lo hace la computadora de la oficina, no esta página");
      const body = JSON.stringify({ model: price.model, store: false, stream: false, service_tier: "default", max_output_tokens: input.maxOutputTokens, input: [{ role: "system", content: input.system }, { role: "user", content: input.input }],
        ...(input.search ? { tools: [{ type: "web_search", search_context_size: "low", filters: { blocked_domains: input.search.blocked } }], tool_choice: "required", max_tool_calls: 1, include: ["web_search_call.action.sources"] } : { tools: [] }) });
      // Every byte as a token, at the dearest input price. With a search, the model reads at most twice: before it and after it.
      const maximum = factoryTextMaximumMicroUsd(price, input.search ? 2 * SEARCH_CONTEXT_TOKENS : Buffer.byteLength(body) + 1024, input.maxOutputTokens, true) + (input.search ? SCOUT_SEARCH_MICRO_USD : 0);
      await hold(input.key, input.purpose, maximum); let data: any, status = 0;
      try {
        const response = await (deps.fetch ?? fetch)("https://api.openai.com/v1/responses", { method: "POST", redirect: "error", signal: AbortSignal.any([AbortSignal.timeout(60_000), ...(signal ? [signal] : [])]), headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" }, body });
        status = response.status; const raw = await response.text(); if (raw.length > 2_000_000) throw Error("big"); data = JSON.parse(raw);
      } catch { if (!(status >= 400 && status < 500)) { await close(input.key, maximum, "sin respuesta").catch(() => undefined); throw new ScoutMoneyError("LOST", "el modelo no contestó; lo cuento como gastado y no lo repito"); } }
      if (status >= 400 && status < 500) { await close(input.key, 0, `rechazado:${status}`).catch(() => undefined); throw new ScoutMoneyError("REJECTED", status === 429 ? "OpenAI no aceptó más consultas ahora" : "OpenAI rechazó la consulta"); }
      let actual: number, searches = 0;
      try { if (status !== 200 || !factoryResponseModelMatches(price.model, data.model)) throw Error("model"); const cache = readOpenAiCacheUsage(data.usage.input_tokens_details); searches = (Array.isArray(data.output) ? data.output : []).filter((item: any) => item?.type === "web_search_call").length;
        actual = factoryTextActualMicroUsd(price, { inputTokens: data.usage.input_tokens, outputTokens: data.usage.output_tokens, cachedTokens: cache.cachedInputTokens, ...cache }, true) + searches * SCOUT_SEARCH_MICRO_USD; }
      catch { await close(input.key, maximum, "consumo sin confirmar").catch(() => undefined); throw new ScoutMoneyError("LOST", "el modelo contestó sin decir cuánto costó; lo cuento entero"); }
      // Not closed now = closed whole by recover(). The answer is paid for, so it is used.
      await close(input.key, actual, String(data.id)).catch(() => undefined);
      const messages = (Array.isArray(data.output) ? data.output : []).filter((item: any) => item?.type === "message").flatMap((item: any) => Array.isArray(item.content) ? item.content : []).filter((item: any) => item?.type === "output_text" && typeof item.text === "string");
      if (data.status !== "completed" || !messages.length) throw new ScoutMoneyError("LOST", "la respuesta del modelo llegó incompleta");
      const sources = (data.output as any[]).filter(item => item?.type === "web_search_call").flatMap(item => Array.isArray(item.action?.sources) ? item.action.sources : []).map((item: any) => item?.url).concat(messages.flatMap((item: any) => Array.isArray(item.annotations) ? item.annotations.map((note: any) => note?.url) : [])).filter((url: unknown): url is string => typeof url === "string");
      return { text: messages.map((item: any) => item.text).join("\n"), sources: [...new Set(sources)], microUsd: actual };
    },
  };
}
export type ScoutMoney = ReturnType<typeof createScoutMoney>;

/** The office's own accounts, as they are. Nothing here opens a month, a grant or a limit. */
export async function configuredScoutAccounts(env: NodeJS.ProcessEnv): Promise<ScoutAccounts> {
  const [{ loadSharedCreditRuntimeForFactoryReport }, { factoryCeoReportCreditEnv }, { configuredSoftwareFactoryStore: store }, { policyOpenAiPrice }, { resolveAiModel }, { getSystemUserId }, { getCouncilStore }] = await Promise.all([import("./shared-openai-credit-runtime"), import("./software-factory-ceo-report"), import("./software-factory-store-provider"), import("./ai-model-pricing"), import("@shared/ai-model-policy"), import("./user-context"), import("./agent-council-store")]);
  const owner = getSystemUserId(), price = policyOpenAiPrice(resolveAiModel({ provider: "openai", task: "assistant", env }).model, env); if (!price || Date.parse(price.validUntil) <= Date.now()) throw Error("SCOUT_PRICE_UNVERIFIED");
  const clock = () => new Date(), read = (from: NodeJS.ProcessEnv) => loadSharedCreditRuntimeForFactoryReport(factoryCeoReportCreditEnv(from), clock);
  // The file or the prices that a machine was given may be of a month that is over. Then the live month is looked up in the database, with the
  // prices of the code: the same ledger as everybody's. Without one that is open, nothing is spent.
  const live = async () => { const { OPENAI_SHARED_CREDIT_CONFIG: _file, OPENAI_SHARED_CREDIT_CONFIG_JSON: _json, OFFICE_SHARED_CREDIT_INPUT_USD_PER_MILLION: _in, OFFICE_SHARED_CREDIT_OUTPUT_USD_PER_MILLION: _out, OFFICE_SHARED_CREDIT_PRICING_VALID_UNTIL: _until, ...rest } = env; return read(rest as NodeJS.ProcessEnv); };
  const given = await read(env).catch(() => null), { ledger } = given && Date.parse(given.grant.expiresAt) > Date.now() ? given : await live();
  return { ledger, price, apiKey: scoutModelKey(env),
    authority: { reserve: async (key, requestSha256, maximumMicroUsd) => (await store.reserveApi(owner, { key, consumer: "office", requestSha256, maximumMicroUsd })).admitted, settle: async (key, actualMicroUsd, evidenceSha256) => (await store.settleApi(owner, key, { actualMicroUsd, evidenceSha256 }) as { settled?: boolean } | undefined)?.settled !== false,
      left: async () => { const status = await store.apiBudgetStatus(owner); return status.paidAdmissionReady && status.remainingMicroUsd !== null ? Math.min(status.remainingMicroUsd, status.providers.openai.remainingMicroUsd) : null; } },
    history: async () => { const raw = await (await getCouncilStore()).read(owner); if (!raw) return []; const { parseCreditPacerState } = await import("./credit-pacer"); return Object.values(parseCreditPacerState(JSON.parse(raw).officeExecution?.creditPacer).ledgers); } };
}
