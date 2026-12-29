import { configuredSoftwareFactoryStore } from "./software-factory-store-provider";
import type { createSoftwareFactoryWorker } from "./software-factory-worker";

export type SoftwareFactoryOperatorRuntimeStatus = {
  state: "disabled" | "starting" | "ready" | "blocked";
  code: string;
  checkedAt: string;
};

type RuntimeOptions<TWorker> = {
  enabled: boolean;
  production: boolean;
  prepare: () => Promise<TWorker>;
  run: (worker: TWorker, signal: AbortSignal) => Promise<void>;
  now?: () => Date;
  log?: (message: string) => void;
};

const SAFE_CODES = new Set([
  "FACTORY_OPERATOR_AUTOSTART_DISABLED", "FACTORY_OPERATOR_PRODUCTION_ONLY",
  "FACTORY_OPERATOR_PREFLIGHT_RUNNING", "FACTORY_OPERATOR_READY",
  "FACTORY_OPERATOR_WORKER_STOPPED", "FACTORY_OPERATOR_REQUIRES_RECONCILIATION",
  "FACTORY_OPERATOR_CONFIGURATION_INVALID", "FACTORY_OPERATOR_PRIVATE_PATH_REQUIRED",
  "FACTORY_OPERATOR_PRIVATE_PATH_INVALID", "FACTORY_OPERATOR_PRIVATE_FILE_INVALID",
  "FACTORY_OPERATOR_ACTIVATION_TIME_REQUIRED", "FACTORY_OPERATOR_OWNER_MISMATCH",
  "FACTORY_OPERATOR_PROJECT_INVALID", "FACTORY_OPERATOR_COUNCIL_MISSING",
  "FACTORY_OPERATOR_COUNCIL_INVALID", "FACTORY_OPERATOR_GITHUB_PREFLIGHT_FAILED",
  "FACTORY_GITHUB_CREDENTIAL_REQUIRED", "FACTORY_GITHUB_CONNECTOR_REQUIRED",
  "FACTORY_GITHUB_TRANSPORT_UNCONFIRMED", "FACTORY_OPENAI_CREDENTIAL_REQUIRED",
  "FACTORY_ANTHROPIC_CREDENTIAL_REQUIRED",
  "LEDGER_NOT_FOUND",
  "FACTORY_OPERATOR_CREDIT_UNAVAILABLE", "FACTORY_OPERATOR_CREDIT_UNCERTAIN",
  "FACTORY_OPERATOR_CREDIT_EXPIRED", "FACTORY_OPERATOR_CREDIT_OVERRUN",
  "FACTORY_OPERATOR_CREDIT_INSUFFICIENT", "FACTORY_OPERATOR_PRICING_EXPIRED",
  "FACTORY_ALL_PROVIDERS_CREDIT_EXHAUSTED", "FACTORY_ANTHROPIC_FALLBACK_UNAVAILABLE",
  "ISOLATED_DEPENDENCIES_OR_TEMP_MOUNT_UNAVAILABLE", "ISOLATED_RUNNER_UNAVAILABLE",
  "ISOLATED_IMAGE_UNAVAILABLE", "ISOLATED_CHECK_FAILED",
  "FACTORY_DOCKER_BASE_FINGERPRINT_MISMATCH", "FACTORY_DOCKER_BASE_FINGERPRINT_UNVERIFIED",
  "FACTORY_DOCKER_FINGERPRINT_ROOT_INVALID", "FACTORY_DOCKER_FINGERPRINT_PATH_INVALID",
  "FACTORY_DOCKER_FINGERPRINT_FILE_INVALID", "FACTORY_OPERATOR_ORDERS_INVALID",
  "FACTORY_FIXED_COST_RESERVATION_REQUIRED", "FACTORY_BUDGET_UNVERIFIED", "FACTORY_PIPELINE_UNAVAILABLE",
  "CREDIT_POSTGRES_REQUIRED", "CREDIT_RUNTIME_CONFIGURATION_REQUIRED", "CREDIT_RUNTIME_CONFIGURATION_INVALID",
  "CREDIT_STORAGE_NOT_PROVISIONED", "CREDIT_STORAGE_SCOPE_MISMATCH", "CREDIT_NOT_INITIALIZED",
  "FACTORY_ANTHROPIC_CREDIT_UNAVAILABLE", "FACTORY_ANTHROPIC_CREDIT_UNCERTAIN",
  "FACTORY_ANTHROPIC_CREDIT_EXPIRED", "FACTORY_ANTHROPIC_CREDIT_OVERRUN",
  "FACTORY_ANTHROPIC_CREDIT_INSUFFICIENT", "FACTORY_ANTHROPIC_PRICING_EXPIRED",
]);

function safeCode(error: unknown, phase: "prepare" | "run") {
  // Only fixed codes can reach status and logs. Never serialize paths, causes or provider responses.
  try {
    if (error instanceof Error) {
      const candidate = Object.getOwnPropertyDescriptor(error, "message")?.value;
      if (typeof candidate === "string" && SAFE_CODES.has(candidate)) return candidate;
      if (phase === "prepare") {
        // Database-derived credit configuration is validated before Docker.
        // Preserve exact public codes, without enabling retries or a provider switch.
        if (candidate === "GRANT_EXPIRED" || candidate === "PRICING_EXPIRED") return candidate;
        if (candidate === "Connection terminated due to connection timeout" ||
            candidate === "timeout exceeded when trying to connect") return "FACTORY_OPERATOR_DATABASE_TIMEOUT";
        if (candidate === "Connection terminated unexpectedly") return "FACTORY_OPERATOR_DATABASE_DISCONNECTED";
        if (error instanceof DOMException && error.name === "TimeoutError") return "FACTORY_OPERATOR_PREFLIGHT_TIMEOUT";
        const code = Object.getOwnPropertyDescriptor(error, "code")?.value;
        if (code === "08006" || code === "57P01" || code === "57P02") return "FACTORY_OPERATOR_DATABASE_DISCONNECTED";
        if (code === "ENOENT") return "FACTORY_OPERATOR_PATH_MISSING";
        if (code === "EACCES") return "FACTORY_OPERATOR_ACCESS_DENIED";
        if (code === "ERR_MODULE_NOT_FOUND" || code === "MODULE_NOT_FOUND") return "FACTORY_OPERATOR_MODULE_MISSING";
      }
    }
  } catch { /* Malformed exceptions must still block the worker. */ }
  return phase === "prepare" ? "FACTORY_OPERATOR_PREFLIGHT_FAILED" : "FACTORY_OPERATOR_WORKER_STOPPED";
}

export function createSoftwareFactoryOperatorRuntime<TWorker>(options: RuntimeOptions<TWorker>) {
  const now = options.now ?? (() => new Date());
  const log = options.log ?? (() => {});
  let status: SoftwareFactoryOperatorRuntimeStatus = {
    state: "disabled", code: "FACTORY_OPERATOR_AUTOSTART_DISABLED", checkedAt: now().toISOString(),
  };
  let startPromise: Promise<void> | undefined;
  let controller: AbortController | undefined;

  const setStatus = (state: SoftwareFactoryOperatorRuntimeStatus["state"], code: string) => {
    status = { state, code, checkedAt: now().toISOString() };
    if (state === "blocked") log(`Factory operator blocked: ${code}`);
  };

  return {
    getStatus: () => ({ ...status }),
    start(): Promise<void> {
      if (!options.enabled) {
        setStatus("disabled", "FACTORY_OPERATOR_AUTOSTART_DISABLED");
        return Promise.resolve();
      }
      if (!options.production) {
        setStatus("disabled", "FACTORY_OPERATOR_PRODUCTION_ONLY");
        return Promise.resolve();
      }
      if (startPromise) return startPromise;
      controller = new AbortController();
      setStatus("starting", "FACTORY_OPERATOR_PREFLIGHT_RUNNING");
      startPromise = (async () => {
        try {
          const worker = await options.prepare();
          if (controller?.signal.aborted) return;
          setStatus("ready", "FACTORY_OPERATOR_READY");
          void Promise.resolve().then(() => {
            if (!controller?.signal.aborted) return options.run(worker, controller!.signal);
          }).then(() => {
            if (!controller?.signal.aborted) setStatus("blocked", "FACTORY_OPERATOR_REQUIRES_RECONCILIATION");
          }).catch(error => setStatus("blocked", safeCode(error, "run")));
        } catch (error) {
          setStatus("blocked", safeCode(error, "prepare"));
        }
      })();
      return startPromise;
    },
    stop() {
      controller?.abort();
    },
  };
}

const operatorRuntime = createSoftwareFactoryOperatorRuntime({
  enabled: process.env.SOFTWARE_FACTORY_ENABLED === "true",
  production: process.env.NODE_ENV === "production",
  prepare: async () => {
    const [{ createFactoryWorkerOptions }, { createSoftwareFactoryWorker }] = await Promise.all([
      import("./software-factory-asistente-operator"),
      import("./software-factory-worker"),
    ]);
    const options = await createFactoryWorkerOptions({ store: configuredSoftwareFactoryStore });
    return createSoftwareFactoryWorker(options);
  },
  run: async (worker, signal) => {
    const { runSoftwareFactoryLoop } = await import("./software-factory-loop");
    await runSoftwareFactoryLoop(worker as ReturnType<typeof createSoftwareFactoryWorker>, {
      signal,
      onError: () => log("Factory operator loop stopped; owner reconciliation may be required.", "factory"),
    });
  },
  log: message => log(message, "factory"),
});

export const getSoftwareFactoryOperatorRuntimeStatus = operatorRuntime.getStatus;
export const startSoftwareFactoryOperator = operatorRuntime.start;
export const stopSoftwareFactoryOperator = operatorRuntime.stop;

function log(message: string, category: string) {
  console.warn(`[${category}] ${message}`);
}
