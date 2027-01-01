import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { getCouncilStore } from "./agent-council-store";
import { getSystemUserId } from "./user-context";
import { canonicalRepairJson, kongRepairPayloadSchema, repairKey, KONG_REPAIR_REPOSITORY, type createKongRepairBridge, type RepairStore } from "./kong-repair-bridge";
import { getKongRepairBridge } from "./kong-repair-runtime";
export const KONG_REPAIR_PULL_INTERVAL_MS = 15 * 60000;
export const KONG_REPAIR_PULL_STARTUP_RETRY_MS = [1000, 5000] as const;
/** Only failures before any source HTTP read/repair dispatch are retryable. */
export class RepairPullInitializationError extends Error {
  constructor() { super("REPAIR_PULL_INITIALIZATION_UNCONFIRMED"); this.name = "RepairPullInitializationError"; }
}
const sourceSchema = z.object({ version: z.literal(1), company: z.literal("kong"), repository: z.literal(KONG_REPAIR_REPOSITORY), observedAt: z.string().datetime(), total: z.number().int().nonnegative(),
  requests: z.array(z.object({ key: z.string(), payloadSha256: z.string().regex(/^[a-f0-9]{64}$/), payload: kongRepairPayloadSchema }).strict()).max(100) }).strict();
const stateSchema = z.object({ version: z.literal(1), lastStartedAt: z.string().datetime().nullable(), lastSuccessfulSourceReadAt: z.string().datetime().nullable(),
  lastHttpStatus: z.number().int().min(100).max(599).nullable(), sourceTotal: z.number().int().nonnegative(), returned: z.number().int().nonnegative(), newlyQueued: z.number().int().nonnegative(),
  errorCode: z.enum(["NONE", "NOT_CONFIGURED", "SOURCE_HTTP_FAILED", "SOURCE_INVALID", "PERSISTENCE_UNCONFIRMED"]) }).strict();
const namespace = (owner: string) => JSON.stringify(["kong-repair-pull-v1", owner]);
// Two readers exist: the web's timer and the cloud office job. One works at a time. The turn lives in its own row, so an
// older version still reads the state, and it ends by itself if its holder dies.
const turnNamespace = (owner: string) => JSON.stringify(["kong-repair-pull-turn-v1", owner]);
export const KONG_REPAIR_PULL_TURN_MS = 5 * 60000;
/** One lost read and a late start of the next one are not a lost connection. */
export const KONG_REPAIR_PULL_FRESH_MS = 3 * KONG_REPAIR_PULL_INTERVAL_MS;
const turnSchema = z.object({ holder: z.string(), until: z.number() }).strict();
async function takeTurn(store: RepairStore, owner: string, now: number): Promise<string | null> {
  const holder = randomUUID();
  const saved = await store.transact(turnNamespace(owner), async raw => {
    const turn = raw ? turnSchema.safeParse(JSON.parse(raw)).data : undefined;
    // A time further away than two turns cannot be real: it never blocks the reading for good.
    return turn && turn.until > now && turn.until <= now + 2 * KONG_REPAIR_PULL_TURN_MS ? raw! : JSON.stringify({ holder, until: now + KONG_REPAIR_PULL_TURN_MS });
  });
  return turnSchema.parse(JSON.parse(saved)).holder === holder ? holder : null;
}
const endTurn = (store: RepairStore, owner: string, holder: string) => store.transact(turnNamespace(owner), async raw => raw && turnSchema.safeParse(JSON.parse(raw)).data?.holder !== holder ? raw : JSON.stringify({ holder, until: 0 }));
const empty = () => ({ version: 1 as const, lastStartedAt: null, lastSuccessfulSourceReadAt: null, lastHttpStatus: null, sourceTotal: 0, returned: 0, newlyQueued: 0, errorCode: "NOT_CONFIGURED" as const });
export async function readRepairPullStatus(store: RepairStore, owner: string, now: number) {
  const raw = await store.read(namespace(owner)), state = raw ? stateSchema.parse(JSON.parse(raw)) : empty();
  const age = state.lastSuccessfulSourceReadAt ? now - Date.parse(state.lastSuccessfulSourceReadAt) : Infinity;
  return { ...state, sourceConnected: age >= 0 && age <= KONG_REPAIR_PULL_FRESH_MS, cadenceMs: KONG_REPAIR_PULL_INTERVAL_MS };
}
type PullOptions = { bridge: ReturnType<typeof createKongRepairBridge>; store: RepairStore; owner: string; token?: string; handoffEnabled: boolean; now: () => number; fetch?: typeof fetch;
  /** false = no GitHub access here: read and queue only. */ github?: boolean };
/** Same fixed origin, path and read-only credential already used by Office KONG.
 * The token never authorizes a source write; the HTTP read never marks a task. */
export async function pullRepairSources(options: PullOptions): Promise<z.infer<typeof stateSchema> & { busy?: true }> {
  let holder: string | null;
  try { holder = await takeTurn(options.store, options.owner, options.now()); } catch { throw new RepairPullInitializationError(); }
  // The other reader is on it. Nothing is written, so its result is the one that stays.
  if (!holder) { const raw = await options.store.read(namespace(options.owner)); return { ...(raw ? stateSchema.parse(JSON.parse(raw)) : empty()), busy: true }; }
  try { return await readSources(options); } finally { await endTurn(options.store, options.owner, holder).catch(() => undefined); }
}
async function readSources(options: PullOptions) {
  let state: z.infer<typeof stateSchema> = { ...empty(), lastStartedAt: new Date(options.now()).toISOString() };
  const persist = () => options.store.transact(namespace(options.owner), async () => JSON.stringify(stateSchema.parse(state)));
  try {
    const previous = await options.store.read(namespace(options.owner));
    if (previous) state = { ...stateSchema.parse(JSON.parse(previous)), lastStartedAt: state.lastStartedAt };
    await persist();
  } catch { throw new RepairPullInitializationError(); }
  const lastGoodRead = state.lastSuccessfulSourceReadAt; let sourceValidated = false;
  try {
    if (!options.token || options.token.length < 32 || /[\x00-\x20\x7f]/.test(options.token)) { state.errorCode = "NOT_CONFIGURED"; await persist(); return state; }
    state.lastHttpStatus = null;
    const response = await (options.fetch || fetch)("https://kongnightlife.com/api/admin/ceo/operations", { method: "GET", redirect: "error", signal: AbortSignal.timeout(15000),
      headers: { Authorization: `Bearer ${options.token}`, "Cache-Control": "no-cache" } });
    state.lastHttpStatus = response.status;
    if (!response.ok) { state.errorCode = "SOURCE_HTTP_FAILED"; await persist(); return state; }
    const reader = response.body?.getReader(); if (!reader) throw Error();
    let text = "", bytes = 0; const decoder = new TextDecoder();
    while (true) { const part = await reader.read(); if (part.done) break; bytes += part.value.length; if (bytes > 524288) { await reader.cancel(); throw Error(); } text += decoder.decode(part.value, { stream: true }); }
    text += decoder.decode();
    const source = sourceSchema.parse(JSON.parse(text).softwareRepairs), age = options.now() - Date.parse(source.observedAt);
    if (age < -30000 || age > 120000 || source.total < source.requests.length || new Set(source.requests.map(request => request.key)).size !== source.requests.length) throw Error();
    for (const request of source.requests) if (request.key !== repairKey(request.payload) || request.payloadSha256 !== createHash("sha256").update(canonicalRepairJson(request.payload)).digest("hex")) throw Error();
    sourceValidated = true;
    state.lastSuccessfulSourceReadAt = new Date(options.now()).toISOString(); state.sourceTotal = source.total; state.returned = source.requests.length; state.newlyQueued = 0; state.errorCode = "NONE";
    await persist();
    const prior = (await options.bridge.view()).entries;
    for (const request of source.requests) {
      if (state.newlyQueued >= 10) break;
      const existing = prior.find(entry => entry.key === request.key);
      if (existing) continue;
      const at = new Date(options.now()).toISOString();
      await options.bridge.receive({ schemaVersion: "1", eventType: "software_repair_request", eventId: randomUUID(), correlationId: `${request.payload.sourceTaskId}:${request.payload.generation}`,
        taskId: request.payload.sourceTaskId, issuedAt: at, expiresAt: new Date(options.now() + 300000).toISOString(), nonce: randomUUID(), idempotencyKey: request.key, payload: request.payload });
      state.newlyQueued++;
    }
    const waiting = options.handoffEnabled ? await options.bridge.view() : null, mine = new Set(waiting && "personOnly" in waiting ? waiting.personOnly : []);
    // What only a person may repair does not take the place of the rest.
    if (waiting) for (const entry of waiting.entries.filter(entry => !mine.has(entry.key) && ["queued", "blocked_handoff_capacity", "blocked_no_github"].includes(entry.status)).slice(0, 10)) await options.bridge.dispatch(entry.key).catch(() => undefined);
    // GET-only mode must still observe the real maker and verification chain.
    // Refresh is limited to an exact, currently reported source and only after
    // the GitHub exclusion fence proves the old attempt was never claimed.
    if (options.github === false) { await persist(); return state; }
    const current = (await options.bridge.view()).entries;
    for (const request of source.requests.filter(request => current.some(entry => entry.key === request.key && entry.issueUrl)).slice(0, 3))
      await options.bridge.sync(request.key, options.handoffEnabled).catch(() => undefined);
    for (const entry of (await options.bridge.view()).entries.filter(entry => entry.status === "verified" && entry.githubClosure?.state !== "closed").slice(0, 3))
      await options.bridge.reconcileClosure(entry.key).catch(() => undefined);
    await persist(); return state;
  } catch {
    state.errorCode = sourceValidated ? "PERSISTENCE_UNCONFIRMED" : "SOURCE_INVALID";
    // Read but not saved is not a good read: if it keeps happening, the connection must stop looking healthy.
    state.lastSuccessfulSourceReadAt = lastGoodRead;
    await persist(); return state;
  }
}
let inFlight: Promise<unknown> | undefined;
let lastInitializationFailureAt: string | undefined;
export async function pullConfiguredRepairSources() {
  if (process.env.KONG_REPAIR_PULL_ENABLED !== "true") return { code: "REPAIR_PULL_DISABLED" };
  return inFlight ||= (async () => {
    try {
      let bridge: Awaited<ReturnType<typeof getKongRepairBridge>>, store: Awaited<ReturnType<typeof getCouncilStore>>, owner: string;
      try {
        bridge = await getKongRepairBridge();
        if (!bridge) return { code: "REPAIR_BRIDGE_DISABLED" };
        store = await getCouncilStore(); owner = getSystemUserId();
      }
      catch { throw new RepairPullInitializationError(); }
      const result = await pullRepairSources({ bridge, store, owner, token: process.env.KONG_OFFICE_READ_TOKEN,
        handoffEnabled: process.env.KONG_REPAIR_HANDOFF_ENABLED === "true" && /^[a-f0-9]{40}$/.test(process.env.KONG_REPAIR_CHECKER_ENGINE_COMMIT || ""), now: Date.now });
      lastInitializationFailureAt = undefined;
      return result;
    } catch (error) {
      if (error instanceof RepairPullInitializationError) lastInitializationFailureAt = new Date().toISOString();
      throw error;
    }
  })().finally(() => { inFlight = undefined; });
}
/** The same reading from the cloud office job, which runs every 15 minutes whether the web is awake or not. The handoff needs
 * the web's own two switches and GitHub access in that job; without them this only reads and queues. */
export async function pullRepairSourcesInCloud(env: Readonly<Record<string, string | undefined>>, deps: { bridge: () => Promise<PullOptions["bridge"] | undefined>; store: () => Promise<RepairStore>; owner: string; now?: () => number; fetch?: typeof fetch }) {
  if (env.KONG_REPAIR_BRIDGE_ENABLED !== "true" || env.KONG_REPAIR_PULL_ENABLED === "false" || !env.KONG_OFFICE_READ_TOKEN) return { kongRead: "disabled" as const };
  const bridge = await deps.bridge(); if (!bridge) return { kongRead: "disabled" as const };
  const github = !!(env.GITHUB_TOKEN || env.GH_TOKEN);
  const result = await pullRepairSources({ bridge, store: await deps.store(), owner: deps.owner, token: env.KONG_OFFICE_READ_TOKEN, github, now: deps.now ?? Date.now, fetch: deps.fetch,
    handoffEnabled: github && env.KONG_REPAIR_HANDOFF_ENABLED === "true" && /^[a-f0-9]{40}$/.test(env.KONG_REPAIR_CHECKER_ENGINE_COMMIT || "") });
  return result.busy ? { kongRead: "busy" as const } : { kongRead: result.errorCode === "NONE" ? "ok" as const : result.errorCode, http: result.lastHttpStatus, sources: result.sourceTotal, queued: result.newlyQueued };
}
export function createRepairPullLoop(options: { enabled: boolean; run: () => Promise<unknown>; setInterval: (run: () => void, ms: number) => unknown; clearInterval: (id: unknown) => void; waitBeforeRetry?: (ms: number) => Promise<void> }) {
  if (!options.enabled) return () => {};
  let active = false, stopped = false;
  const run = async () => {
    for (let attempt = 0; !stopped; attempt++) {
      try { await options.run(); return; }
      catch (error) {
        if (!(error instanceof RepairPullInitializationError) || attempt >= KONG_REPAIR_PULL_STARTUP_RETRY_MS.length || stopped) return;
        await (options.waitBeforeRetry || (ms => new Promise<void>(resolve => setTimeout(resolve, ms))))(KONG_REPAIR_PULL_STARTUP_RETRY_MS[attempt]);
      }
    }
  };
  const tick = () => { if (active || stopped) return; active = true; void run().catch(() => undefined).finally(() => { active = false; }); };
  const timer = options.setInterval(tick, KONG_REPAIR_PULL_INTERVAL_MS); tick();
  return () => { stopped = true; options.clearInterval(timer); };
}
let stopLoop: (() => void) | undefined;
export function startConfiguredRepairPull() {
  if (stopLoop || process.env.KONG_REPAIR_PULL_ENABLED !== "true") return;
  stopLoop = createRepairPullLoop({ enabled: true, run: pullConfiguredRepairSources,
    setInterval: (run, ms) => { const timer = setInterval(run, ms); timer.unref(); return timer; }, clearInterval: id => clearInterval(id as ReturnType<typeof setInterval>) });
  process.once("SIGTERM", stopLoop); process.once("SIGINT", stopLoop);
}
export async function configuredRepairPullStatus() {
  const state = await readRepairPullStatus(await getCouncilStore(), getSystemUserId(), Date.now());
  return { ...state, ...(lastInitializationFailureAt && lastInitializationFailureAt > (state.lastSuccessfulSourceReadAt ?? "") ? { errorCode: "PERSISTENCE_UNCONFIRMED" as const, lastInitializationFailureAt } : {}), enabled: process.env.KONG_REPAIR_PULL_ENABLED === "true",
    readCredentialConfigured: (process.env.KONG_OFFICE_READ_TOKEN?.length || 0) >= 32 };
}
