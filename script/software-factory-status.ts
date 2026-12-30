import "../server/env-loader";
import pg from "pg";
import { API_MONTHLY_LIMIT_CENTS } from "../shared/api-monthly-budget";
import { blackopsApplicationName, createCouncilStore, type CouncilClient } from "../server/agent-council-store";
import {
  creditLedgerOwner, currentMonth, factoryTableNames, ownerKeyFor, parseStatusArgs, safeErrorCode,
  shapeCreditSummary, shapeJobCounts, shapeProjects, shapeStoppedJobs,
} from "./software-factory-db-cli";
import { readFile } from "node:fs/promises";
import { summarizeOwnerOrderAdmission } from "../server/software-factory-company";
import { readApiAuthority } from "./factory-api-authority-read";

// READ-ONLY preflight. Everything runs inside one READ ONLY transaction that is always rolled back,
// so PostgreSQL itself rejects any write. Prints one JSON line without secrets or connection details.
async function main() {
  const { owner, creditScope } = parseStatusArgs(process.argv.slice(2));
  if (!process.env.DATABASE_URL?.trim()) throw new Error("DATABASE_URL_REQUIRED");
  const tables = factoryTableNames();
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 10000, max: 1, application_name: blackopsApplicationName("factory-status") });
  pool.on("error", () => undefined);
  try {
    const client = await pool.connect();
    try {
      await client.query("BEGIN TRANSACTION READ ONLY");
      await client.query("SET LOCAL lock_timeout = 2000");
      await client.query("SET LOCAL statement_timeout = 15000");
      const found = await client.query("SELECT tablename FROM pg_tables WHERE schemaname=$1 AND tablename=ANY($2)", ["public", [...tables, "agent_council_state"]]);
      const present = new Set(found.rows.map(row => String(row.tablename)));
      const has = (table: string) => present.has(table);
      const month = currentMonth();
      const key = owner ? ownerKeyFor(owner) : undefined;
      const report: Record<string, unknown> = {
        readOnly: true,
        tables: Object.fromEntries(tables.map(table => [table, has(table)])),
        allTablesPresent: tables.every(has),
        ownerProvided: !!owner,
        month,
      };

      if (key && has("software_factory_controls")) {
        const controls = await client.query("SELECT paused FROM software_factory_controls WHERE owner_key=$1", [key]);
        // A missing controls row is treated as paused by the factory store.
        report.controls = { rowExists: controls.rows.length > 0, paused: controls.rows.length ? controls.rows[0].paused !== false : true };
      }
      if (key && has("software_factory_budget")) {
        const budget = await client.query("SELECT fixed_cents,spent_cents,reserved_cents FROM software_factory_budget WHERE owner_key=$1 AND month=$2", [key, month]);
        const row = budget.rows[0];
        report.budget = row
          ? { rowExists: true, fixedCents: Number(row.fixed_cents), spentCents: Number(row.spent_cents), reservedCents: Number(row.reserved_cents), limitCents: API_MONTHLY_LIMIT_CENTS }
          : { rowExists: false };
      }
      if (key && has("software_factory_projects")) {
        const projects = await client.query("SELECT id, config->'journeys' AS journeys FROM software_factory_projects WHERE owner_key=$1 ORDER BY id", [key]);
        report.projects = shapeProjects(projects.rows as Array<{ id: unknown; journeys: unknown }>);
      }
      if (has("software_factory_jobs")) {
        // Global on purpose: the factory holds ONE execution slot across all owners while a job is running/unknown.
        const jobs = await client.query("SELECT status, count(*)::int AS count FROM software_factory_jobs GROUP BY status ORDER BY status");
        report.jobs = shapeJobCounts(jobs.rows as Array<{ status: unknown; count: unknown }>);
      }
      if (key && has("software_factory_jobs")) {
        // Why the factory stopped: newest blocked/failed jobs of this owner, reason codes only.
        const stopped = await client.query("SELECT status, input->>'kind' AS kind, result->>'reason' AS reason, input->'payload'->'companyOrder'->>'orderId' AS order_id, created_at, completed_at FROM software_factory_jobs WHERE owner_key=$1 AND status IN ('blocked','failed') ORDER BY created_at DESC LIMIT 20", [key]);
        report.stoppedJobs = shapeStoppedJobs(stopped.rows as Parameters<typeof shapeStoppedJobs>[0]);
      }
      if (owner && has("agent_council_state")) {
        // Why open owner orders are (not) auto-admitted: counts per rejection code only, never order text.
        let autoAdmit: { enabled: boolean; since?: string; mappedIds?: string[] } | undefined, configReadable = false;
        try {
          const raw = JSON.parse(await readFile(String(process.env.SOFTWARE_FACTORY_OPERATOR_CONFIG || ""), "utf8"));
          configReadable = true;
          autoAdmit = { enabled: raw?.autoAdmit?.enabled === true, since: typeof raw?.autoAdmit?.since === "string" ? raw.autoAdmit.since : undefined,
            mappedIds: Array.isArray(raw?.orders) ? raw.orders.map((o: { id?: unknown }) => String(o?.id)) : [] };
        } catch { autoAdmit = undefined; }
        const inTransaction: CouncilClient = { query: (sql, values) => client.query(sql, values as unknown[]), release: () => undefined };
        const state = await createCouncilStore({ connect: async () => inTransaction }).read(owner).then(raw => raw ? JSON.parse(raw) : undefined, () => undefined);
        report.ownerOrderAdmission = { configReadable, autoAdmitEnabled: autoAdmit?.enabled ?? null, autoAdmitSince: autoAdmit?.since ?? null,
          ...summarizeOwnerOrderAdmission(Array.isArray(state?.company?.orders) ? state.company.orders : undefined, configReadable ? autoAdmit : undefined, new Date()) };
      }
      if (owner && has("software_factory_budget") && has("software_factory_jobs")) {
        // API monetary authority (current UTC month): booleans, counts and microUSD only.
        await client.query("SAVEPOINT api_authority");
        report.apiAuthority = await readApiAuthority(client, owner).then(r => r.authority, async error => {
          await client.query("ROLLBACK TO SAVEPOINT api_authority");
          return { readable: false, code: safeErrorCode(error) };
        });
      }
      if (has("agent_council_state")) {
        // Which AI provider new factory/office work uses and why (persisted out-of-credit flags; codes and times only).
        const inTransaction: CouncilClient = { query: (sql, values) => client.query(sql, values as unknown[]), release: () => undefined };
        const { readProviderCooldowns, describeActiveProvider } = await import("../server/ai-provider-credit-cooldown");
        // The key itself is never passed to ops: only a presence boolean and the two variables.
        const keyPresent = process.env.ANTHROPIC_KEY_PRESENT === "true";
        const factoryClaude = keyPresent && process.env.FACTORY_ANTHROPIC_FALLBACK_ENABLED?.trim().toLowerCase() !== "false";
        const officeClaude = keyPresent && process.env.OFFICE_ANTHROPIC_FALLBACK_ENABLED?.trim().toLowerCase() === "true";
        const read = await readProviderCooldowns(createCouncilStore({ connect: async () => inTransaction }), new Date());
        report.aiProviders = { readable: read.readable,
          factory: describeActiveProvider({ active: read.active, openAiConfigured: true, anthropicConfigured: factoryClaude }),
          office: describeActiveProvider({ active: read.active, openAiConfigured: true, anthropicConfigured: officeClaude }),
          flags: { anthropicKeyPresent: keyPresent, factoryFallbackVar: process.env.FACTORY_ANTHROPIC_FALLBACK_ENABLED ?? null, officeFallbackVar: process.env.OFFICE_ANTHROPIC_FALLBACK_ENABLED ?? null } };
      }
      if (creditScope) {
        if (!has("agent_council_state")) report.credit = { provisioned: false, storageTableMissing: true };
        else {
          // council store read() is a plain SELECT; route it through this read-only transaction.
          const inTransaction: CouncilClient = { query: (sql, values) => client.query(sql, values as unknown[]), release: () => undefined };
          const store = createCouncilStore({ connect: async () => inTransaction });
          report.credit = { scope: creditScope, ...shapeCreditSummary(await store.read(creditLedgerOwner(creditScope)), creditScope) };
        }
      }
      await client.query("ROLLBACK");
      console.log(JSON.stringify(report));
    } catch (error) { await client.query("ROLLBACK").catch(() => {}); throw error; }
    finally { client.release(); }
  } finally { await pool.end(); }
}
void main().catch(error => {
  console.error(JSON.stringify({ error: "Software factory status failed; no credentials or database details are logged.", code: safeErrorCode(error) }));
  process.exitCode = 1;
});
