// Runs the reviewed bounded office executor (script/office-worker-once.ts, bundled as
// dist/office-worker-once.cjs) as a child process with the same environment the cloud workflow gave it.
// The web process keeps OFFICE_WORKER_ENABLED=false; the executor needs its own process and variables.
// Dependency-free on purpose (node built-ins only).
import { spawn as nodeSpawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { OfficeCycleResult } from "./office-wake";

type Env = Readonly<Record<string, string | undefined>>;

export const OFFICE_CHILD_ENTRY = "dist/office-worker-once.cjs";
/** Same budget as the cloud workflow: the executor's own 13 minutes, then SIGTERM, then a hard stop. */
export const OFFICE_CHILD_TERM_MS = 15 * 60_000;
export const OFFICE_CHILD_KILL_AFTER_MS = 3 * 60_000;

/** Secret names match the GitHub secrets one to one, so they can be copied without renaming. */
const RENAMED: ReadonlyArray<readonly [target: string, source: string, required: boolean]> = [
  ["DATABASE_URL", "OFFICE_DATABASE_URL", true],
  ["DEFAULT_USER_ID", "OFFICE_OWNER_ID", true],
  ["OPENAI_API_KEY", "OFFICE_OPENAI_API_KEY", true],
  ["GITHUB_TOKEN", "OFFICE_GITHUB_TOKEN", false],
  ["OPENAI_SHARED_CREDITS_REQUIRED", "OFFICE_SHARED_CREDITS_REQUIRED", false],
];
const PASSTHROUGH = [
  "OFFICE_WORKER_CLOUD_ENABLED", "STRIPE_READONLY_KEY", "KONG_OFFICE_READ_TOKEN",
  "OFFICE_OPENAI_MODEL", "OFFICE_OPENAI_MONTHLY_TOKEN_LIMIT", "OFFICE_OPENAI_MAX_OUTPUT_TOKENS",
  "ANTHROPIC_API_KEY", "OFFICE_ANTHROPIC_FALLBACK_ENABLED", "OFFICE_ANTHROPIC_MONTHLY_BUDGET_USD", "AI_PROVIDER_COOLDOWN_HOURS",
  "OFFICE_ACADEMY_PREPARATION_ENABLED", "OFFICE_ACADEMY_EXECUTION_ENABLED", "OFFICE_REVIEW_BENCHMARK_PROMOTION_ENABLED",
  "OFFICE_INTERNAL_WORK_ENABLED", "OFFICE_ROLE_WORK_ENABLED", "OFFICE_WEB_SOURCES_ENABLED", "OFFICE_WEB_SOURCE_ORIGIN",
  "OFFICE_ROLE_ACADEMY_ENABLED", "OFFICE_ROLE_ACADEMY_DAILY_PAIRS", "OFFICE_CAPABILITY_TRAINING_ENABLED", "OFFICE_CAPABILITY_MAX_CALLS_PER_DAY",
  "FACTORY_API_PRICING_CONFIG", "OFFICE_SELF_HEAL_ENABLED", "OFFICE_SELF_HEAL_MAX_ORDERS_PER_DAY", "OFFICE_CREDIT_OVERSPEND_ALERT_DAYS",
  "OFFICE_RUN_IDLE_EXIT_SECONDS", "OFFICE_RUN_MAX_MINUTES",
] as const;
export const OFFICE_CREDIT_ENTRY = "dist/shared-credit-config-from-db.cjs";
export const OFFICE_CREDIT_TERM_MS = 60_000;
/** Same defaults the cloud workflow passed to script/shared-credit-config-from-db.ts. */
const CREDIT_DEFAULTS: ReadonlyArray<readonly [name: string, fallback: string]> = [
  ["OFFICE_SHARED_CREDIT_SCOPE", "openai-2026-11-19"],
  ["OFFICE_SHARED_CREDIT_PRICING_MODEL", "gpt-6.1-sol"],
  ["OFFICE_SHARED_CREDIT_INPUT_USD_PER_MILLION", "2"],
  ["OFFICE_SHARED_CREDIT_OUTPUT_USD_PER_MILLION", "10"],
  ["OFFICE_SHARED_CREDIT_PRICING_VALID_UNTIL", "2026-12-31T00:00:00Z"],
];
/** Process basics only; nothing else from the web process (sessions, connectors, other keys) is inherited. */
const BASICS = ["PATH", "HOME", "TZ", "LANG", "NODE_EXTRA_CA_CERTS", "SSL_CERT_FILE"] as const;

export function buildOfficeChildEnv(env: Env): { env: Record<string, string>; missing: string[] } {
  const child: Record<string, string> = { NODE_ENV: "production" };
  const missing: string[] = [];
  const read = (name: string) => env[name]?.trim() || undefined;
  for (const name of BASICS) { const value = env[name]; if (value) child[name] = value; }
  for (const [target, source, required] of RENAMED) {
    const value = read(source);
    if (value) child[target] = value; else if (required) missing.push(source);
  }
  for (const name of PASSTHROUGH) { const value = read(name); if (value) child[name] = value; }
  // The office checks the published web revision; inside the web app that is this deployment's own revision.
  const revision = read("OFFICE_EXPECTED_WEB_REVISION") ?? read("OFFICE_WEB_REVISION");
  if (revision) child.OFFICE_EXPECTED_WEB_REVISION = revision;
  // Self-heal stays on unless explicitly disabled, as in the cloud workflow.
  child.OFFICE_SELF_HEAL_ENABLED ??= "true";
  return { env: child, missing };
}

/** Read-only ledger lookup: only the database URL and the pricing inputs, never the model keys. */
export function buildCreditChildEnv(env: Env, databaseUrl: string): Record<string, string> {
  const child: Record<string, string> = { NODE_ENV: "production", DATABASE_URL: databaseUrl };
  for (const name of BASICS) { const value = env[name]; if (value) child[name] = value; }
  for (const [name, fallback] of CREDIT_DEFAULTS) child[name] = env[name]?.trim() || fallback;
  const model = env.OFFICE_OPENAI_MODEL?.trim();
  if (model) child.OFFICE_OPENAI_MODEL = model;
  return child;
}

/** Last stdout line that is the executor's result object; undefined when it never printed one. */
export function parseOfficeResult(stdout: string): OfficeCycleResult | undefined {
  const lines = stdout.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  for (let index = lines.length - 1; index >= 0; index--) {
    const line = lines[index];
    if (!line.startsWith("{")) continue;
    try {
      const value = JSON.parse(line) as { reason?: unknown; cycles?: unknown };
      if (typeof value.reason === "string" && /^[a-z][a-z0-9_-]{1,39}$/.test(value.reason))
        return { reason: value.reason, ...(Number.isSafeInteger(value.cycles) ? { cycles: value.cycles as number } : {}) };
    } catch { /* not the result line */ }
  }
  return undefined;
}

/** The executor reports failures as `code=STATIC_CODE`; anything else on stderr is dropped. */
export function parseOfficeFailureCode(stderr: string): string | undefined {
  const matches = [...stderr.matchAll(/\bcode=([A-Z][A-Z0-9_]{2,79})\b/g)];
  return matches.length ? matches[matches.length - 1][1] : undefined;
}

export interface OfficeChildOptions {
  env: Env;
  cwd?: string;
  entry?: string;
  termMs?: number;
  killAfterMs?: number;
  spawn?: (command: string, args: string[], options: { cwd: string; env: Record<string, string>; stdio: ["ignore", "pipe", "pipe"] }) => ChildProcess;
  exists?: (path: string) => boolean;
}

const TAIL_BYTES = 16 * 1024;
type Spawn = NonNullable<OfficeChildOptions["spawn"]>;

function runNode(spawn: Spawn, entry: string, args: string[], cwd: string, env: Record<string, string>, signal: AbortSignal, termMs: number, killAfterMs: number) {
  return new Promise<{ code: number | null; killed: boolean; stdout: string; stderr: string }>((resolvePromise, reject) => {
    let stdout = "", stderr = "", settled = false;
    const child = spawn(process.execPath, [entry, ...args], { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
    const keepTail = (current: string, chunk: unknown) => (current + String(chunk)).slice(-TAIL_BYTES);
    child.stdout?.on("data", chunk => { stdout = keepTail(stdout, chunk); });
    child.stderr?.on("data", chunk => { stderr = keepTail(stderr, chunk); });
    let killTimer: ReturnType<typeof setTimeout> | undefined;
    const terminate = () => {
      if (settled) return;
      child.kill("SIGTERM");
      killTimer ??= setTimeout(() => { if (!settled) child.kill("SIGKILL"); }, killAfterMs);
    };
    const termTimer = setTimeout(terminate, termMs);
    signal.addEventListener("abort", terminate, { once: true });
    const settle = (run: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(termTimer);
      if (killTimer) clearTimeout(killTimer);
      signal.removeEventListener("abort", terminate);
      run();
    };
    child.once("error", () => settle(() => reject(Error("OFFICE_WAKE_CHILD_UNAVAILABLE"))));
    child.once("close", (code, closeSignal) => settle(() => resolvePromise({ code, killed: !!closeSignal, stdout, stderr })));
    if (signal.aborted) terminate();
  });
}

export async function runOfficeChild(options: OfficeChildOptions, signal: AbortSignal): Promise<OfficeCycleResult> {
  const cwd = options.cwd ?? process.cwd();
  const exists = options.exists ?? existsSync;
  const spawn = options.spawn ?? (nodeSpawn as unknown as Spawn);
  const killAfterMs = options.killAfterMs ?? OFFICE_CHILD_KILL_AFTER_MS;
  const entry = resolve(cwd, options.entry ?? OFFICE_CHILD_ENTRY);
  if (!exists(entry)) throw Error("OFFICE_WAKE_ENTRY_MISSING");
  const { env, missing } = buildOfficeChildEnv(options.env);
  // Variable names are not secret; naming them tells the owner exactly what to add.
  if (missing.length) throw Error(`OFFICE_WAKE_MISSING_${missing[0]}`);

  // Shared credit configuration, as in the cloud workflow: derived from the ledger in the database
  // (read-only) and, only when that is unavailable, the OPENAI_SHARED_CREDIT_CONFIG_JSON fallback.
  const privateDir = mkdtempSync(join(tmpdir(), "office-wake-"));
  try {
    const creditFile = join(privateDir, "shared-credit.json");
    const creditEntry = resolve(cwd, OFFICE_CREDIT_ENTRY);
    let credit = false;
    if (exists(creditEntry)) {
      const derived = await runNode(spawn, creditEntry, [`--out=${creditFile}`], cwd, buildCreditChildEnv(options.env, env.DATABASE_URL), signal, OFFICE_CREDIT_TERM_MS, killAfterMs)
        .catch(() => undefined);
      credit = derived?.code === 0 && existsSync(creditFile);
    }
    const fallback = options.env.OPENAI_SHARED_CREDIT_CONFIG_JSON?.trim();
    if (!credit && fallback) {
      try { JSON.parse(fallback); } catch { throw Error("OFFICE_WAKE_SHARED_CREDIT_CONFIG_INVALID"); }
      writeFileSync(creditFile, fallback, { mode: 0o600 });
      credit = true;
    }
    if (credit) env.OPENAI_SHARED_CREDIT_CONFIG = creditFile;
    if (signal.aborted) throw Error("OFFICE_WAKE_CHILD_TIMED_OUT");

    const run = await runNode(spawn, entry, [], cwd, env, signal, options.termMs ?? OFFICE_CHILD_TERM_MS, killAfterMs);
    const result = parseOfficeResult(run.stdout);
    if (result && run.code === 0) return result;
    if (result) return { ...result, reason: "unconfirmed" };
    if (run.killed) throw Error("OFFICE_WAKE_CHILD_TIMED_OUT");
    throw Error(parseOfficeFailureCode(run.stderr) ?? "OFFICE_WAKE_CHILD_FAILED");
  } finally {
    rmSync(privateDir, { recursive: true, force: true });
  }
}
