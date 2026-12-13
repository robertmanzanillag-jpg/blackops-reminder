import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { configuredSoftwareFactoryStore } from "./software-factory-store-provider";
import { createSoftwareFactoryWorker } from "./software-factory-worker";
import { runSoftwareFactoryLoop } from "./software-factory-loop";
import { validateFactoryWorkerOptions } from "./software-factory-runtime";

export const REPLIT_FACTORY_WORKER_IDLE_POLL_MS = 60_000;
const PRIVATE_CONFIG_DIR_PREFIX = "factory-replit-worker-";

type FactoryStore = typeof configuredSoftwareFactoryStore;
type Worker = ReturnType<typeof createSoftwareFactoryWorker>;

export interface PreparedFactoryEnvironment {
  env: NodeJS.ProcessEnv;
  cleanup(): Promise<void>;
}

export interface ReplitFactoryWorkerHandle {
  enabled: boolean;
  done: Promise<void>;
  stop(): void;
}

export function isReplitFactoryWorkerOptedIn(env: NodeJS.ProcessEnv): boolean {
  return env.NODE_ENV === "production" && env.SOFTWARE_FACTORY_REPLIT_WORKER_ENABLED === "true";
}

export function factoryWorkerErrorCode(error: unknown): string {
  const message = error instanceof Error ? error.message : "";
  return /^[A-Z][A-Z0-9_:-]{1,96}$/.test(message) ? message : "FACTORY_STARTUP_FAILED";
}

function assertWorkerConfiguration(env: NodeJS.ProcessEnv): void {
  if (env.SOFTWARE_FACTORY_ENABLED !== "true") throw Error("FACTORY_DISABLED");
  if (env.AGENT_COUNCIL_STORAGE !== "postgres" || env.SOFTWARE_FACTORY_STORAGE_BACKEND !== "postgres") {
    throw Error("FACTORY_POSTGRES_REQUIRED");
  }
  if (env.OPENAI_SHARED_CREDITS_REQUIRED !== "true") throw Error("FACTORY_SHARED_CREDITS_REQUIRED");
  if (!env.OPENAI_API_KEY?.trim() && !env.SOFTWARE_FACTORY_OPENAI_API_KEY?.trim()) {
    throw Error("FACTORY_OPENAI_KEY_REQUIRED");
  }
  if (!env.SOFTWARE_FACTORY_GITHUB_TOKEN?.trim()) throw Error("FACTORY_GITHUB_AUTH_REQUIRED");
  if (!env.SOFTWARE_FACTORY_OPERATOR_CONFIG?.trim() && !env.SOFTWARE_FACTORY_OPERATOR_CONFIG_JSON?.trim()) {
    throw Error("FACTORY_OPERATOR_CONFIG_REQUIRED");
  }
}

async function writePrivateJson(filePath: string, value: unknown, maxBytes: number): Promise<void> {
  const content = JSON.stringify(value);
  if (Buffer.byteLength(content) > maxBytes) throw Error("FACTORY_PRIVATE_CONFIG_TOO_LARGE");
  await writeFile(filePath, content, { encoding: "utf8", flag: "wx", mode: 0o600 });
  await chmod(filePath, 0o600);
}

/** Resolve secret-backed JSON into private temporary files; DB derivation is read-only. */
export async function prepareReplitFactoryEnvironment(env: NodeJS.ProcessEnv): Promise<PreparedFactoryEnvironment> {
  const directory = await mkdtemp(path.join(os.tmpdir(), PRIVATE_CONFIG_DIR_PREFIX));
  await chmod(directory, 0o700);
  try {
    const runtimeEnv = { ...env };
    let operatorConfigPath = runtimeEnv.SOFTWARE_FACTORY_OPERATOR_CONFIG?.trim();

    if (!operatorConfigPath) {
      const raw = runtimeEnv.SOFTWARE_FACTORY_OPERATOR_CONFIG_JSON?.trim();
      if (!raw || Buffer.byteLength(raw) > 65_536) throw Error("FACTORY_OPERATOR_CONFIG_REQUIRED");
      const { validateAsistenteOperatorConfig } = await import("./software-factory-asistente-operator");
      let operatorConfig: ReturnType<typeof validateAsistenteOperatorConfig>;
      try {
        operatorConfig = validateAsistenteOperatorConfig(JSON.parse(raw));
      } catch {
        throw Error("FACTORY_OPERATOR_CONFIG_INVALID");
      }
      if (runtimeEnv.SOFTWARE_FACTORY_OWNER_ID && runtimeEnv.SOFTWARE_FACTORY_OWNER_ID !== operatorConfig.owner) {
        throw Error("FACTORY_OPERATOR_OWNER_MISMATCH");
      }
      if (runtimeEnv.DEFAULT_USER_ID && runtimeEnv.DEFAULT_USER_ID !== operatorConfig.owner) {
        throw Error("FACTORY_OPERATOR_OWNER_MISMATCH");
      }
      runtimeEnv.SOFTWARE_FACTORY_OWNER_ID = operatorConfig.owner;
      runtimeEnv.DEFAULT_USER_ID = operatorConfig.owner;
      operatorConfigPath = path.join(directory, "operator.json");
      await writePrivateJson(operatorConfigPath, operatorConfig, 65_536);
    }

    if (!path.isAbsolute(operatorConfigPath)) throw Error("FACTORY_OPERATOR_CONFIG_PATH_INVALID");
    runtimeEnv.SOFTWARE_FACTORY_OPERATOR_CONFIG = operatorConfigPath;
    delete runtimeEnv.SOFTWARE_FACTORY_OPERATOR_CONFIG_JSON;

    let creditConfigPath = runtimeEnv.OPENAI_SHARED_CREDIT_CONFIG?.trim();
    if (!creditConfigPath) {
      const raw = runtimeEnv.OPENAI_SHARED_CREDIT_CONFIG_JSON?.trim();
      const { sharedCreditConfigSchema } = await import("./shared-openai-credit-runtime");
      if (raw) {
        let creditConfig: unknown;
        try {
          if (Buffer.byteLength(raw) > 16_384) throw Error();
          creditConfig = sharedCreditConfigSchema.parse(JSON.parse(raw));
        } catch {
          throw Error("CREDIT_RUNTIME_CONFIGURATION_INVALID");
        }
        creditConfigPath = path.join(directory, "shared-credit.json");
        await writePrivateJson(creditConfigPath, creditConfig, 16_384);
      } else {
        const [{ createCouncilPool }, { deriveConfig }] = await Promise.all([
          import("./agent-council-store"),
          import("../script/shared-credit-config-from-db"),
        ]);
        const pool = await createCouncilPool("factory-replit-credit-config");
        try {
          const { config } = await deriveConfig(pool, runtimeEnv, new Date());
          const validatedConfig = sharedCreditConfigSchema.parse(config);
          creditConfigPath = path.join(directory, "shared-credit.json");
          await writePrivateJson(creditConfigPath, validatedConfig, 16_384);
        } catch {
          throw Error("FACTORY_SHARED_CREDIT_CONFIG_DERIVATION_FAILED");
        } finally {
          const closablePool = pool as typeof pool & { end?: () => Promise<void> };
          if (typeof closablePool.end === "function") await closablePool.end().catch(() => undefined);
        }
      }
    }

    if (!path.isAbsolute(creditConfigPath)) throw Error("CREDIT_RUNTIME_CONFIGURATION_REQUIRED");
    runtimeEnv.OPENAI_SHARED_CREDIT_CONFIG = creditConfigPath;
    delete runtimeEnv.OPENAI_SHARED_CREDIT_CONFIG_JSON;

    runtimeEnv.OPENAI_API_KEY =
      runtimeEnv.OPENAI_API_KEY?.trim() || runtimeEnv.SOFTWARE_FACTORY_OPENAI_API_KEY?.trim() || "";
    runtimeEnv.FACTORY_ANTHROPIC_FALLBACK_ENABLED = "false";
    if (!runtimeEnv.SOFTWARE_FACTORY_OWNER_ID?.trim() || !runtimeEnv.DEFAULT_USER_ID?.trim()) {
      throw Error("FACTORY_OPERATOR_OWNER_REQUIRED");
    }

    return {
      env: runtimeEnv,
      cleanup: async () => rm(directory, { recursive: true, force: true }),
    };
  } catch (error) {
    await rm(directory, { recursive: true, force: true });
    throw error;
  }
}

interface RuntimeDependencies {
  store?: FactoryStore;
  prepareEnvironment?: (env: NodeJS.ProcessEnv) => Promise<PreparedFactoryEnvironment>;
  createOptions?: (input: { store: FactoryStore; env: NodeJS.ProcessEnv }) => Promise<Parameters<typeof createSoftwareFactoryWorker>[0]>;
  createWorker?: (options: Parameters<typeof createSoftwareFactoryWorker>[0]) => Worker;
  runLoop?: typeof runSoftwareFactoryLoop;
  onError?: (message: string) => void;
}

const disabledHandle: ReplitFactoryWorkerHandle = {
  enabled: false,
  done: Promise.resolve(),
  stop() {},
};

async function defaultCreateOptions(input: { store: FactoryStore; env: NodeJS.ProcessEnv }) {
  const { createFactoryWorkerOptions } = await import("./software-factory-asistente-operator");
  return createFactoryWorkerOptions(input);
}

export function createReplitFactoryWorkerRuntime(dependencies: RuntimeDependencies = {}) {
  const store = dependencies.store ?? configuredSoftwareFactoryStore;
  const prepareEnvironment = dependencies.prepareEnvironment ?? prepareReplitFactoryEnvironment;
  const createOptions = dependencies.createOptions ?? defaultCreateOptions;
  const createWorker = dependencies.createWorker ?? createSoftwareFactoryWorker;
  const runLoop = dependencies.runLoop ?? runSoftwareFactoryLoop;
  let active: ReplitFactoryWorkerHandle | undefined;
  let starting: Promise<ReplitFactoryWorkerHandle> | undefined;

  async function start(env: NodeJS.ProcessEnv = process.env): Promise<ReplitFactoryWorkerHandle> {
    if (!isReplitFactoryWorkerOptedIn(env)) return disabledHandle;
    if (active) return active;
    if (starting) return starting;

    starting = (async () => {
      assertWorkerConfiguration(env);
      const prepared = await prepareEnvironment(env);
      try {
        const runtimeEnv = prepared.env;
        const owner = runtimeEnv.SOFTWARE_FACTORY_OWNER_ID?.trim();
        if (!owner || runtimeEnv.DEFAULT_USER_ID?.trim() !== owner) throw Error("FACTORY_OPERATOR_OWNER_REQUIRED");

        const options = await createOptions({ store, env: runtimeEnv });
        validateFactoryWorkerOptions(options);
        if (options.store !== store) throw Error("FACTORY_WORKER_STORE_MISMATCH");
        if (options.releaseMode !== "review-only" || options.discoveryMode !== "company-orders-only") {
          throw Error("FACTORY_WORKER_MODE_UNSAFE");
        }
        if (options.scheduleOwner && options.scheduleOwner !== owner) throw Error("FACTORY_OPERATOR_OWNER_MISMATCH");
        const status = await store.status(owner);
        if (!status.configured) throw Error("FACTORY_FIXED_COST_RESERVATION_REQUIRED");

        const worker = createWorker({ ...options, store, scheduleOwner: owner });
        const controller = new AbortController();
        let handle: ReplitFactoryWorkerHandle;
        const done = Promise.resolve()
          .then(() => runLoop(worker, {
            signal: controller.signal,
            idlePollMs: REPLIT_FACTORY_WORKER_IDLE_POLL_MS,
            onError: dependencies.onError,
          }))
          .finally(async () => {
            worker.stop();
            await prepared.cleanup();
            if (active === handle) active = undefined;
          });
        handle = {
          enabled: true,
          done,
          stop() {
            controller.abort();
            worker.stop();
          },
        };
        active = handle;
        return handle;
      } catch (error) {
        await prepared.cleanup();
        throw error;
      }
    })();

    try {
      return await starting;
    } finally {
      starting = undefined;
    }
  }

  async function stop(): Promise<void> {
    if (starting) await starting.catch(() => undefined);
    const current = active;
    if (!current) return;
    current.stop();
    await current.done;
  }

  return { start, stop };
}

const defaultRuntime = createReplitFactoryWorkerRuntime();
export const startReplitFactoryWorker = (env?: NodeJS.ProcessEnv) => defaultRuntime.start(env);
export const stopReplitFactoryWorker = () => defaultRuntime.stop();
