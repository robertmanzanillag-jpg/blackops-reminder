import {observePostgresPool} from "../server/postgres-pool-safety";
// Dedicated trusted entrypoint: never loads repository .env or arbitrary adapters.
import { runSoftwareFactoryOnce } from "../server/software-factory-once";
import { randomUUID } from "node:crypto";
import { factoryOnceFailure, type FactoryOncePhase } from "../server/software-factory-diagnostics";
import { factoryMonthClosed } from "../server/software-factory-month";
import { blackopsApplicationName } from "../server/agent-council-store";

let phase: FactoryOncePhase = "configuration";

async function main() {
  if (process.argv.length !== 2 || process.env.SOFTWARE_FACTORY_ENABLED !== "true" || process.env.AGENT_COUNCIL_STORAGE !== "postgres" || process.env.SOFTWARE_FACTORY_STORAGE_BACKEND !== "postgres" || process.env.OPENAI_SHARED_CREDITS_REQUIRED !== "true") throw Error("FACTORY_ONCE_CONFIGURATION_REQUIRED");
  let pool: import("pg").Pool | undefined;
  const shutdown = new AbortController();
  const stop = () => shutdown.abort();
  process.once("SIGTERM", stop); process.once("SIGINT", stop);
  try {
    phase = "imports";
    const [{ createSoftwareFactoryStore }, { createFactoryWorkerOptions }, { validateFactoryWorkerOptions }, { createSoftwareFactoryWorker }, { Pool }, { resolveDatabaseConnectionString }] = await Promise.all([
      import("../server/software-factory-store"), import("../server/software-factory-asistente-operator"), import("../server/software-factory-runtime"), import("../server/software-factory-worker"), import("pg"), import("../server/database-url"),
    ]);
    phase = "database";
    pool = observePostgresPool(new Pool({ connectionString: resolveDatabaseConnectionString(), max: 2, connectionTimeoutMillis: 10000, statement_timeout: 30000, query_timeout: 35000, allowExitOnIdle: true, application_name: blackopsApplicationName("factory-once") }),{role:"factory-once"});
    const store = createSoftwareFactoryStore(pool);
    const owner = process.env.SOFTWARE_FACTORY_OWNER_ID;
    if (!owner || shutdown.signal.aborted) throw Error("FACTORY_OWNER_REQUIRED");
    // Before anything else: with the month closed no order is looked at, nothing is set aside and the job does not fail.
    const month = await store.apiBudgetStatus(owner);
    // Its presence is still signed: otherwise, after six hours, the Replit standby would take this lane for dead and take its orders.
    if (factoryMonthClosed(month.reason)) { await store.heartbeat(`factory-github-${randomUUID()}`); console.log(JSON.stringify({ reason: "month_closed", month: month.month, progressed: 0 })); return; }
    phase = "operator";
    const config = await createFactoryWorkerOptions({ store });
    validateFactoryWorkerOptions(config);
    if (config.store !== store || config.releaseMode !== "review-only" || config.discoveryMode !== "company-orders-only") throw Error("FACTORY_ONCE_SCOPE_INVALID");
    phase = "state";
    // Marks this primary lane alive, so a Replit standby never takes orders this lane can do.
    const workerId = `factory-github-${randomUUID()}`;
    await store.heartbeat(workerId);
    const state = await store.status(owner);
    if (!state.configured) throw Error("FACTORY_ONCE_NOT_CONFIGURED");
    if (state.paused) { console.log(JSON.stringify({ reason: "paused", progressed: 0 })); return; }
    phase = "execution";
    const result = await runSoftwareFactoryOnce(createSoftwareFactoryWorker({ ...config, store, workerId, scheduleOwner: owner }), { signal: shutdown.signal, maxStages: 4, durationMs: 30 * 60 * 1000,
      onFailure: (stage, error) => console.error(JSON.stringify(factoryOnceFailure(error, "execution", stage))) });
    console.log(JSON.stringify(result));
    if (["quarantined", "aborted"].includes(result.reason)) process.exitCode = 1;
  } finally {
    process.removeListener("SIGTERM", stop); process.removeListener("SIGINT", stop);
    try { await pool?.end(); }
    catch (error) {
      // Report cleanup independently so it cannot erase the primary failure.
      console.error(JSON.stringify(factoryOnceFailure(error, "shutdown")));
      process.exitCode = 1;
    }
  }
}
void main().catch(error => { console.error(JSON.stringify(factoryOnceFailure(error, phase))); process.exitCode = 1; });
