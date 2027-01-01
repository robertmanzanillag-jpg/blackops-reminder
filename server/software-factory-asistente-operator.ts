import {observePostgresPool} from "./postgres-pool-safety";
import { FACTORY_MONTH_CLOSED, factoryMonthClosed } from "./software-factory-month";
import type {FactoryApiPrice} from './factory-api-invocation';
import {ROLE_WORK_DEADLINE_ID} from "./software-factory-role-deadline";
import { assertFactoryCreditReady } from "./software-factory-diagnostics";
import { createHash } from "node:crypto";
import { readFile, lstat, realpath } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import type { CompanyOrder } from "../shared/agent-company";
import type { FactoryEvidence } from "./software-factory";
import type { FactoryJobInput } from "./software-factory-store";
import { configuredSoftwareFactoryStore } from "./software-factory-store-provider";
import { loadSharedCreditRuntime } from "./shared-openai-credit-runtime";
import { getCouncilStore } from "./agent-council-store";
import { companyOrderJob, createCompanyOrderDiscovery, classifyCompanyOrderAdmission, ASISTENTE_REPOSITORY } from "./software-factory-company";
import { companyOrderRetryAttempt, isZeroCostInfrastructureChain } from "./software-factory-order-retry";
import { createFactoryCompanyOrderScheduler } from "./software-factory-company-scheduler";
import { createTrustedFactoryProposalWorkerOptions } from "./software-factory-runtime";
import { createAsistenteFactoryBuild } from "./software-factory-asistente-build";
import { createDockerFactoryRunner } from "./software-factory-builder";
import { createAsistenteFactoryDockerChecks, FACTORY_ASISTENTE_BROWSER_IMAGE, FACTORY_ASISTENTE_NODE_IMAGE, readAsistenteDockerCandidateIdentity } from "./software-factory-asistente-docker";
import { createAsistenteIndependentReview } from "./software-factory-asistente-review";
import { createAsistenteReviewSourceLoader } from "./software-factory-asistente-source";
import { createFactoryAsistenteGitHubClient, FACTORY_ASISTENTE_BASE_BRANCHES } from "./software-factory-github-client";
import { createAsistenteGitHubTransport } from "./software-factory-github-transport";
import { createFactoryOpenAiTransport } from "./software-factory-openai-transport";
import type { FactoryModelRoute } from "./software-factory-model-routes";
import { createRoleAcceptanceArtifactReader } from "./software-factory-role-artifact";
import { ROLE_WORK_ACCEPTANCE_ID } from "./software-factory-role-acceptance";
import { FACTORY_DEFAULT_WRITE_ROOTS, FACTORY_MAX_DRAFT_PULL_REQUESTS_PER_DAY, FACTORY_MAX_FILES_PER_ORDER, utcDayStart, validateFactoryOrderPaths, validateFactoryWriteRoots } from "./software-factory-write-scope";
import type { FactoryJob } from "./software-factory-store";
import { createFactoryOfficeReviewSweep, type FactoryOfficeReviewEnqueue } from "./software-factory-office-review";
import { readFactoryOrderProposals } from "./software-factory-order-evidence";
import { COMPANY_ORDER_CHECKS_ID, createFactoryOrderFileSelector, previousCompanyOrderSelection, isFactoryTestPath, listFactorySelectablePaths } from "./software-factory-company-auto";
import { isSelfHealOrder, isValidSelfHealOrder } from "./office-self-heal";
import type { CreditPacer } from "./credit-pacer-runtime";
import { blackopsApplicationName } from "./agent-council-store";
import { createOfficeUiArtifactReader } from "./software-factory-office-ui-artifact";
const hash = (v: unknown) => createHash("sha256").update(JSON.stringify(v)).digest("hex");
const sha = z.string().regex(/^[a-f0-9]{40}$/), digest = z.string().regex(/^[a-f0-9]{64}$/);
export const FACTORY_OPERATOR_LEGACY_ORDER_ID = "ord-mxmmyqqm-rrpq";
/** Exact-source edits may carry up to 64 KiB of before+after text (~16k tokens);
 * 8192 truncated real builds (PROVIDER_OUTPUT_LIMIT). Cost stays bounded by reservations. */
export const FACTORY_MAX_OUTPUT_TOKENS = 32000;
const cents = z.number().int().min(1).max(100);
const configSchema = z.object({ owner: z.string().min(1).max(200), projectId: z.literal("asistente"), baseBranch: z.enum(FACTORY_ASISTENTE_BASE_BRANCHES),
    writeRoots: z.array(z.string().min(1).max(200)).min(1).max(16).default([...FACTORY_DEFAULT_WRITE_ROOTS]),
    maxFilesPerOrder: z.number().int().min(1).max(FACTORY_MAX_FILES_PER_ORDER).default(6),
    maxDraftPullRequestsPerDay: z.number().int().min(1).max(FACTORY_MAX_DRAFT_PULL_REQUESTS_PER_DAY).default(5),
    checks: z.object({ trigger: z.literal("push"), workflowId: z.number().int().positive(), workflowPath: z.literal(".github/workflows/factory-candidate-checks.yml"), workflowSha256: digest, jobName: z.string().min(1), testStep: z.string().min(1), buildStep: z.string().min(1), browserStep: z.string().min(1) }).strict().optional(),
    allowGitHubResultsAzureHosts: z.boolean().default(false),
    archiveHosts: z.array(z.string().regex(/^[-a-z0-9]+\.blob\.core\.windows\.net$/)).max(10).default([]),
    reservations: z.object({ discover: cents, build: cents, simulate: cents, review: cents }).strict(), maxOutputTokens: z.number().int().min(16).max(FACTORY_MAX_OUTPUT_TOKENS), maxInputTokens: z.number().int().min(1).max(100000),
    orders: z.array(z.object({ id: z.string().min(1).max(200), revision: digest, baseSha: sha, kind: z.enum(["bug", "improvement"]), scenarioId: z.enum([ROLE_WORK_ACCEPTANCE_ID,ROLE_WORK_DEADLINE_ID]), paths: z.array(z.string().min(1).max(1000)).min(1).max(FACTORY_MAX_FILES_PER_ORDER) }).strict()).max(5),
    ui: z.object({ workflowSha256: digest, harnessSha256: digest, workflowId: z.number().int().positive() }).strict().optional(),
    /** Automatic admission of eligible owner orders created at or after since.
     * Absent means disabled. Explicit orders[] mappings take precedence. */
    autoAdmit: z.object({ enabled: z.boolean(), since: z.string().datetime(), maxPerDay: z.number().int().min(1).max(FACTORY_MAX_DRAFT_PULL_REQUESTS_PER_DAY).optional(),
        /** Also admit system-authored office self-heal orders (fixed template, integrity-checked). Default false. */
        systemOrders: z.boolean().optional(),
        /** Historical exception is code-bounded to one CEO-approved order id. */
        historicalOrderIds: z.array(z.literal(FACTORY_OPERATOR_LEGACY_ORDER_ID)).max(1).optional() }).strict().optional(),
}).strict().superRefine((config, issue) => {
    if (config.autoAdmit?.maxPerDay !== undefined && config.autoAdmit.maxPerDay > config.maxDraftPullRequestsPerDay) issue.addIssue({ code: "custom", path: ["autoAdmit", "maxPerDay"], message: "FACTORY_AUTO_ADMIT_LIMIT_INVALID" });
    if (config.checks && config.ui && (config.ui.workflowId !== config.checks.workflowId || config.ui.workflowSha256 !== config.checks.workflowSha256))
        issue.addIssue({ code: "custom", path: ["ui"], message: "FACTORY_OPERATOR_WORKFLOW_IDENTITY_INVALID" });
    if (config.orders.length && (!config.checks || !config.ui || !config.archiveHosts.length))
        issue.addIssue({ code: "custom", path: ["orders"], message: "FACTORY_MAPPED_ORDER_ACTIONS_CONFIGURATION_REQUIRED" });
    // Code-owned denials apply even when configuration tries to widen scope.
    try { validateFactoryWriteRoots(config.writeRoots); } catch { issue.addIssue({ code: "custom", path: ["writeRoots"], message: "FACTORY_WRITE_ROOTS_INVALID" }); return; }
    config.orders.forEach((order, index) => {
        try { validateFactoryOrderPaths(order.paths, { roots: config.writeRoots, maxFiles: config.maxFilesPerOrder }); }
        catch { issue.addIssue({ code: "custom", path: ["orders", index, "paths"], message: "FACTORY_ORDER_PATHS_INVALID" }); return; }
        // The pipeline requires a permanent regression test in every candidate.
        if (!order.paths.some(isFactoryTestPath)) issue.addIssue({ code: "custom", path: ["orders", index, "paths"], message: "FACTORY_ORDER_TEST_PATH_REQUIRED" });
    });
});
export type AsistenteOperatorConfig = z.input<typeof configSchema>;
/** Strict noncredential operator configuration validation; no I/O or admission. */
export function validateAsistenteOperatorConfig(raw:unknown){return configSchema.parse(structuredClone(raw));}
/** Private owner-scoped policy for the Docker-only CEO-order lane. The cutoff
 * is supplied once through deployment configuration so restarts do not expand
 * the admission window or replay older orders. */
export function buildDefaultAsistenteOperatorConfig(owner: string, since: string) {
    return validateAsistenteOperatorConfig({
        owner, projectId: "asistente", baseBranch: process.env.REPL_ID ? "codex/replit-factory-20261213" : "main",
        writeRoots: [...FACTORY_DEFAULT_WRITE_ROOTS], maxFilesPerOrder: 6, maxDraftPullRequestsPerDay: 5,
        allowGitHubResultsAzureHosts: false, archiveHosts: [],
        reservations: { discover: 10, build: 100, simulate: 1, review: 50 },
        maxInputTokens: 100000, maxOutputTokens: 16000, orders: [],
        autoAdmit: { enabled: true, since, maxPerDay: 5, systemOrders: false, historicalOrderIds: [FACTORY_OPERATOR_LEGACY_ORDER_ID] },
    });
}
/** Which trusted runner verifies candidates. "actions": GitHub cloud workflows
 * (private config names the Actions checks and UI evidence) - no Docker images
 * and no activation window. "docker": the Replit-hosted autostart operator. Any
 * Replit marker, including the autostart cutoff, always selects Docker. */
export type FactoryCheckLane = "actions" | "docker";
export function factoryCheckLane(config: { checks?: unknown; ui?: unknown }, env: NodeJS.ProcessEnv): FactoryCheckLane {
    const replit = [env.REPL_ID, env.REPLIT_DEPLOYMENT, env.SOFTWARE_FACTORY_AUTOSTART_SINCE].some(value => value?.trim());
    return config.checks && config.ui && !replit ? "actions" : "docker";
}
/** Deployment cutoff can only move forward. Older CEO orders remain excluded
 * except for the single code-bounded order id approved for recovery. */
export function applyFactoryOperatorActivationWindow(raw: unknown, env: NodeJS.ProcessEnv = process.env) {
    const config = validateAsistenteOperatorConfig(raw);
    if (env.SOFTWARE_FACTORY_ENABLED !== "true" || factoryCheckLane(config, env) === "actions") return config;
    const requestedSince = env.SOFTWARE_FACTORY_AUTOSTART_SINCE?.trim();
    const requestedAt = requestedSince ? Date.parse(requestedSince) : NaN;
    if (!Number.isFinite(requestedAt) || !z.string().datetime().safeParse(requestedSince).success) throw Error("FACTORY_OPERATOR_ACTIVATION_TIME_REQUIRED");
    const prior = config.autoAdmit;
    const priorAt = prior ? Date.parse(prior.since) : requestedAt;
    const since = new Date(Math.max(requestedAt, priorAt)).toISOString();
    return validateAsistenteOperatorConfig({
        ...config,
        autoAdmit: {
            ...(prior ?? { enabled: false }),
            enabled: prior?.enabled ?? false,
            since,
            historicalOrderIds: [FACTORY_OPERATOR_LEGACY_ORDER_ID],
        },
    });
}
/** Draft PRs (or possibly published, unreconciled builds) started or finished
 * in the current UTC day. Uses the bounded store listing and fails closed when
 * the window cannot prove the full day is covered. */
export function countDraftPullRequestsToday(jobs: readonly FactoryJob[], now: Date, ownerKey: string, listLimit = 100): number {
    const since = Date.parse(utcDayStart(now));
    if (!Array.isArray(jobs)) throw Error("FACTORY_DRAFT_COUNT_UNVERIFIED");
    if (jobs.length >= listLimit && jobs.every(job => Date.parse(job.createdAt) >= since)) throw Error("FACTORY_DRAFT_COUNT_UNVERIFIED");
    return jobs.filter(job => {
        if (job.ownerKey !== ownerKey || job.kind !== "build") return false;
        const created = Date.parse(job.createdAt), completed = Date.parse(job.completedAt ?? "");
        if (!(created >= since || completed >= since)) return false;
        const result = job.result as { reconciled?: unknown; evidence?: { pipelineState?: { candidate?: { prUrl?: unknown } } } } | undefined;
        return typeof result?.evidence?.pipelineState?.candidate?.prUrl === "string" || job.status === "unknown" || result?.reconciled === true;
    }).length;
}
/** Automatic (not explicitly mapped) order admissions created in the current
 * UTC day. Fails closed like the draft count when the window is unprovable. */
export function countAutoAdmissionsToday(jobs: readonly FactoryJob[], now: Date, ownerKey: string, isMapped: (orderId: string, revision: string) => boolean, listLimit = 100): number {
    const since = Date.parse(utcDayStart(now));
    if (!Array.isArray(jobs) || (jobs.length >= listLimit && jobs.every(job => Date.parse(job.createdAt) >= since))) throw Error("FACTORY_AUTO_ADMISSION_COUNT_UNVERIFIED");
    return jobs.filter(job => {
        const source = job.payload?.companyOrder as { orderId?: unknown; revision?: unknown } | undefined;
        return job.ownerKey === ownerKey && job.kind === "discover" && Date.parse(job.createdAt) >= since && typeof source?.orderId === "string" && typeof source.revision === "string" && !isMapped(source.orderId, source.revision)
            // A zero-cost infrastructure stop never reached a provider (#550): it does not consume autoAdmit.maxPerDay.
            // A $0 provider credit/quota rejection was not billed either: it never consumes the daily count.
            && !isZeroCostInfrastructureChain(jobs, job, { creditAvailable: true });
    }).length;
}
/** Admission-side variant: an unprovable count defers admission (no hold). */
function countDraftPullRequestsTodaySafe(jobs: readonly FactoryJob[], now: Date, ownerKey: string) { try { return countDraftPullRequestsToday(jobs, now, ownerKey); } catch { return Number.POSITIVE_INFINITY; } }
/**
 * The ONLY operator-config fields the workflow environment may change:
 * - FACTORY_AUTO_ADMIT_SYSTEM_ORDERS=true|false sets autoAdmit.systemOrders, only when
 *   autoAdmit already exists in the private config.
 * - FACTORY_DRAFT_PRS_PER_DAY=<1..FACTORY_MAX_DRAFT_PULL_REQUESTS_PER_DAY> (owner request,
 *   so the daily draft-PR cap can change without rewriting the private JSON) sets
 *   maxDraftPullRequestsPerDay and, when present, autoAdmit.maxPerDay. The code-level
 *   maximum still applies and the full schema validation runs after this override.
 * Neither ever enables automatic admission or changes paths, owner, budgets or any other
 * field. Any other value (or unset) leaves the private config unchanged.
 */
export function applyFactoryOperatorEnvOverride<T extends { maxDraftPullRequestsPerDay?: number; autoAdmit?: { systemOrders?: boolean; maxPerDay?: number } }>(config: T, env: Record<string, string | undefined>): T {
    let next = config;
    const raw = env.FACTORY_AUTO_ADMIT_SYSTEM_ORDERS?.trim();
    if ((raw === "true" || raw === "false") && next.autoAdmit) next = { ...next, autoAdmit: { ...next.autoAdmit, systemOrders: raw === "true" } };
    const perDayRaw = env.FACTORY_DRAFT_PRS_PER_DAY?.trim();
    const perDay = perDayRaw && /^\d{1,2}$/.test(perDayRaw) ? Number(perDayRaw) : NaN;
    if (Number.isSafeInteger(perDay) && perDay >= 1 && perDay <= FACTORY_MAX_DRAFT_PULL_REQUESTS_PER_DAY) {
        next = { ...next, maxDraftPullRequestsPerDay: perDay, ...(next.autoAdmit ? { autoAdmit: { ...next.autoAdmit, ...(next.autoAdmit.maxPerDay !== undefined ? { maxPerDay: perDay } : {}) } } : {}) };
    }
    return next;
}
export type OperatorUiReader = (input: {
    projectId: string;
    baseSha: string;
    headSha: string;
    runId: number;
    signal: AbortSignal;
}) => Promise<FactoryEvidence>;
type Store = typeof configuredSoftwareFactoryStore;
const newestFirst = (a: CompanyOrder, b: CompanyOrder) => Date.parse(b.createdAt) - Date.parse(a.createdAt) || a.id.localeCompare(b.id);
type Credits = Awaited<ReturnType<typeof loadSharedCreditRuntime>>;
/** Concrete PR-only composition. All external handles originate in the trusted
 * launcher. Admission is a no-provider hold, not a promise of whole-job funding. */
export function createAsistenteOperatorComposition(raw: AsistenteOperatorConfig, deps: {
    store: Store;
    credits: Credits;
    readOrders: (owner: string) => Promise<CompanyOrder[]>;
    githubRequest: (url: string, init: RequestInit) => Promise<Response>;
    modelRequest: (url: string, init: RequestInit) => Promise<Response>;
    /** Claude routes reserve/settle on the factory monthly API authority too. */
    anthropicApiAuthority?: import("./software-factory-model-routes").FactoryAnthropicApiAuthority;
    apiPrice?: FactoryApiPrice;
    download: typeof fetch;
    readUi?: OperatorUiReader;
    /** Candidate verification lane; defaults to Docker. "actions" never touches Docker. */
    checkLane?: FactoryCheckLane;
    /** Test seam for the trusted isolated Docker checks; production uses pinned runners. */
    dockerChecks?: ReturnType<typeof createAsistenteFactoryDockerChecks>;
    recoveryPrevious?: import('./software-factory-pipeline').FactoryPipelineDependencies['recoveryPrevious'];
    /** Optional office handoff (operator flag). Enqueues one read-only office
     * review per verified draft PR head; no factory provider call. */
    enqueueOfficeReview?: FactoryOfficeReviewEnqueue;
    /** Optional office career sweep (operator flag): scores committed stage rows
     * into the factory engineers' main-company careers. No provider call. */
    scoreOfficeCareers?: () => Promise<unknown>;
    /** Optional office self-heal evidence sync (OFFICE_SELF_HEAL_ENABLED). No provider call. */
    syncSelfHeal?: () => Promise<unknown>;
    /** Optional daily credit pacer: NEW admissions (owner or system orders) are standard
     * priority and wait while today's allowance cannot fund the order's estimate.
     * Admitted jobs keep running (their stages are essential; only the ledger limits them). */
    pacer?: CreditPacer;
    log?: (message: string) => void;
    now: () => Date;
    /** Which provider credits/modelRequest belong to. Default "openai". */
    provider?: "openai" | "anthropic";
    /** Claude fallback (own ledger + transport), tried when OpenAI cannot admit/start a call. */
    fallback?: { ledger: Credits["ledger"]; pricing: Credits["pricing"]; request: (url: string, init: RequestInit) => Promise<Response> };
    /** Other ledgers whose admission rows still count as history. */
    priorLedgers?: Credits["ledger"][];
    /** Read-only admission history (e.g. every Claude ledger row, any month). */
    admissionHistory?: ((key: string) => Promise<{ status: string } | null>)[];
    /** True only when the selected provider has credit (no active cooldown):
     * $0 credit/quota rejections then become bounded-retry eligible. */
    creditProviderAvailable?: boolean;
}) {
    const config = validateAsistenteOperatorConfig(raw), { store, credits, now } = deps;
    if ((config.ui && config.checks && (config.ui.workflowId !== config.checks.workflowId || config.ui.workflowSha256 !== config.checks.workflowSha256)) ||
        (deps.checkLane === "actions" && deps.dockerChecks) ||
        ((config.orders.length > 0 || deps.checkLane === "actions") && (!config.ui || !config.checks || typeof deps.readUi !== "function")) ||
        new Set(config.orders.map(o => o.id)).size !== config.orders.length)
        throw Error("FACTORY_OPERATOR_CONFIGURATION_INVALID");
    const owner = config.owner, ownerKey = createHash("sha256").update(owner).digest("hex");
    const client = createFactoryAsistenteGitHubClient({ request: deps.githubRequest, baseBranch: config.baseBranch, writePaths: [], allowDispatch: false });
    const project = async () => { const p = await store.projectByOwnerKey(ownerKey, config.projectId); if (!p || p.repo !== ASISTENTE_REPOSITORY || p.id !== config.projectId || p.automaticRelease || p.providerSupportsRelease || p.providerSupportsRollback || p.journeys.length !== 2 || !["office-session-login", "office-company-navigation"].every(j => p.journeys.includes(j)))
        throw Error("FACTORY_OPERATOR_PROJECT_INVALID"); return p; };
    const orders = async () => { const rows = structuredClone(await deps.readOrders(owner)); if (!Array.isArray(rows) || rows.length > 1000 || new Set(rows.map(o => o.id)).size !== rows.length)
        throw Error("FACTORY_OPERATOR_ORDERS_INVALID"); return rows; };
    const admissionWindow = config.autoAdmit ? {
        since: Date.parse(config.autoAdmit.since),
        historicalOrderIds: new Set<string>(config.autoAdmit.historicalOrderIds ?? []),
    } : undefined;
    const admittedWithinWindow = (order: CompanyOrder) => !admissionWindow ||
        Date.parse(order.createdAt) >= admissionWindow.since || admissionWindow.historicalOrderIds.has(order.id);
    const auto = config.autoAdmit?.enabled ? { maxPerDay: config.autoAdmit.maxPerDay ?? config.maxDraftPullRequestsPerDay, systemOrders: config.autoAdmit.systemOrders === true } : undefined;
    const isMapped = (orderId: string, revision: string) => config.orders.some(m => m.id === orderId && m.revision === revision);
    /** An explicitly mapped id never falls back to automatic admission, even after an edit. */
    /** System self-heal orders need autoAdmit.systemOrders and an exact template match; owner orders are unchanged. */
    const autoEligible = (order: CompanyOrder) => !!auto && admittedWithinWindow(order) && !config.orders.some(m => m.id === order.id) &&
        (isSelfHealOrder(order) ? auto.systemOrders && isValidSelfHealOrder(order) : true);
    /** Infrastructure retry index the factory may admit now: only when the API
     * readiness check passes; otherwise the latest admitted attempt (idempotent). */
    const apiReady = async () => { const read = (store as { apiBudgetStatus?: (o: string) => Promise<{ paidAdmissionReady?: boolean }> }).apiBudgetStatus; if (typeof read !== "function") return false; try { return (await read.call(store, owner)).paidAdmissionReady === true; } catch { return false; } };
    const retryIndex = async (order: CompanyOrder, jobs?: readonly FactoryJob[]) => { const p = await project(), base = companyOrderJob(order, p, config.reservations.discover), revision = (base.payload!.companyOrder as { revision: string }).revision;
        const list = jobs ?? await store.list(owner), next = companyOrderRetryAttempt(list, ownerKey, order.id, revision, { creditAvailable: deps.creditProviderAvailable === true });
        if (next === 0) return 0; const admitted = list.some(j => j.ownerKey === ownerKey && j.kind === "discover" && j.key === companyOrderJob(order, p, 1, next).key);
        return admitted || await apiReady() ? next : next - 1; };
    const retries = new Map<string, number>();
    const resolve = async (order: CompanyOrder, retry = 0) => { const p = await project(), input = companyOrderJob(order, p, config.reservations.discover, retry), revision = (input.payload!.companyOrder as {
        revision: string;
    }).revision; const mapping = config.orders.find(m => m.id === order.id && m.revision === revision);
        if (mapping && !admittedWithinWindow(order)) throw Error("FACTORY_OPERATOR_ORDER_BEFORE_ACTIVATION");
        if (mapping)
        return { input, revision, mapping }; if (autoEligible(order))
        return { input, revision, mapping: undefined }; throw Error("FACTORY_OPERATOR_ORDER_NOT_MAPPED"); };
    const admissionKey = (inputKey: string) => `factory-admission:${hash([owner, inputKey])}`;
    // Admission receipts survive provider switches and month boundaries: every
    // other provider ledger and read-only history source is consulted.
    const otherHistory = [...(deps.priorLedgers ?? []).filter(l => l !== credits.ledger).map(l => (key: string) => l.reservation(key)), ...(deps.admissionHistory ?? [])];
    const otherAdmission = async (key: string) => { for (const read of otherHistory) { const row = await read(key); if (row) return row; } return null; };
    const settledAdmission = async (inputKey: string) => {
        if (await credits.ledger.settledReceipt(admissionKey(inputKey)).then(() => true, () => false)) return true;
        return (await otherAdmission(admissionKey(inputKey)))?.status === "settled";
    };
    /** Config reservation (discover + build + review) is the ceiling; a lower measured average is preferred. */
    const orderEstimateMicroUsd = async () => { const ceiling = (config.reservations.discover + config.reservations.build + config.reservations.review) * 10000;
        const measured = await deps.pacer!.estimate("self_heal_order").catch(() => ceiling); return Math.min(ceiling, measured); };
    const paceAdmits = async () => { if (!deps.pacer) return true; try { return (await deps.pacer.allow("standard", "self_heal_order", await orderEstimateMicroUsd())).allowed; } catch { return false; } };
    const readMainOrder = async (requestOwner: string, id: string) => { if (requestOwner !== owner)
        throw Error("FACTORY_OPERATOR_OWNER_MISMATCH"); return (await orders()).find(o => o.id === id); };
    const admitWithinCredits = async (requestOwner: string, input: FactoryJobInput) => {
        if (requestOwner !== owner)
            throw Error("FACTORY_OPERATOR_OWNER_MISMATCH");
        const source = input.payload?.companyOrder as {
            orderId?: string;
        } | undefined;
        const order = source?.orderId ? await readMainOrder(owner, source.orderId) : undefined;
        if (!order)
            throw Error("FACTORY_OPERATOR_ORDER_REQUIRED");
        const requestedRetry = (source as { retry?: unknown }).retry ?? 0;
        if (requestedRetry !== 0 && requestedRetry !== await retryIndex(order))
            throw Error("FACTORY_OPERATOR_ADMISSION_MISMATCH");
        const resolved = await resolve(order, requestedRetry as number), expected = resolved.input;
        if (hash(input) !== hash(expected))
            throw Error("FACTORY_OPERATOR_ADMISSION_MISMATCH");
        const state = await store.status(owner);
        if (!state.configured)
            throw Error(FACTORY_MONTH_CLOSED);
        if (state.paused)
            throw Error("FACTORY_OPERATOR_PAUSED");
        // New admissions wait for the daily credit pace before any credit hold.
        if (deps.pacer && !(await settledAdmission(expected.key)) && !(await paceAdmits()))
            throw Error("FACTORY_OPERATOR_DAILY_CREDIT_PACE");
        // New automatic admissions honor both daily caps before any credit hold.
        if (!resolved.mapping && auto && !(await settledAdmission(expected.key))) {
            const jobs = await store.list(owner), at = now();
            if (countDraftPullRequestsTodaySafe(jobs, at, ownerKey) >= config.maxDraftPullRequestsPerDay)
                throw Error("FACTORY_OPERATOR_DAILY_DRAFT_PR_LIMIT");
            let admittedToday: number;
            try { admittedToday = countAutoAdmissionsToday(jobs, at, ownerKey, isMapped); } catch { admittedToday = Number.POSITIVE_INFINITY; }
            if (admittedToday >= auto.maxPerDay)
                throw Error("FACTORY_OPERATOR_DAILY_AUTO_ADMISSION_LIMIT");
        }
        const key = admissionKey(expected.key), requestSha256 = hash(expected), maximumMicroUsd = (config.reservations.build + config.reservations.review) * 10000;
        // An admission already recorded on another provider's ledger is never
        // admitted again here: settled -> return that job; held -> unconfirmed.
        const elsewhere = await otherAdmission(key);
        // An admission hold never calls a provider. Its fate is decided from the
        // queue alone: job present -> settle at 0; job absent -> release the hold.
        const queued = async () => (await store.list(owner)).filter(j => j.ownerKey === ownerKey && j.key === expected.key && j.projectId === config.projectId && j.kind === "discover");
        const noProviderEvidence = `factory-admission-no-provider:${hash([owner, expected.key])}`;
        // An already-settled admission whose job is queued is returned as-is,
        // before reserve(): job input fields derived from config (reservations,
        // payload shape) may have changed since it was admitted, and re-reserving
        // the same key with a different request hash is CREDIT_IDEMPOTENCY_CONFLICT,
        // which quarantined every scheduling sweep. No new hold, no provider call.
        if (!elsewhere) {
            const prior = await credits.ledger.reservation(key);
            if (prior && prior.status === "settled") {
                const found = await queued();
                if (found.length === 1) return found[0];
                throw Error("FACTORY_OPERATOR_ADMISSION_RECEIPT_UNAVAILABLE");
            }
            // Same for an interrupted (stale) hold: decide it from the queue first.
            if (prior && prior.status === "reserved" && now().getTime() - Date.parse((prior as { createdAt?: string }).createdAt ?? "") >= STALE_ADMISSION_HOLD_MS) {
                const found = await queued();
                if (found.length === 1) { await credits.ledger.settle({ key, actualMicroUsd: 0, evidenceId: noProviderEvidence }); return found[0]; }
                if (found.length !== 0) throw Error("FACTORY_OPERATOR_ADMISSION_RECEIPT_UNAVAILABLE");
                await credits.ledger.releaseUndispatched(key, (prior as { createdAt: string }).createdAt);
            }
        }
        // A month that is only half open refuses at the queue, after the hold was made. Asked first, no hold is ever made.
        if (!elsewhere) {
            const month = await (store as { apiBudgetStatus?: (o: string) => Promise<{ reason?: string }> }).apiBudgetStatus?.(owner);
            if (factoryMonthClosed(month?.reason)) throw Error(FACTORY_MONTH_CLOSED);
        }
        let reservation = elsewhere ? { admitted: false as const, reservation: elsewhere } : await credits.ledger.reserve({ key, consumer: "factory", requestSha256, maximumMicroUsd });
        if (!elsewhere && !reservation.admitted && reservation.reservation.status === "reserved"
            && now().getTime() - Date.parse((reservation.reservation as { createdAt?: string }).createdAt ?? "") >= STALE_ADMISSION_HOLD_MS) {
            // A hold left by an earlier interrupted admission on THIS ledger (old
            // enough that no concurrent admission can still be enqueuing it).
            const found = await queued();
            if (found.length === 1) { await credits.ledger.settle({ key, actualMicroUsd: 0, evidenceId: noProviderEvidence }); return found[0]; }
            if (found.length !== 0) throw Error("FACTORY_OPERATOR_ADMISSION_RECEIPT_UNAVAILABLE");
            await credits.ledger.releaseUndispatched(key, (reservation.reservation as { createdAt: string }).createdAt);
            reservation = await credits.ledger.reserve({ key, consumer: "factory", requestSha256, maximumMicroUsd });
        }
        if (!reservation.admitted) {
            if (reservation.reservation.status !== "settled")
                throw Error("FACTORY_OPERATOR_ADMISSION_UNCONFIRMED");
            const matches = await queued();
            if (matches.length !== 1)
                throw Error("FACTORY_OPERATOR_ADMISSION_RECEIPT_UNAVAILABLE");
            return matches[0];
        }
        // If enqueue acknowledgement is lost, leave this exact hold untouched. No
        // automatic replay/reconciliation and no fabricated provider receipt.
        try {
            const job = await store.enqueue(owner, expected);
            if (job.ownerKey !== ownerKey || job.key !== expected.key || job.projectId !== config.projectId || job.kind !== "discover")
                throw Error("FACTORY_OPERATOR_ADMISSION_UNVERIFIED");
            await credits.ledger.settle({ key, actualMicroUsd: 0, evidenceId: noProviderEvidence });
            return job;
        } catch (error) {
            let released = false;
            // No provider call is ever made here, so this hold must NOT become
            // `unknown` (that blocks every Office and factory admission). Decide it
            // from the queue: present -> settle at 0; absent -> release. If the queue
            // is unreadable the hold stays `reserved` (it only blocks this order and
            // is resolved by the branch above on the next sweep).
            try {
                const found = await queued();
                if (found.length === 1) await credits.ledger.settle({ key, actualMicroUsd: 0, evidenceId: noProviderEvidence });
                else if (found.length === 0) released = (await credits.ledger.releaseUndispatched(key, (reservation.reservation as { createdAt: string }).createdAt)).released;
            } catch { /* leave the exact hold `reserved`; never fabricate a receipt */ }
            // Certainly not admitted and nothing left behind: the real reason is said, when it is one of our own codes.
            const code = errorCode(error);
            if (released && code?.startsWith("FACTORY_")) throw Error(code);
            throw Error("FACTORY_OPERATOR_ADMISSION_UNCONFIRMED");
        }
    };
    const actionsLane = deps.checkLane === "actions";
    const readAcceptance = config.orders.length || actionsLane ? createRoleAcceptanceArtifactReader({
        apiRequest: deps.githubRequest, download: deps.download, archiveHosts: config.archiveHosts,
        allowGitHubResultsAzureHosts: config.allowGitHubResultsAzureHosts, now: () => now().getTime(),
    }) : undefined;
    const model = { request: deps.modelRequest, apiPrice: deps.apiPrice, model: credits.pricing.model, inputNanoUsdPerToken: credits.pricing.inputNanoUsdPerToken, outputNanoUsdPerToken: credits.pricing.outputNanoUsdPerToken, pricingValidUntil: credits.pricing.validUntil, maxInputTokens: config.maxInputTokens, now };
    const buildModel = model.model === "gpt-6-astra" ? { ...model, reasoningEffort: "low" as const } : model;
    // Provider routes: OpenAI first, then Claude; or Claude alone when the
    // OpenAI shared credit could not be admitted at startup. Undefined keeps
    // the exact single-provider behavior.
    const claudeModel = (pricing: Credits["pricing"], request: (url: string, init: RequestInit) => Promise<Response>) => ({ request, model: pricing.model, inputNanoUsdPerToken: pricing.inputNanoUsdPerToken, outputNanoUsdPerToken: pricing.outputNanoUsdPerToken, pricingValidUntil: pricing.validUntil, maxInputTokens: config.maxInputTokens, now, effort: "high" as const });
    const claudeRoute: FactoryModelRoute | undefined = deps.provider === "anthropic" ? { provider: "anthropic", ledger: credits.ledger, model: claudeModel(credits.pricing, deps.modelRequest), historyLedgers: [...(deps.priorLedgers ?? [])], ...(deps.anthropicApiAuthority ? { apiAuthority: deps.anthropicApiAuthority } : {}) }
        : deps.fallback ? { provider: "anthropic", ledger: deps.fallback.ledger, model: claudeModel(deps.fallback.pricing, deps.fallback.request), ...(deps.anthropicApiAuthority ? { apiAuthority: deps.anthropicApiAuthority } : {}) } : undefined;
    const routesFor = (openAiModel: typeof model): FactoryModelRoute[] | undefined => deps.provider === "anthropic" ? [claudeRoute!]
        : claudeRoute ? [{ provider: "openai", ledger: credits.ledger, model: openAiModel }, claudeRoute] : undefined;
    const draftsToday = async (at: Date, signal?: AbortSignal) => { signal?.throwIfAborted(); return countDraftPullRequestsToday(await store.list(owner), at, ownerKey); };
    const dockerChecks = actionsLane ? undefined : deps.dockerChecks ?? createAsistenteFactoryDockerChecks({
        nodeRunner: createDockerFactoryRunner({ image: FACTORY_ASISTENTE_NODE_IMAGE, timeoutMs: 300000 }),
        browserRunner: createDockerFactoryRunner({ image: FACTORY_ASISTENTE_BROWSER_IMAGE, timeoutMs: 300000, shmSize: "256m" }),
    });
    const preflight = async (signal: AbortSignal = AbortSignal.timeout(30000)) => {
        // The Actions lane verifies its workflow identity per build, before any credit.
        if (!dockerChecks) return;
        await project();
        await orders();
        await dockerChecks.preflight(signal);
        signal.throwIfAborted();
        const ref = (await client.git.getRef({ owner: "robertmanzanillag-jpg", repo: "blackops-reminder", ref: `heads/${config.baseBranch}` })).data;
        if (ref.ref !== `refs/heads/${config.baseBranch}` || !sha.safeParse(ref.object?.sha).success)
            throw Error("FACTORY_OPERATOR_GITHUB_PREFLIGHT_FAILED");
        await dockerChecks.verifyBaseFingerprint({ client, baseSha: ref.object.sha, testPaths: [], signal });
        const minimumCredit = (config.reservations.build + config.reservations.review) * 10000;
        assertFactoryCreditReady(await credits.ledger.status(), minimumCredit, credits.pricing.validUntil, now().getTime());
        signal.throwIfAborted();
    };
    const build = createAsistenteFactoryBuild({ ledger: credits.ledger, githubRequest: deps.githubRequest, model: buildModel, baseBranch: config.baseBranch, writeRoots: config.writeRoots, maxFilesPerOrder: config.maxFilesPerOrder, dailyDraftLimit: { maxPerDay: config.maxDraftPullRequestsPerDay, countToday: draftsToday }, ...(config.checks ? { checks: config.checks } : {}), ...(dockerChecks ? { dockerChecks } : {}), maxOutputTokens: config.maxOutputTokens, readAcceptance, now, routes: routesFor(buildModel) });
    const review = createAsistenteIndependentReview({ ledger: credits.ledger, model, load: createAsistenteReviewSourceLoader(client, { writeRoots: config.writeRoots, maxFilesPerOrder: config.maxFilesPerOrder }), now, maxOutputTokens: Math.min(config.maxOutputTokens, 4096), routes: routesFor(model) });
    const selectFiles = createFactoryOrderFileSelector({ ledger: credits.ledger, model, routes: routesFor(model), roots: config.writeRoots, maxFiles: config.maxFilesPerOrder, maxOutputTokens: config.maxOutputTokens,
        listPaths: (baseSha, signal) => listFactorySelectablePaths(client, baseSha, config.writeRoots, signal),
        readText: async (baseSha, path, signal) => { signal.throwIfAborted(); const data = (await client.repos.getContent({ owner: "robertmanzanillag-jpg", repo: "blackops-reminder", path, ref: baseSha })).data as { encoding?: string; content?: string; size?: number };
            if (Number.isSafeInteger(data.size) && data.size! > 200000) throw Error("FACTORY_SELECTION_SOURCE_TOO_LARGE");
            if (data.encoding !== "base64" || typeof data.content !== "string" || !Number.isSafeInteger(data.size)) throw Error("FACTORY_SELECTION_SOURCE_INVALID");
            const bytes = Buffer.from(data.content.replace(/\s/g, ""), "base64"); if (bytes.length !== data.size) throw Error("FACTORY_SELECTION_SOURCE_INVALID");
            return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes); },
        previousSelection: async (orderId, revision) => previousCompanyOrderSelection(await store.list(owner), ownerKey, orderId, revision) });
    const discover = createCompanyOrderDiscovery({ readMainOrder: id => readMainOrder(owner, id), resolveHead: async (repo, signal) => { signal.throwIfAborted(); if (repo !== ASISTENTE_REPOSITORY)
            throw Error("FACTORY_OPERATOR_REPOSITORY_INVALID"); return (await client.git.getRef({ owner: "robertmanzanillag-jpg", repo: "blackops-reminder", ref: `heads/${config.baseBranch}` })).data.object.sha; }, inspectOrder: async (order, baseSha, signal, budget) => { signal.throwIfAborted(); const { mapping, revision } = await resolve(order); if (!mapping) {
            // Automatic order: current head of the base branch, code-owned generic
            // scenario, and a validated, persisted file selection. The order text is
            // requirements only; scope, kind and acceptance are enforced here.
            const selected = await selectFiles({ orderId: order.id, revision, orderText: order.text, baseSha, maxCostCents: budget.maxCostCents, signal, ...(budget.retry ? { retry: budget.retry } : {}) });
            if (selected.status !== "selected") return { blocked: selected.reason, costCents: selected.costCents };
            return { kind: selected.kind, regressionScenarioId: COMPANY_ORDER_CHECKS_ID, sourcePaths: selected.paths, costCents: selected.costCents, ...(selected.modelProvider ? { modelProvider: selected.modelProvider } : {}) };
        } if (baseSha !== mapping.baseSha)
            throw Error("FACTORY_OPERATOR_ACCEPTANCE_BASE_CHANGED"); return { kind: mapping.kind, regressionScenarioId: mapping.scenarioId, sourcePaths: [...mapping.paths] }; } });
    /** Safe schedule summary: decision codes and counts only (no ids, text or amounts). */
    const logSchedule = (rows: readonly CompanyOrder[], decide: (order: CompanyOrder) => string) => { const reasons: Record<string, number> = {};
        for (const order of rows) { if (order.doneAt) continue; const code = decide(order); reasons[code] = (reasons[code] ?? 0) + 1; }
        deps.log?.(`Factory schedule: ${JSON.stringify({ open: Object.values(reasons).reduce((a, b) => a + b, 0), reasons })}`); };
    const ineligibleCode = (order: CompanyOrder) => { const c = classifyCompanyOrderAdmission(order, undefined); return c === "self_heal_order" || c === "auto_admit_disabled" ? "ineligible" : c; };
    const schedule = createFactoryCompanyOrderScheduler({ owner, project, readOrders: async () => { const rows = await orders(), jobs = await store.list(owner), at = now();
            if (countDraftPullRequestsTodaySafe(jobs, at, ownerKey) >= config.maxDraftPullRequestsPerDay) { logSchedule(rows, () => "draft_pr_cap"); return []; }
            // Daily credit pace reached: no new admission today (already admitted jobs continue).
            if (!(await paceAdmits())) { logSchedule(rows, () => "daily_credit_pace"); return []; }
            retries.clear();
            for (const order of rows) { try { const n = await retryIndex(order, jobs); if (n) retries.set(order.id, n); } catch { /* ineligible */ } }
            const explicit = rows.filter(o => admittedWithinWindow(o) && config.orders.some(m => m.id === o.id)).sort(newestFirst);
            if (!auto) { logSchedule(rows, o => explicit.includes(o) ? "mapped" : "auto_admit_disabled"); return explicit; }
            let admittedToday: number;
            try { admittedToday = countAutoAdmissionsToday(jobs, at, ownerKey, isMapped); } catch { admittedToday = Number.POSITIVE_INFINITY; }
            const p = await project(), automatic: CompanyOrder[] = [], decided = new Map<string, string>();
            for (const order of rows.filter(autoEligible).sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt) || a.id.localeCompare(b.id))) {
                let input: FactoryJobInput;
                try { input = companyOrderJob(order, p, config.reservations.discover, retries.get(order.id) ?? 0); } catch { decided.set(order.id, ineligibleCode(order)); continue; } // Ineligible (Kong, closed, too long, no engineering assignee).
                // Recent admissions stay visible so a pending one stops the scan;
                // older settled admissions are history and never re-admitted.
                if (jobs.some(j => j.ownerKey === ownerKey && j.kind === "discover" && j.key === input.key)) { automatic.push(order); decided.set(order.id, "already_admitted"); continue; }
                if (await settledAdmission(input.key)) { decided.set(order.id, "settled"); continue; }
                if (admittedToday < auto.maxPerDay) { automatic.push(order); decided.set(order.id, retries.get(order.id) ? "retry_eligible" : "admissible"); }
                else decided.set(order.id, "daily_auto_admission_limit");
            }
            logSchedule(rows, o => explicit.includes(o) ? "mapped" : decided.get(o.id) ?? (!admittedWithinWindow(o) ? "before_since"
                : isSelfHealOrder(o) && !auto.systemOrders ? "not_system_allowed" : isSelfHealOrder(o) ? "invalid_self_heal" : "not_eligible"));
            return [...explicit, ...automatic]; }, ordering: "as-read", retryFor: order => retries.get(order.id) ?? 0, ledger: credits.ledger, reservationCents: config.reservations.discover, admit: admitWithinCredits });
    // Reconciliation sweep over verified, recorded draft PRs: crash-safe because
    // every (factory job, head) maps to one permanent office idempotency key.
    const reviewSweep = deps.enqueueOfficeReview ? createFactoryOfficeReviewSweep({ owner, maxPerDay: config.maxDraftPullRequestsPerDay, enqueue: deps.enqueueOfficeReview,
        readProposals: async () => {
            const [jobs, projects] = await Promise.all([store.list(owner), store.projects(owner)]);
            return readFactoryOrderProposals({ owner, jobs, projects, getCompletedJob: (key, id) => store.getCompletedJob(key, id), getRecoveredBuild: deps.recoveryPrevious, now: now().getTime() });
        } }) : undefined;
    const scheduleWithReviews = async (requestOwner: string) => {
        if (requestOwner !== owner)
            throw Error("FACTORY_OPERATOR_OWNER_MISMATCH");
        // A review handoff failure never blocks or quarantines order scheduling.
        if (reviewSweep) await reviewSweep().catch(() => { deps.log?.("Factory office review handoff unconfirmed; it will be reconciled on the next sweep."); });
        // Same isolation: a career scoring failure never blocks or quarantines scheduling.
        if (deps.scoreOfficeCareers) await deps.scoreOfficeCareers().catch(() => { deps.log?.("Factory career scoring unconfirmed; it will be reconciled on the next sweep."); });
        // Same isolation: recording self-heal evidence never blocks scheduling.
        if (deps.syncSelfHeal) await deps.syncSelfHeal().catch(() => { deps.log?.("Office self-heal evidence unconfirmed; it will be reconciled on the next sweep."); });
        return schedule(requestOwner);
    };
    return { owner, store, reservationCents: config.reservations.discover, readMainOrder, admitWithinCredits, reviewSweep, preflight,
        async createFactoryWorkerOptions() { await project(); return createTrustedFactoryProposalWorkerOptions({ owner, store, now, recoveryPrevious:deps.recoveryPrevious, reservations: config.reservations, scheduleCompanyOrders: scheduleWithReviews, stages: { discover, build, review, simulate: async (p, state, context) => {
            if (!state.candidate || p.id !== config.projectId || p.repo !== ASISTENTE_REPOSITORY) throw Error("FACTORY_OPERATOR_CANDIDATE_REQUIRED");
            if (!dockerChecks) {
                const urls = state.evidence.filter(e => e.kind === "tests" && e.passed && e.headSha === state.candidate!.headSha && e.baseSha === state.candidate!.baseSha)
                    .flatMap(e => e.artifactIds).filter(id => /^https:\/\/github\.com\/robertmanzanillag-jpg\/blackops-reminder\/actions\/runs\/[1-9][0-9]*$/.test(id));
                if (urls.length !== 1) throw Error("FACTORY_OPERATOR_RUN_UNVERIFIED");
                return { costCents: 0, evidence: await deps.readUi!({ projectId: p.id, baseSha: state.candidate.baseSha, headSha: state.candidate.headSha,
                    runId: Number(urls[0].split("/").pop()), signal: context.signal }) };
            }
            const tests = state.evidence.filter(e => e.kind === "tests" && e.passed && e.warnings.length === 0 &&
                e.projectId === p.id && e.headSha === state.candidate!.headSha && e.baseSha === state.candidate!.baseSha);
            if (tests.length !== 1 || !Array.isArray(state.candidate.changedFiles)) throw Error("FACTORY_OPERATOR_DOCKER_EVIDENCE_REQUIRED");
            const preparedCandidate = readAsistenteDockerCandidateIdentity(tests[0].artifactIds, {
                repository: p.repo, baseSha: state.candidate.baseSha, headSha: state.candidate.headSha,
                changedFiles: state.candidate.changedFiles,
            });
            return { costCents: 0, evidence: await dockerChecks.simulateCandidate({
                client, candidate: preparedCandidate, tests: tests[0], projectId: p.id,
                signal: context.signal, now,
            }) };
        } } }); }
    };
}
/** Startup OpenAI credit conditions that switch the run to Claude: the credit
 * is unavailable, expired, exhausted or uncertain, the config is missing, or
 * the key is missing. Integrity failures (corrupt/mismatched/unprovisioned
 * ledger, invalid config) halt instead of switching providers. */
const OPENAI_STARTUP_FALLBACK_CODES = new Set([
    "FACTORY_OPERATOR_CREDIT_UNAVAILABLE", "FACTORY_OPERATOR_CREDIT_UNCERTAIN", "FACTORY_OPERATOR_CREDIT_EXPIRED",
    "FACTORY_OPERATOR_CREDIT_OVERRUN", "FACTORY_OPERATOR_CREDIT_INSUFFICIENT", "FACTORY_OPERATOR_PRICING_EXPIRED",
    "CREDIT_RUNTIME_CONFIGURATION_REQUIRED", "CREDIT_NOT_INITIALIZED", "CREDIT_EXPIRED", "FACTORY_OPENAI_CREDENTIAL_REQUIRED",
    "FACTORY_OPENAI_PROVIDER_COOLDOWN",
]);
/** An admission reserve -> enqueue -> settle takes seconds; a `reserved`
 * admission hold older than this belongs to an interrupted run. */
export const STALE_ADMISSION_HOLD_MS = 15 * 60 * 1000;
const errorCode = (error: unknown) => { try { const m = error instanceof Error ? Object.getOwnPropertyDescriptor(error, "message")?.value : undefined; return typeof m === "string" && /^[A-Z][A-Z0-9_]{2,99}$/.test(m) ? m : undefined; } catch { return undefined; } };
/** Provider selection at startup. OpenAI stays first whenever its shared
 * credit admits the job's worst case; on a fallback condition Claude runs the
 * job alone under its own ledger, which must itself pass the same admission
 * checks (fail closed over cap). Without the Claude flag/key, OpenAI errors
 * propagate exactly as before. Logs carry only code-owned codes. */
export async function resolveFactoryModelCredits(input: { env: NodeJS.ProcessEnv; now: () => Date; requiredMicroUsd: number;
    /** createRequest is separate so a missing OpenAI key still leaves the
     * loaded OpenAI ledger available as admission history. */
    loadOpenAi: () => Promise<{ credits: Credits; apiPrice?: FactoryApiPrice; createRequest: () => (url: string, init: RequestInit) => Promise<Response> }>;
    loadAnthropic: () => Promise<{ credits: Credits; modelRequest: (url: string, init: RequestInit) => Promise<Response> }>;
    log?: (message: string) => void;
    /** Active persisted out-of-credit flags (server/ai-provider-credit-cooldown). */
    cooldowns?: Partial<Record<"openai" | "anthropic", { reason: string; until: string }>>; }) {
    const { factoryAnthropicFallbackEnabled } = await import("./software-factory-anthropic-ledger");
    const enabled = factoryAnthropicFallbackEnabled(input.env);
    let openAi: { credits: Credits; apiPrice?: FactoryApiPrice; modelRequest: (url: string, init: RequestInit) => Promise<Response> } | undefined, openAiLedger: Credits["ledger"] | undefined, openAiError: unknown;
    try {
        const loaded = await input.loadOpenAi();
        openAiLedger = loaded.credits.ledger;
        // OpenAI said "out of credit" recently: go straight to Claude until the
        // cooldown expires (then this job probes OpenAI again).
        if (enabled && input.cooldowns?.openai) throw Error("FACTORY_OPENAI_PROVIDER_COOLDOWN");
        assertFactoryCreditReady(await loaded.credits.ledger.status(), input.requiredMicroUsd, loaded.credits.pricing.validUntil, input.now().getTime());
        openAi = { credits: loaded.credits, modelRequest: loaded.createRequest(), ...(loaded.apiPrice?{apiPrice:loaded.apiPrice}:{}) };
    } catch (error) {
        if (!enabled || !OPENAI_STARTUP_FALLBACK_CODES.has(errorCode(error) ?? "")) throw error;
        openAiError = error;
    }
    if (!enabled) return { provider: "openai" as const, credits: openAi!.credits, modelRequest: openAi!.modelRequest, ...(openAi!.apiPrice?{apiPrice:openAi!.apiPrice}:{}) };
    if (openAiError === undefined) {
        // OpenAI admitted: Claude is the per-call fallback. A Claude setup
        // failure never blocks the OpenAI path.
        try {
            const claude = await input.loadAnthropic();
            // Claude is out of credit: OpenAI alone; the Claude ledger stays as
            // read-only history so a key is never replayed across providers.
            if (input.cooldowns?.anthropic) { input.log?.("Factory Claude fallback paused (ANTHROPIC_CREDIT_EXHAUSTED cooldown); OpenAI only."); return { provider: "openai" as const, credits: openAi!.credits, modelRequest: openAi!.modelRequest, ...(openAi!.apiPrice?{apiPrice:openAi!.apiPrice}:{}), priorLedgers: [claude.credits.ledger] }; }
            return { provider: "openai" as const, credits: openAi!.credits, modelRequest: openAi!.modelRequest, ...(openAi!.apiPrice?{apiPrice:openAi!.apiPrice}:{}), fallback: { ledger: claude.credits.ledger, pricing: claude.credits.pricing, request: claude.modelRequest }, priorLedgers: [claude.credits.ledger] };
        } catch (error) { input.log?.(`Factory Claude fallback unavailable (${errorCode(error) ?? "FACTORY_ANTHROPIC_FALLBACK_UNAVAILABLE"}); continuing with OpenAI only.`); return { provider: "openai" as const, credits: openAi!.credits, modelRequest: openAi!.modelRequest, ...(openAi!.apiPrice?{apiPrice:openAi!.apiPrice}:{}) }; }
    }
    if (input.cooldowns?.anthropic) throw Error("FACTORY_ALL_PROVIDERS_CREDIT_EXHAUSTED");
    // Surface the real code-owned cause (never exception text or data).
    const claude = await input.loadAnthropic().catch(error => { const code = errorCode(error); throw Error(code && /^(?:FACTORY_ANTHROPIC_|CREDIT_)/.test(code) ? (code.startsWith("CREDIT_") ? `FACTORY_ANTHROPIC_${code}` : code) : "FACTORY_ANTHROPIC_FALLBACK_UNAVAILABLE"); });
    try { assertFactoryCreditReady(await claude.credits.ledger.status(), input.requiredMicroUsd, claude.credits.pricing.validUntil, input.now().getTime()); }
    catch (error) { throw Error(`FACTORY_ANTHROPIC_${(errorCode(error) ?? "CREDIT_UNAVAILABLE").replace(/^FACTORY_OPERATOR_/, "")}`); }
    input.log?.(`Factory OpenAI credit unavailable (${errorCode(openAiError)}); this run uses the Claude fallback ledger.`);
    return { provider: "anthropic" as const, credits: claude.credits, modelRequest: claude.modelRequest, priorLedgers: openAiLedger ? [openAiLedger] : [] };
}
async function privateFile(value: string | undefined, max: number) {
    if (!value || !path.isAbsolute(value))
        throw Error("FACTORY_OPERATOR_PRIVATE_PATH_REQUIRED");
    // Both dist/*.cjs and the TypeScript source live one level below the repository.
    // The CommonJS bundle has __dirname but no import.meta.url.
    const moduleDir = typeof __dirname === "string" ? __dirname : path.dirname(fileURLToPath(import.meta.url));
    const resolved = await realpath(value), repo = await realpath(path.resolve(moduleDir, ".."));
    if (resolved === repo || resolved.startsWith(repo + path.sep) || (await lstat(value)).isSymbolicLink())
        throw Error("FACTORY_OPERATOR_PRIVATE_PATH_INVALID");
    const stat = await lstat(resolved);
    if (!stat.isFile() || stat.size > max)
        throw Error("FACTORY_OPERATOR_PRIVATE_FILE_INVALID");
    const text = await readFile(resolved, "utf8");
    if (Buffer.byteLength(text) > max)
        throw Error("FACTORY_OPERATOR_PRIVATE_FILE_INVALID");
    return text;
}
export async function configuredOperatorConfig(env: NodeJS.ProcessEnv) {
    const inline = env.SOFTWARE_FACTORY_OPERATOR_CONFIG_JSON?.trim();
    const filePath = env.SOFTWARE_FACTORY_OPERATOR_CONFIG?.trim();
    if (inline && Buffer.byteLength(inline) > 65_536) throw Error("FACTORY_OPERATOR_PRIVATE_FILE_INVALID");
    const raw = inline || (filePath ? await privateFile(filePath, 65_536) : undefined);
    if (raw) {
        try { return applyFactoryOperatorActivationWindow(applyFactoryOperatorEnvOverride(JSON.parse(raw), env), env); }
        catch (error) { throw Error(errorCode(error) === "FACTORY_OPERATOR_ACTIVATION_TIME_REQUIRED" ? "FACTORY_OPERATOR_ACTIVATION_TIME_REQUIRED" : "FACTORY_OPERATOR_CONFIGURATION_INVALID"); }
    }
    if (env.SOFTWARE_FACTORY_ENABLED !== "true") throw Error("FACTORY_OPERATOR_PRIVATE_PATH_REQUIRED");
    const owner = env.SOFTWARE_FACTORY_OWNER_ID?.trim() || env.DEFAULT_USER_ID?.trim();
    const since = env.SOFTWARE_FACTORY_AUTOSTART_SINCE?.trim();
    if (!owner) throw Error("FACTORY_OPERATOR_OWNER_MISMATCH");
    if (!since || !z.string().datetime().safeParse(since).success) throw Error("FACTORY_OPERATOR_ACTIVATION_TIME_REQUIRED");
    return buildDefaultAsistenteOperatorConfig(owner, since);
}
async function installed(store: Store) {
    const env = { ...process.env }, now = () => new Date();
    const config = await configuredOperatorConfig(env);
    if ((env.SOFTWARE_FACTORY_OWNER_ID && env.SOFTWARE_FACTORY_OWNER_ID !== config.owner) || env.DEFAULT_USER_ID !== config.owner)
        throw Error("FACTORY_OPERATOR_OWNER_MISMATCH");
    // Persisted out-of-credit flags shared with the office (read failure = none;
    // each ledger still fails closed on its own).
    const cooldown = await import("./ai-provider-credit-cooldown");
    const cooldownStore = env.AGENT_COUNCIL_STORAGE === "postgres" ? await getCouncilStore() : undefined;
    const { factoryAnthropicFallbackEnabled: claudeOn } = await import("./software-factory-anthropic-ledger");
    // Expired OpenAI cooldown: zero-cost probe first; still out of credit = renew and use Claude.
    const cooldowns = cooldownStore ? await cooldown.refreshExpiredOpenAiCooldown({ store: cooldownStore, now, env, claudeEnabled: claudeOn(env),
        active: (await cooldown.readProviderCooldowns(cooldownStore, now())).active, log: message => console.error(message) }) : {};
    if (cooldownStore) {
        const { setFactoryProviderCreditHooks } = await import("./software-factory-model-routes");
        setFactoryProviderCreditHooks({
            onCreditExhausted: async (provider, reason) => { console.error(`[ai-provider-credit-exhausted] ${JSON.stringify({ consumer: "factory", provider, reason })}`); await cooldown.markProviderCreditExhausted(cooldownStore, provider, reason, now(), cooldown.providerCooldownMs(env)); },
            onProviderCompleted: provider => cooldown.clearProviderCooldown(cooldownStore, provider) });
    }
    const selected = await resolveFactoryModelCredits({ env, now, cooldowns, requiredMicroUsd: (config.reservations.build + config.reservations.review) * 10000, log: message => console.error(message),
        loadOpenAi: async () => {
            const credits = env.REPL_ID && !env.OPENAI_SHARED_CREDIT_CONFIG && env.AGENT_COUNCIL_STORAGE === "postgres"
                ? await (await import("./shared-openai-credit-runtime")).loadSharedCreditRuntimeForFactoryReport((await import("./software-factory-ceo-report")).factoryCeoReportCreditEnv(env), now)
                : await loadSharedCreditRuntime(env, now);
            // Monetary gate price: the operator catalog when configured, else the
            // shared-credit pricing (cached input conservatively at the full rate).
            const { configuredFactoryApiPrice, apiEvidenceHash } = await import("./factory-api-invocation");
            const base = { ...credits.pricing, cachedInputNanoUsdPerToken: credits.pricing.inputNanoUsdPerToken };
            const price = env.FACTORY_API_PRICING_CONFIG ? configuredFactoryApiPrice("openai", credits.pricing.model, env.FACTORY_API_PRICING_CONFIG) : { ...base, evidenceSha256: apiEvidenceHash(base) };
            const { createFactoryOpenAiCountTransport, routeFactoryOpenAiRequests } = await import("./software-factory-openai-count");
            return { credits, apiPrice:price, createRequest: () => routeFactoryOpenAiRequests(createFactoryOpenAiTransport(env.SOFTWARE_FACTORY_OPENAI_API_KEY?.trim() || env.OPENAI_API_KEY || "", fetch, { price }), createFactoryOpenAiCountTransport(env.SOFTWARE_FACTORY_OPENAI_API_KEY?.trim() || env.OPENAI_API_KEY || "")) };
        },
        loadAnthropic: async () => {
            const [{ loadAnthropicFactoryRuntime }, { createFactoryAnthropicTransport }] = await Promise.all([import("./software-factory-anthropic-ledger"), import("./software-factory-anthropic")]);
            const modelRequest = createFactoryAnthropicTransport(env.ANTHROPIC_API_KEY?.trim() || "");
            return { credits: await loadAnthropicFactoryRuntime(env, now), modelRequest };
        } });
    const { credits, modelRequest } = selected;
    // Daily credit pacer over the selected ledger; estimates use the office's persisted cost history.
    const { createCreditPacer, councilPacerHistory } = await import("./credit-pacer-runtime");
    const pacer = createCreditPacer({ readSnapshot: () => credits.ledger.paceSnapshot(), env, now: () => now().getTime(),
        readHistory: councilPacerHistory(async () => { const raw = await (await getCouncilStore()).read(config.owner); return raw ? JSON.parse(raw) : {}; }) });
    const githubRequest = env.SOFTWARE_FACTORY_GITHUB_TOKEN || !env.REPL_ID ? createAsistenteGitHubTransport(env.SOFTWARE_FACTORY_GITHUB_TOKEN || "") : await (await import("./software-factory-github-transport")).createReplitAsistenteGitHubTransport();
    let recoveryPool: import('pg').Pool | undefined;
    const recoveryPrevious=async(ownerKey:string,failedId:string,jobId:string)=>{
      if(env.SOFTWARE_FACTORY_STORAGE_BACKEND && env.SOFTWARE_FACTORY_STORAGE_BACKEND!=='postgres')throw Error('FACTORY_RECOVERY_POSTGRES_REQUIRED');
      if(!recoveryPool){const [{Pool},{resolveDatabaseConnectionString}]=await Promise.all([import('pg'),import('./database-url')]);recoveryPool=observePostgresPool(new Pool({connectionString:resolveDatabaseConnectionString(),allowExitOnIdle:true,max:1,connectionTimeoutMillis:10000,statement_timeout:15000,application_name:blackopsApplicationName("factory-asistente")}),{role:"factory-asistente"});}
      const {loadFailedBuildRecovery}=await import('./software-factory-build-recovery');
      return loadFailedBuildRecovery(recoveryPool,ownerKey,failedId,jobId);
    };
    // Default off. When enabled, the factory only enqueues; the office review-only
    // worker (same owner) performs the review under its own credit ledger.
    let enqueueOfficeReview: FactoryOfficeReviewEnqueue | undefined;
    if (env.SOFTWARE_FACTORY_OFFICE_REVIEW_ENABLED === "true") {
        const { createOfficeCloudStore } = await import("./office-cloud-store");
        const office = createOfficeCloudStore();
        enqueueOfficeReview = (owner, input) => office.enqueueFactoryReview(owner, input);
    }
    // Default off. When enabled, the factory reconciles its committed stage rows
    // into the factory engineers' careers through the durable council transaction.
    let scoreOfficeCareers: (() => Promise<unknown>) | undefined;
    if (env.SOFTWARE_FACTORY_OFFICE_CAREERS_ENABLED === "true") {
        const [{ createFactoryCareerSweep }, { getAgentCouncil, setAgentCouncilUser }] = await Promise.all([import("./software-factory-office-careers"), import("./agent-council")]);
        setAgentCouncilUser(config.owner);
        scoreOfficeCareers = createFactoryCareerSweep({ owner: config.owner, council: getAgentCouncil(), readJobs: () => store.list(config.owner) });
    }
    // Default off. When enabled, the factory records each self-heal attempt's chain
    // (factory job -> PR -> independent + office review) on the council ledger.
    let syncSelfHeal: (() => Promise<unknown>) | undefined;
    if (env.OFFICE_SELF_HEAL_ENABLED === "true") {
        const [{ createSelfHealFactorySync }, { getAgentCouncil, setAgentCouncilUser }, { createOfficeCloudStore }, { linkFactoryOfficeReviews }] = await Promise.all([import("./office-self-heal-factory"), import("./agent-council"), import("./office-cloud-store"), import("./software-factory-office-review")]);
        setAgentCouncilUser(config.owner);
        const office = createOfficeCloudStore();
        syncSelfHeal = createSelfHealFactorySync({ owner: config.owner, council: getAgentCouncil(), readJobs: () => store.list(config.owner), readProposals: async () => {
            const [jobs, projects] = await Promise.all([store.list(config.owner), store.projects(config.owner)]);
            const read = await readFactoryOrderProposals({ owner: config.owner, jobs, projects, getCompletedJob: (key, id) => store.getCompletedJob(key, id), getRecoveredBuild: recoveryPrevious, now: now().getTime() });
            let runs: Awaited<ReturnType<typeof office.list>> | undefined;
            try { runs = await office.list(config.owner); } catch { runs = undefined; }
            return { proposals: linkFactoryOfficeReviews(config.owner, read.proposals, runs as any), status: read.status };
        } });
    }
    // Claude spend also counts against the factory's monthly API authority (same reserve/settle path as OpenAI).
    const anthropicApiAuthority = { store: configuredSoftwareFactoryStore, owner: () => config.owner };
    // UI evidence is optional on this line: only build the reader when the operator config names a UI workflow.
    const readUi = config.ui ? createOfficeUiArtifactReader({ apiRequest: githubRequest, download: fetch, archiveHosts: config.archiveHosts, allowGitHubResultsAzureHosts: config.allowGitHubResultsAzureHosts, ...config.ui, now }) : undefined;
    const checkLane = factoryCheckLane(config, env);
    const dockerChecks = checkLane === "docker" && env.SOFTWARE_FACTORY_DOCKER_ORIGIN && env.NODE_ENV === 'production'
        ? (await import('./software-factory-docker-relay')).replitDockerRelay(env.SOFTWARE_FACTORY_DOCKER_ORIGIN,env.SOFTWARE_FACTORY_DOCKER_PAIRING_KEY || '')
        : undefined;
    return createAsistenteOperatorComposition(config, { checkLane, dockerChecks, store, credits, githubRequest, modelRequest, provider: selected.provider, creditProviderAvailable: !cooldowns[selected.provider], anthropicApiAuthority,
        ...("apiPrice" in selected && selected.apiPrice ? {apiPrice:selected.apiPrice}:{}),
        ...("fallback" in selected && selected.fallback ? { fallback: selected.fallback } : {}), ...("priorLedgers" in selected ? { priorLedgers: selected.priorLedgers } : {}),
        // Claude admission rows (any month) count as history even when the
        // fallback is off or failed to load; read-only, never creates the row.
        admissionHistory: selected.provider === "anthropic" ? [] : [async key => (await import("./software-factory-anthropic-ledger")).readAnthropicFactoryReservation(await getCouncilStore(), key)], download: fetch, readUi, recoveryPrevious, enqueueOfficeReview, scoreOfficeCareers, syncSelfHeal, pacer, log: message => console.error(message), now, readOrders: async (owner) => {
            const row = await (await getCouncilStore()).readCompanyOrders(owner);
            if (!row) throw Error("FACTORY_OPERATOR_COUNCIL_MISSING");
            if (!Array.isArray(row.orders)) throw Error("FACTORY_OPERATOR_COUNCIL_INVALID");
            return row.orders; } });
}
export async function createFactoryWorkerOptions({ store }: {
    store: Store;
}) {
    const composition = await installed(store);
    await composition.preflight();
    return composition.createFactoryWorkerOptions();
}
export async function createFactoryOfficeAdmission({ owner, store }: {
    owner: string;
    store: Store;
}) { const composition = await installed(store); if (owner !== composition.owner)
    throw Error("FACTORY_OPERATOR_OWNER_MISMATCH"); await composition.preflight(); return composition; }
/** Startup validation only: no order admission, provider call or configuration mutation. */
export async function preflightFactoryOperator({ store }: {
    store: Store;
}) {
    const composition = await installed(store);
    await composition.preflight();
    const options = await composition.createFactoryWorkerOptions();
    return { ownerConfigured: true, projectId: "asistente", releaseMode: options.releaseMode, discoveryMode: options.discoveryMode };
}

/** Read-only report limits from the existing operator policy. It deliberately
 * does not initialize the code worker, read repository files, or call GitHub. */
export const FACTORY_CEO_REPORT_ONLY_POLICY = Object.freeze({
    reservationCents: 35,
    maxInputTokens: 60_000,
    maxOutputTokens: 4_096,
});

export async function loadFactoryCeoReportPolicy(owner: string, env: NodeJS.ProcessEnv = process.env) {
    if (env.AGENT_COUNCIL_STORAGE !== "postgres") throw Error("FACTORY_CEO_REPORT_POSTGRES_REQUIRED");
    const inline = env.SOFTWARE_FACTORY_OPERATOR_CONFIG_JSON?.trim();
    const privatePath = env.SOFTWARE_FACTORY_OPERATOR_CONFIG?.trim();
    if (!inline && !privatePath) {
        const defaultOwner = env.DEFAULT_USER_ID?.trim();
        const configuredOwner = env.SOFTWARE_FACTORY_OWNER_ID?.trim();
        if (!defaultOwner || owner !== defaultOwner || (configuredOwner && configuredOwner !== owner)) {
            throw Error("FACTORY_OPERATOR_OWNER_MISMATCH");
        }
        return { ...FACTORY_CEO_REPORT_ONLY_POLICY };
    }

    let raw: string;
    if (inline) {
        raw = inline;
        if (Buffer.byteLength(raw) > 65_536) throw Error("FACTORY_OPERATOR_PRIVATE_FILE_INVALID");
    } else {
        raw = await privateFile(privatePath, 65_536);
    }
    let config: ReturnType<typeof validateAsistenteOperatorConfig>;
    try {
        config = validateAsistenteOperatorConfig(applyFactoryOperatorEnvOverride(JSON.parse(raw), env));
    } catch {
        throw Error("FACTORY_OPERATOR_CONFIGURATION_INVALID");
    }
    if (config.owner !== owner || env.SOFTWARE_FACTORY_OWNER_ID !== owner || env.DEFAULT_USER_ID !== owner) {
        throw Error("FACTORY_OPERATOR_OWNER_MISMATCH");
    }
    return {
        reservationCents: config.reservations.review,
        maxInputTokens: config.maxInputTokens,
        maxOutputTokens: Math.min(config.maxOutputTokens, 4096),
    };
}
