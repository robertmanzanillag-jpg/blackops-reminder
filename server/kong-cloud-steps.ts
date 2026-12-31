// What this server may do after a round, each behind its own switch: write one repair, and start or read one run of KONG's tests.
// Nothing here is a new rule: the maker is script/kong-cloud-maker.mjs and the tests are server/kong-api-checks.ts, as they are.
//
// The maker needs no machine: it is one question with one file excerpt, no tools, and its answer is text that this server checks
// before any branch exists. Generated code is never run here; the tests run in a cloud sandbox without any credential.
//
// The reviewer does NOT run here. Its signing key must never be where the maker's key is, so a server that has it refuses to
// write repairs at all. The release review stays apart too: it proves the owner in a way that this server cannot.
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { kongReleaseBranch } from "./kong-release-lane";
import { KONG_API_CHECK_HOLD_MICRO_USD } from "@shared/kong-api-check";
import type { KongCheckMoney } from "./kong-api-checks";
import { diagnoseGitHubTokenEnv } from "./github-token-diagnosis";

type Env = Readonly<Record<string, string | undefined>>;
type Maker = (options: { env: Env; github: unknown; ready: () => Promise<boolean>; generate: (input: { key: string; prompt: string; signal: AbortSignal }) => Promise<string>; syntax: (code: string, file: string) => Promise<void> }) => Promise<{ state: string }>;
/** The tests stop first when Claude's month runs short: below this, what is left is for the reviewer. Watching costs nothing and never stops. */
export const KONG_CHECKS_KEEP_MICRO_USD = 10_000_000;
const absent = (env: Env, names: string[]) => names.filter(name => !env[name]?.trim());
const pricing = ["OFFICE_SHARED_CREDIT_PRICING_MODEL", "OFFICE_SHARED_CREDIT_INPUT_USD_PER_MILLION", "OFFICE_SHARED_CREDIT_OUTPUT_USD_PER_MILLION", "OFFICE_SHARED_CREDIT_PRICING_VALID_UNTIL", "FACTORY_API_PRICING_CONFIG"];

/** The secret, or Replit's existing GitHub connection. Whether it really answers is seen when it is used. */
export const kongGithubPossible = (env: Env) => !!env.KONG_FACTORY_GITHUB_TOKEN?.trim() || !!diagnoseGitHubTokenEnv(env as NodeJS.ProcessEnv).token || (!!(env.REPL_IDENTITY || env.WEB_REPL_RENEWAL) && !!env.REPLIT_CONNECTORS_HOSTNAME);
/** Names only, for the owner. A step that lacks something does nothing. */
export function kongStepsMissing(env: Env): string[] {
  const maker = env.KONG_ROUND_REPAIRS_HERE === "true" ? [...absent(env, ["OPENAI_API_KEY", "DATABASE_URL", ...pricing]), ...(kongGithubPossible(env) ? [] : ["KONG_FACTORY_GITHUB_TOKEN"]), ...(env.KONG_AUTO_REVIEW_SIGNING_KEY ? ["REMOVE_KONG_AUTO_REVIEW_SIGNING_KEY"] : []), ...(env.KONG_CLOUD_WORKER_ENABLED === "true" ? [] : ["KONG_CLOUD_WORKER_ENABLED"]),
    ...(env.KONG_REPAIR_LANE_V2 === "true" ? [] : ["KONG_REPAIR_LANE_V2"]), ...(/^[a-f0-9]{40}$/.test(env.KONG_REPAIR_CHECKER_ENGINE_COMMIT || "") ? [] : ["KONG_REPAIR_CHECKER_ENGINE_COMMIT"]), ...(kongReleaseBranch(env) ? [] : ["KONG_RELEASE_BRANCH"])] : [];
  const checks = env.KONG_ROUND_CHECKS_HERE === "true" ? [...absent(env, ["ANTHROPIC_API_KEY", "DATABASE_URL", "KONG_RELEASE_BRANCH", "OFFICE_ANTHROPIC_MONTHLY_BUDGET_USD"]), ...(kongGithubPossible(env) ? [] : ["KONG_FACTORY_GITHUB_TOKEN"])] : [];
  return [...new Set([...maker, ...checks])];
}

/** Tests are refused, not queued, when Claude's month is nearly spent. An unreadable month counts as spent. */
export function keepForReviews(money: KongCheckMoney, remaining: () => Promise<number>): KongCheckMoney {
  return { settle: money.settle, async hold(key, microUsd) { const left = await remaining().catch(() => 0); return left - Math.max(microUsd, KONG_API_CHECK_HOLD_MICRO_USD) >= KONG_CHECKS_KEEP_MICRO_USD && money.hold(key, microUsd); } };
}

export type KongMakerParts = { maker: Maker; github: unknown; syntax: (code: string, file: string) => Promise<void>;
  /** This month's OpenAI credit, read from the database: the same as the GitHub job, never a fixed copy. */ credit: () => Promise<string>;
  ready: (env: NodeJS.ProcessEnv) => Promise<boolean>; generate: (input: { key: string; prompt: string; signal: AbortSignal }, env: NodeJS.ProcessEnv) => Promise<string> };
export async function runKongMakerStep(env: Env, parts: () => Promise<KongMakerParts>): Promise<string> {
  if (env.KONG_ROUND_REPAIRS_HERE !== "true") return "disabled";
  // One place with both keys would not have an independent reviewer (script/kong-auto-review.ts says the same from its side).
  if (env.KONG_AUTO_REVIEW_SIGNING_KEY) return "not_separate";
  if (kongStepsMissing({ ...env, KONG_ROUND_CHECKS_HERE: "false" }).length) return "not_configured";
  const { maker, github, syntax, credit, ready, generate } = await parts();
  // Before anything is reserved: without the syntax check a claim would be spent for nothing.
  await syntax("export const ok = true;", "check.ts");
  let paid: NodeJS.ProcessEnv | undefined;
  const result = await maker({ env, github, syntax, ready: async () => { paid = { ...env, OPENAI_SHARED_CREDIT_CONFIG: undefined, OPENAI_SHARED_CREDIT_CONFIG_JSON: await credit() } as NodeJS.ProcessEnv; return ready(paid); },
    generate: input => { if (!paid) throw Error("KONG_CLOUD_BUDGET_UNAVAILABLE"); return generate(input, paid); } });
  return /^[a-z_]{1,40}$/.test(result.state) ? result.state : "unknown";
}

const connected = async (env: Env) => { const token = await (await import("./kong-round")).kongGithubToken(env); if (!token) throw Error("KONG_GITHUB_NOT_CONNECTED"); return token; };
async function makerParts(env: Env): Promise<KongMakerParts> {
  // The reviewed engine as it is on disk: it finds itself by its own address, which a bundle would remove.
  const file = pathToFileURL(resolve(process.cwd(), "script/kong-cloud-maker.mjs")).href;
  const [{ runKongCloudOnce }, { Octokit }, { syntax }, budget] = await Promise.all([import(file) as Promise<{ runKongCloudOnce: Maker }>, import("@octokit/rest"), import("./kong-cloud-syntax"), import("./kong-cloud-budget")]);
  return { maker: runKongCloudOnce, github: new Octokit({ auth: await connected(env) }), syntax, ready: budget.kongCloudBudgetReady, generate: budget.generateKongPatch, credit: async () => {
    const [{ createCouncilPool }, { deriveConfig }] = await Promise.all([import("./agent-council-store"), import("../script/shared-credit-config-from-db")]);
    const pool = await createCouncilPool("kong-maker-credit") as Awaited<ReturnType<typeof createCouncilPool>> & { end?: () => Promise<void> };
    try { return JSON.stringify((await deriveConfig(pool, env, new Date())).config); } finally { await pool.end?.().catch(() => undefined); }
  } };
}

/** The wiring of KONG's tests, shared with script/kong-api-checks.ts. */
export async function runConfiguredKongChecks(env: NodeJS.ProcessEnv, runner: string) {
  const [{ runKongApiChecks }, { kongCheckMoney }, { getCouncilStore }, { getSystemUserId }, { loadAnthropicOfficeRuntime }, { defaultOfficeClaudeApiAuthority }, { withKongSource }, { KONG_REPAIR_REPOSITORY }, { configuredSoftwareFactoryStore }] = await Promise.all([import("./kong-api-checks"), import("./kong-check-money"), import("./agent-council-store"), import("./user-context"), import("./software-factory-anthropic-ledger"), import("./office-anthropic-credits"), import("./kong-check-source"), import("./kong-repair-bridge"), import("./software-factory-store-provider")]);
  const owner = getSystemUserId(), store = await getCouncilStore(), { ledger } = await loadAnthropicOfficeRuntime(env, () => new Date(), store);
  const money = keepForReviews(kongCheckMoney(ledger, await defaultOfficeClaudeApiAuthority()), async () => (await configuredSoftwareFactoryStore.apiBudgetStatus(owner)).providers.anthropic.remainingMicroUsd);
  return runKongApiChecks({ owner, store, now: Date.now, env, money, runner, source: (sha, use) => withKongSource(`https://github.com/${KONG_REPAIR_REPOSITORY}`, env.KONG_FACTORY_GITHUB_TOKEN!, sha, use) });
}
async function checksStep(env: NodeJS.ProcessEnv): Promise<string> {
  if (kongStepsMissing({ ...env, KONG_ROUND_REPAIRS_HERE: "false" }).length) return "not_configured";
  // Opens the office's Claude ledger for this step only, as its GitHub job does.
  return (await runConfiguredKongChecks({ ...env, KONG_FACTORY_GITHUB_TOKEN: await connected(env), OFFICE_ANTHROPIC_FALLBACK_ENABLED: "true" }, await readFile(resolve(process.cwd(), "script/kong-check-runner.py"), "utf8"))).kongChecks;
}

export const kongStepsHere = (env: Env) => env.KONG_ROUND_REPAIRS_HERE === "true" || env.KONG_ROUND_CHECKS_HERE === "true";
/** One after the other, for memory. A step that fails never stops the next one, and only fixed words come out. */
export async function runKongCloudSteps(env: NodeJS.ProcessEnv = process.env, steps: { maker?: () => Promise<string>; checks?: () => Promise<string> } = {}) {
  const safely = async (run: () => Promise<string>) => { try { return await run(); } catch { return "failed"; } };
  return { kongMaker: env.KONG_ROUND_REPAIRS_HERE === "true" ? await safely(steps.maker ?? (() => runKongMakerStep(env, () => makerParts(env)))) : "disabled",
    kongChecks: env.KONG_ROUND_CHECKS_HERE === "true" ? await safely(steps.checks ?? (() => checksStep(env))) : "disabled" };
}
