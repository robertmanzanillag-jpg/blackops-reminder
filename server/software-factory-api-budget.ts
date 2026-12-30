import { z } from "zod";
import { API_MONTHLY_LIMIT_MICRO_USD, API_OWNER_RESERVE_USD, API_PROVIDER_CAP_MICRO_USD, FACTORY_JOB_MAX_CENTS } from "../shared/api-monthly-budget";

/** Monetary amounts are integer microUSD. Grants are secondary provider
 * constraints, never deposits into this monthly allowance. No I/O or bootstrap. */
export const FACTORY_API_LIMIT_MICRO_USD = API_MONTHLY_LIMIT_MICRO_USD;
/** Claude reservations carry this key prefix; EVERY other row counts against the OpenAI
 * ceiling (OpenAI calls, other providers and Claude rows older than the prefix), so an
 * unlabelled call can never escape the smaller provider limit. No stored field: older
 * builds keep reading the same state. */
export const ANTHROPIC_API_KEY_PREFIX = "api:anthropic:";
export type FactoryApiProvider = keyof typeof API_PROVIDER_CAP_MICRO_USD;
export const factoryApiProviderOf = (key: string): FactoryApiProvider => key.startsWith(ANTHROPIC_API_KEY_PREFIX) ? "anthropic" : "openai";
const amount = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const sha = z.string().regex(/^[a-f0-9]{64}$/);
const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);
const instant = z.string().datetime();
const checkpointSchema = z.object({ month, evidenceSha256: sha, reconciledAt: instant,
  externalSpentMicroUsd: amount, externalReservedMicroUsd: amount, externalUnknownReservations: amount,
  complete: z.literal(true) }).strict();
const parentSchema = z.object({ jobId: z.string().uuid(), fence: z.string().uuid() }).strict();
export const factoryApiReservationSchema = z.object({ key: z.string().min(1).max(200), requestSha256: sha,
  maximumMicroUsd: amount.refine(n => n > 0 && n <= FACTORY_JOB_MAX_CENTS * 10000),
  consumer: z.enum(["office", "academy", "clippers", "router", "other"]),
  parent: parentSchema.optional() }).strict();
const rowSchema = factoryApiReservationSchema.extend({ month, createdAt: instant,
  status: z.enum(["reserved", "settled", "unknown"]), actualMicroUsd: amount.optional(),
  settledAt: instant.optional(), evidenceSha256: sha.optional(), reportedOverrunMicroUsd: amount.optional(), overrunEvidenceSha256: sha.optional() }).strict();
/** Append-only receipt of a reviewed external-unknown resolution. It never edits a
 * checkpoint or reservation row: the hold is settled CONSERVATIVELY at its full
 * reserved amount (assumed spent; never released, voided, refunded or replayed). */
const resolutionSchema = z.object({ holdSha256: sha, source: z.enum(["api-reservation", "external-checkpoint"]),
  reservationKey: z.string().min(1).max(200).optional(), checkpointMonth: month.optional(),
  settledMicroUsd: amount.refine(n => n > 0), evidenceSha256: sha, resolvedAt: instant,
  policy: z.literal("conservative-full-reserved-amount") }).strict();
export const factoryApiStateSchema = z.object({ version: z.literal(1),
  checkpoints: z.array(checkpointSchema), reservations: z.array(rowSchema),
  resolutions: z.array(resolutionSchema).optional() }).strict();
export type FactoryApiUnknownResolution = z.input<typeof resolutionSchema>;
export type FactoryApiState = z.infer<typeof factoryApiStateSchema>;
export type FactoryApiReservation = z.input<typeof factoryApiReservationSchema>;
export type FactoryApiCheckpoint = z.input<typeof checkpointSchema>;
export type FactoryApiExposure = { configured: boolean; fixedCents: number; spentCents: number;
  reservedCents: number; unknown: boolean; parents: Array<{ jobId: string; fence?: string;
    status: string; maximumCents: number; leaseExpiresAt?: string }> };
export const emptyFactoryApiState = (): FactoryApiState => ({version: 1, checkpoints: [], reservations: []});
const safeSum = (values: number[]) => { const result = values.reduce((a,b) => a+b,0);
  if (!Number.isSafeInteger(result)) throw Error("FACTORY_API_AMOUNT_OVERFLOW"); return result; };
export function parseFactoryApiState(value: unknown): FactoryApiState {
  const state = factoryApiStateSchema.parse(value);
  if (new Set(state.checkpoints.map(c=>c.month)).size !== state.checkpoints.length ||
      new Set(state.reservations.map(r=>r.key)).size !== state.reservations.length) throw Error("FACTORY_API_LEDGER_CORRUPT");
  for (const row of state.reservations) {
    if ((row.reportedOverrunMicroUsd!==undefined || row.overrunEvidenceSha256!==undefined) &&
        (row.status!=="unknown" || !row.overrunEvidenceSha256 || row.reportedOverrunMicroUsd===undefined || row.reportedOverrunMicroUsd<=row.maximumMicroUsd)) throw Error("FACTORY_API_LEDGER_CORRUPT");
    if (row.status === "settled" && (row.actualMicroUsd === undefined || !row.settledAt || !row.evidenceSha256 || row.actualMicroUsd > row.maximumMicroUsd)) throw Error("FACTORY_API_LEDGER_CORRUPT");
    if (row.status !== "settled" && (row.actualMicroUsd !== undefined || row.settledAt || row.evidenceSha256)) throw Error("FACTORY_API_LEDGER_CORRUPT");
  }
  const seen = new Set<string>(), externalByMonth = new Map<string, number>();
  for (const r of state.resolutions ?? []) {
    if (seen.has(r.holdSha256)) throw Error("FACTORY_API_LEDGER_CORRUPT"); seen.add(r.holdSha256);
    if (r.source === "api-reservation") {
      const row = state.reservations.find(x => x.key === r.reservationKey);
      if (r.checkpointMonth !== undefined || !row || row.status !== "unknown" ||
          r.settledMicroUsd !== Math.max(row.maximumMicroUsd, row.reportedOverrunMicroUsd ?? 0) ||
          (state.resolutions ?? []).filter(x => x.reservationKey === r.reservationKey).length !== 1) throw Error("FACTORY_API_LEDGER_CORRUPT");
    } else {
      const c = state.checkpoints.find(x => x.month === r.checkpointMonth);
      const used = (externalByMonth.get(r.checkpointMonth ?? "") ?? 0) + 1;
      if (r.reservationKey !== undefined || !c || used > c.externalUnknownReservations || r.settledMicroUsd > c.externalReservedMicroUsd) throw Error("FACTORY_API_LEDGER_CORRUPT");
      externalByMonth.set(r.checkpointMonth!, used);
    }
  }
  return state;
}
/** Unknown holds that no reviewed resolution receipt has settled yet. */
export function effectiveFactoryApiUnknown(state: FactoryApiState) {
  const resolutions = state.resolutions ?? [];
  const resolvedKeys = new Set(resolutions.filter(r => r.source === "api-reservation").map(r => r.reservationKey));
  const external = state.checkpoints.reduce((sum, c) => sum + c.externalUnknownReservations, 0) - resolutions.filter(r => r.source === "external-checkpoint").length;
  return { apiReservations: state.reservations.filter(r => r.status === "unknown" && !resolvedKeys.has(r.key)).length, externalCheckpoint: external };
}
/** Exact month use of each provider, children of Factory jobs included (their escrow is the
 * global debit, but the provider bills the child). Open holds count in full in every month.
 * External checkpoint amounts have no provider and count against OpenAI. */
function factoryApiProviderUse(state: FactoryApiState, period: string) {
  const resolved = new Map((state.resolutions ?? []).filter(r=>r.source==="api-reservation").map(r=>[r.reservationKey!,r]));
  const used = (provider: FactoryApiProvider) => state.reservations.filter(r=>factoryApiProviderOf(r.key)===provider).map(r=>{
    const receipt=resolved.get(r.key), inPeriod=(at: string)=>r.month===period || at.slice(0,7)===period;
    if(receipt)return inPeriod(receipt.resolvedAt)?receipt.settledMicroUsd:0;
    if(r.status==="settled")return inPeriod(r.settledAt!)?r.actualMicroUsd!:0;
    return Math.max(r.maximumMicroUsd,r.reportedOverrunMicroUsd??0);
  });
  const view = (provider: FactoryApiProvider, external: number[] = []) => {
    const limitMicroUsd=API_PROVIDER_CAP_MICRO_USD[provider], usedMicroUsd=safeSum([...external,...used(provider)]);
    return { limitMicroUsd, usedMicroUsd, remainingMicroUsd: Math.max(0,limitMicroUsd-usedMicroUsd) };
  };
  return { openai: view("openai",[state.checkpoints.find(c=>c.month===period)?.externalSpentMicroUsd??0,...state.checkpoints.map(c=>c.externalReservedMicroUsd)]), anthropic: view("anthropic") };
}
export function factoryApiBudgetStatus(state: FactoryApiState, exposure: FactoryApiExposure, now: string) {
  instant.parse(now); state = parseFactoryApiState(state);
  const period = now.slice(0,7), checkpoint = state.checkpoints.find(c=>c.month===period);
  for (const n of [exposure.fixedCents, exposure.spentCents, exposure.reservedCents]) amount.parse(n);
  const resolved = new Map((state.resolutions ?? []).filter(r=>r.source==="api-reservation").map(r=>[r.reservationKey!,r]));
  const own = state.reservations.filter(r=>!r.parent);
  // A resolved unknown counts as spent at its full reserved amount (never released).
  const spentMicroUsd = safeSum([exposure.spentCents * 10000, checkpoint?.externalSpentMicroUsd ?? 0,
    ...own.filter(r=>r.status==="settled" && (r.month===period || r.settledAt!.slice(0,7)===period)).map(r=>r.actualMicroUsd!),
    ...own.filter(r=>resolved.has(r.key) && (r.month===period || resolved.get(r.key)!.resolvedAt.slice(0,7)===period)).map(r=>resolved.get(r.key)!.settledMicroUsd)]);
  const reservedMicroUsd = safeSum([exposure.reservedCents * 10000, ...state.checkpoints.map(c=>c.externalReservedMicroUsd),
    ...own.filter(r=>r.status!=="settled" && !resolved.has(r.key)).map(r=>Math.max(r.maximumMicroUsd,r.reportedOverrunMicroUsd??0))]);
  const fixedMicroUsd = exposure.fixedCents*10000;
  const effective = effectiveFactoryApiUnknown(state);
  const unknown = exposure.unknown || effective.externalCheckpoint>0 || effective.apiReservations>0;
  const configured = exposure.configured && !!checkpoint;
  const used = safeSum([fixedMicroUsd,spentMicroUsd,reservedMicroUsd]);
  return {month:period, limitMicroUsd:FACTORY_API_LIMIT_MICRO_USD, fixedMicroUsd, spentMicroUsd,
    reservedMicroUsd, remainingMicroUsd:configured ? Math.max(0,FACTORY_API_LIMIT_MICRO_USD-used) : null,
    configured, unknown, paidAdmissionReady:configured && !unknown && used<FACTORY_API_LIMIT_MICRO_USD,
    reason:!exposure.configured ? "FACTORY_MONTH_UNINITIALIZED" : !checkpoint ? "FACTORY_API_RECONCILIATION_REQUIRED" : unknown ? "FACTORY_API_UNKNOWN_HOLD" : used>=FACTORY_API_LIMIT_MICRO_USD ? "FACTORY_API_BUDGET_EXHAUSTED" : "FACTORY_API_READY",
    providers:factoryApiProviderUse(state,period),
    // Display only. No admission path reads it.
    ownerReserve:{usd:API_OWNER_RESERVE_USD,status:"requires_owner_approval" as const},
    reconciliationEvidenceSha256:checkpoint?.evidenceSha256 ?? null};
}
/** Explicit operator-only checkpoint; callers must first prove all external
 * historical spend/holds. The application never infers completeness from absence. */
export function checkpointFactoryApiMonth(state: FactoryApiState, exposure: FactoryApiExposure, raw: FactoryApiCheckpoint, now: string) {
  const input = checkpointSchema.parse(raw); instant.parse(now);
  if (!exposure.configured || input.month!==now.slice(0,7) || input.reconciledAt>now || exposure.unknown) throw Error("FACTORY_API_CHECKPOINT_UNPROVEN");
  const prior = state.checkpoints.find(c=>c.month===input.month);
  if (prior && JSON.stringify(prior)!==JSON.stringify(input)) throw Error("FACTORY_API_CHECKPOINT_IMMUTABLE");
  if (!prior) state.checkpoints.push(input);
  factoryApiBudgetStatus(state,exposure,now);
}
/** Reviewed, append-only resolution of ONE unknown hold. Idempotent for the exact
 * same receipt; any other second resolution of the same hold is a conflict. */
export function resolveFactoryApiUnknown(state: FactoryApiState, raw: { holdSha256: string; source: "api-reservation" | "external-checkpoint";
  reservationKey?: string; checkpointMonth?: string; settledMicroUsd: number; evidenceSha256: string }, now: string) {
  instant.parse(now);
  const input = resolutionSchema.omit({ resolvedAt: true, policy: true }).strict().parse(raw);
  state.resolutions ??= [];
  const prior = state.resolutions.find(r => r.holdSha256 === input.holdSha256 || (input.reservationKey !== undefined && r.reservationKey === input.reservationKey));
  if (prior) {
    const { resolvedAt: _r, policy: _p, ...same } = prior;
    if (JSON.stringify(Object.entries(same).sort()) !== JSON.stringify(Object.entries(input).sort())) throw Error("FACTORY_API_RESOLUTION_CONFLICT");
    return { resolved: false, receipt: prior };
  }
  if (input.source === "api-reservation") {
    const row = state.reservations.find(r => r.key === input.reservationKey);
    if (!row || row.status !== "unknown") throw Error("FACTORY_API_RESOLUTION_NOT_UNKNOWN");
    if (input.checkpointMonth !== undefined || input.settledMicroUsd !== Math.max(row.maximumMicroUsd, row.reportedOverrunMicroUsd ?? 0)) throw Error("FACTORY_API_RESOLUTION_NOT_FULL_AMOUNT");
  } else {
    const c = state.checkpoints.find(x => x.month === input.checkpointMonth);
    const used = state.resolutions.filter(r => r.source === "external-checkpoint" && r.checkpointMonth === input.checkpointMonth).length;
    if (input.reservationKey !== undefined || !c || used >= c.externalUnknownReservations) throw Error("FACTORY_API_RESOLUTION_NOT_UNKNOWN");
    if (input.settledMicroUsd > c.externalReservedMicroUsd) throw Error("FACTORY_API_RESOLUTION_NOT_FULL_AMOUNT");
  }
  const receipt = { ...input, resolvedAt: now, policy: "conservative-full-reserved-amount" as const };
  state.resolutions.push(receipt);
  parseFactoryApiState(state);
  return { resolved: true, receipt };
}
export function reserveFactoryApi(state: FactoryApiState, exposure: FactoryApiExposure, raw: FactoryApiReservation, now: string) {
  const input = factoryApiReservationSchema.parse(raw), prior = state.reservations.find(r=>r.key===input.key);
  if (prior) {
    const {month:_m,createdAt:_c,status:_s,actualMicroUsd:_a,settledAt:_t,evidenceSha256:_e,reportedOverrunMicroUsd:_o,overrunEvidenceSha256:_oe,...original} = prior;
    if (JSON.stringify(original)!==JSON.stringify(input)) throw Error("FACTORY_API_IDEMPOTENCY_CONFLICT");
    return {admitted:false, reservation:prior}; // A durable prior is NEVER a dispatch permit.
  }
  const status = factoryApiBudgetStatus(state,exposure,now);
  if (!status.configured || status.unknown || (!input.parent && !status.paidAdmissionReady)) throw Error(status.reason);
  if (input.parent) {
    if(safeSum([status.fixedMicroUsd,status.spentMicroUsd,status.reservedMicroUsd])>status.limitMicroUsd) throw Error("FACTORY_API_BUDGET_EXHAUSTED");
    const p=exposure.parents.find(p=>p.jobId===input.parent!.jobId && p.fence===input.parent!.fence);
    if (!p || p.status!=="running" || !p.leaseExpiresAt || p.leaseExpiresAt<=now) throw Error("FACTORY_API_PARENT_FENCE_REQUIRED");
    const allocated=safeSum(state.reservations.filter(r=>r.parent?.jobId===p.jobId).map(r=>r.status==="settled"?r.actualMicroUsd!:r.maximumMicroUsd));
    if (allocated+input.maximumMicroUsd>p.maximumCents*10000) throw Error("FACTORY_API_PARENT_ESCROW_EXHAUSTED");
  } else if (input.maximumMicroUsd>status.remainingMicroUsd!) throw Error("FACTORY_API_BUDGET_EXHAUSTED");
  // Independent provider ceilings: unused room of one provider never funds the other.
  if (input.maximumMicroUsd>status.providers[factoryApiProviderOf(input.key)].remainingMicroUsd) throw Error("FACTORY_API_BUDGET_EXHAUSTED");
  const row: FactoryApiState["reservations"][number]={...input,month:status.month,createdAt:now,status:"reserved"};
  state.reservations.push(row); return {admitted:true,reservation:row};
}
export function settleFactoryApi(state: FactoryApiState, key: string, raw: {actualMicroUsd:number;evidenceSha256:string}, now: string) {
  const input=z.object({actualMicroUsd:amount,evidenceSha256:sha}).strict().parse(raw); instant.parse(now);
  const row=state.reservations.find(r=>r.key===key);
  if (!row) throw Error("FACTORY_API_RESERVATION_REQUIRED");
  if (row.status==="settled") {
    if (row.actualMicroUsd!==input.actualMicroUsd || row.evidenceSha256!==input.evidenceSha256) throw Error("FACTORY_API_SETTLEMENT_CONFLICT");
    return;
  }
  if (row.status!=="reserved") throw Error("FACTORY_API_UNKNOWN_REQUIRES_RECONCILIATION");
  if (input.actualMicroUsd>row.maximumMicroUsd) {
    Object.assign(row,{status:"unknown",reportedOverrunMicroUsd:input.actualMicroUsd,overrunEvidenceSha256:input.evidenceSha256});
    return {settled:false,reason:"FACTORY_API_RESERVATION_OVERRUN" as const};
  }
  Object.assign(row,input,{status:"settled",settledAt:now});
  return {settled:true};
}
export function unknownFactoryApi(state: FactoryApiState,key:string) {
  const row=state.reservations.find(r=>r.key===key); if (!row) throw Error("FACTORY_API_RESERVATION_REQUIRED");
  if(row.status!=="settled") row.status="unknown";
}

/** Existing Factory work still uses its original cents escrow. Once the API
 * authority exists, new positive escrows share its exact remaining capacity. */
export function assertFactoryApiJobAdmission(state: FactoryApiState, exposure: FactoryApiExposure, maximumCents: number, now: string) {
  amount.parse(maximumCents);
  const status=factoryApiBudgetStatus(state,exposure,now);
  if (!status.paidAdmissionReady || maximumCents*10000>status.remainingMicroUsd!) throw Error(status.paidAdmissionReady?"FACTORY_API_BUDGET_EXHAUSTED":status.reason);
}
/** A parent cannot free its monetary escrow while a child outcome is unknown,
 * nor settle for less than all its exact verified children already consumed. */
export function assertFactoryApiParentSettlement(state:FactoryApiState,jobId:string,status:string,costCents:number) {
  if(status==="unknown")return;
  const children=state.reservations.filter(r=>r.parent?.jobId===jobId);
  // A reviewed resolution receipt counts its child as settled at the FULL reserved amount.
  const resolved=new Map((state.resolutions??[]).filter(r=>r.source==="api-reservation").map(r=>[r.reservationKey!,r.settledMicroUsd]));
  if(children.some(r=>r.status!=="settled"&&!resolved.has(r.key)))throw Error("FACTORY_API_PARENT_CHILD_UNCONFIRMED");
  const actual=safeSum(children.map(r=>r.status==="settled"?r.actualMicroUsd!:resolved.get(r.key)!));
  if(costCents*10000<actual)throw Error("FACTORY_API_PARENT_COST_UNDERSTATED");
}

/** A dispatch permit is short lived and must be rechecked immediately before
 * the single provider operation. A reserved row is not a reusable bearer token. */
export function factoryApiExecutionWindow(state:FactoryApiState,exposure:FactoryApiExposure,key:string,now:string){
 const status=factoryApiBudgetStatus(state,exposure,now),row=state.reservations.find(r=>r.key===key);
 if(!row||row.status!=="reserved")throw Error("FACTORY_API_EXECUTION_NOT_RESERVED");
 if(!status.configured||status.unknown)throw Error(status.reason);
 if(safeSum([status.fixedMicroUsd,status.spentMicroUsd,status.reservedMicroUsd])>status.limitMicroUsd)throw Error("FACTORY_API_BUDGET_EXHAUSTED");
 const age=Date.parse(now)-Date.parse(row.createdAt);if(!Number.isFinite(age)||age<0||age>=120000)throw Error("FACTORY_API_DISPATCH_WINDOW_EXPIRED");
 let remaining=120000-age;
 if(row.parent){const p=exposure.parents.find(p=>p.jobId===row.parent!.jobId&&p.fence===row.parent!.fence);
  if(!p||p.status!=="running"||!p.leaseExpiresAt)throw Error("FACTORY_API_PARENT_FENCE_REQUIRED");
  remaining=Math.min(remaining,Date.parse(p.leaseExpiresAt)-Date.parse(now));
 }
 if(!Number.isFinite(remaining)||remaining<1)throw Error("FACTORY_API_DISPATCH_WINDOW_EXPIRED");return Math.floor(remaining);
}
