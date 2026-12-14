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
  "ISOLATED_IMAGE_UNAVAILABLE",
]);

function safeCode(error: unknown) {
  const candidate = error instanceof Error ? error.message : "";
  return SAFE_CODES.has(candidate) ? candidate : "FACTORY_OPERATOR_PREFLIGHT_FAILED";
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
          void options.run(worker, controller!.signal).then(() => {
            if (!controller?.signal.aborted) setStatus("blocked", "FACTORY_OPERATOR_REQUIRES_RECONCILIATION");
          }).catch(error => setStatus("blocked", safeCode(error)));
        } catch (error) {
          setStatus("blocked", safeCode(error));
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
