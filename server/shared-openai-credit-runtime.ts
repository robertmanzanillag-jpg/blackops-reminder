import { readFile } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { z } from "zod";
import { createSharedOpenAiCreditLedger } from "./shared-openai-credit-ledger";
import { createSharedCreditRead, createSharedCreditTransaction } from "./shared-openai-credit-store";
import { getCouncilStore } from "./agent-council-store";

export const sharedCreditConfigSchema = z.object({
  grant: z.object({ id: z.string(), accountScope: z.string(), availableMicroUsd: z.number(),
    observedAt: z.string(), expiresAt: z.string(), verificationEvidenceId: z.string() }).strict(),
  pricing: z.object({ model: z.string().min(1), inputNanoUsdPerToken: z.number().int().positive().safe(),
    outputNanoUsdPerToken: z.number().int().positive().safe(), validUntil: z.string().datetime() }).strict(),
}).strict();

const createLedger = async (config: z.infer<typeof sharedCreditConfigSchema>, now: () => Date) => {
  const ledger = createSharedOpenAiCreditLedger({ grant: config.grant, now, maximumGrantObservationAgeMs: 60000,
    transact: createSharedCreditTransaction(await getCouncilStore(), config.grant.accountScope),
    read: createSharedCreditRead(await getCouncilStore(), config.grant.accountScope) });
  await ledger.status();
  return { ledger, pricing: config.pricing, grant: config.grant };
};

export async function loadSharedCreditRuntimeForFactoryReport(env: NodeJS.ProcessEnv, now: () => Date) {
  if (env.AGENT_COUNCIL_STORAGE !== "postgres") throw Error("CREDIT_POSTGRES_REQUIRED");
  const path = env.OPENAI_SHARED_CREDIT_CONFIG?.trim();
  if (path) {
    if (!isAbsolute(path)) throw Error("CREDIT_RUNTIME_CONFIGURATION_REQUIRED");
    const raw = await readFile(path, "utf8");
    if (Buffer.byteLength(raw) > 16384) throw Error("CREDIT_RUNTIME_CONFIGURATION_INVALID");
    return createLedger(sharedCreditConfigSchema.parse(JSON.parse(raw)), now);
  }
  const configured = env.OPENAI_SHARED_CREDIT_CONFIG_JSON?.trim();
  if (configured) {
    if (Buffer.byteLength(configured) > 16384) throw Error("CREDIT_RUNTIME_CONFIGURATION_INVALID");
    return createLedger(sharedCreditConfigSchema.parse(JSON.parse(configured)), now);
  }
  const [{ createCouncilPool }, { deriveConfig }] = await Promise.all([
    import("./agent-council-store"),
    import("../script/shared-credit-config-from-db"),
  ]);
  const pool = await createCouncilPool("factory-ceo-report-credit");
  try {
    const { config } = await deriveConfig(pool, env, now());
    return createLedger(sharedCreditConfigSchema.parse(config), now);
  } finally {
    const closable = pool as typeof pool & { end?: () => Promise<void> };
    if (typeof closable.end === "function") await closable.end().catch(() => undefined);
  }
}

/** Load only the ledger holding an already-persisted report receipt. This path
 * does not need live pricing or a provider credential and never grants dispatch. */
export async function loadSharedCreditLedgerForReportReceipt(env: NodeJS.ProcessEnv, identity: {
  accountScope: string; grantId: string; grantVerificationEvidenceId: string;
}) {
  if (env.AGENT_COUNCIL_STORAGE !== "postgres") throw Error("CREDIT_POSTGRES_REQUIRED");
  let grant: unknown;
  const path = env.OPENAI_SHARED_CREDIT_CONFIG?.trim();
  const configured = env.OPENAI_SHARED_CREDIT_CONFIG_JSON?.trim();
  if (path) {
    if (!isAbsolute(path)) throw Error("CREDIT_RUNTIME_CONFIGURATION_REQUIRED");
    const raw = await readFile(path, "utf8");
    if (Buffer.byteLength(raw) > 16384) throw Error("CREDIT_RUNTIME_CONFIGURATION_INVALID");
    grant = sharedCreditConfigSchema.parse(JSON.parse(raw)).grant;
  } else if (configured) {
    if (Buffer.byteLength(configured) > 16384) throw Error("CREDIT_RUNTIME_CONFIGURATION_INVALID");
    grant = sharedCreditConfigSchema.parse(JSON.parse(configured)).grant;
  } else {
    const [{ createCouncilPool }, { readLedgerRows }] = await Promise.all([
      import("./agent-council-store"),
      import("../script/shared-credit-config-from-db"),
    ]);
    const pool = await createCouncilPool("factory-ceo-report-receipt");
    try {
      const rows = await readLedgerRows(pool, identity.accountScope);
      grant = rows[0]?.grant;
    } finally {
      const closable = pool as typeof pool & { end?: () => Promise<void> };
      if (typeof closable.end === "function") await closable.end().catch(() => undefined);
    }
  }
  const verified = sharedCreditConfigSchema.shape.grant.parse(grant);
  if (verified.accountScope !== identity.accountScope || verified.id !== identity.grantId ||
    verified.verificationEvidenceId !== identity.grantVerificationEvidenceId) throw Error("CREDIT_RECEIPT_GRANT_MISMATCH");
  const store = await getCouncilStore();
  return createSharedOpenAiCreditLedger({ grant: verified, now: () => new Date(), maximumGrantObservationAgeMs: 60000,
    transact: createSharedCreditTransaction(store, verified.accountScope),
    read: createSharedCreditRead(store, verified.accountScope) });
}

/** Explicit local operator configuration; no credentials, auto-provision, grant
 * renewal, empty-state fallback or environment-discovered credit allowance. */
export async function loadSharedCreditRuntime(env: NodeJS.ProcessEnv, now: () => Date) {
  const path = env.OPENAI_SHARED_CREDIT_CONFIG;
  if (!path || !isAbsolute(path) || env.AGENT_COUNCIL_STORAGE !== "postgres") throw Error("CREDIT_RUNTIME_CONFIGURATION_REQUIRED");
  const raw = await readFile(path, "utf8");
  if (Buffer.byteLength(raw) > 16384) throw Error("CREDIT_RUNTIME_CONFIGURATION_INVALID");
  const config = sharedCreditConfigSchema.parse(JSON.parse(raw));
  // Read validates existing state but never initializes it on startup/recovery.
  const loaded = await createLedger(config, now);
  return { ledger: loaded.ledger, pricing: loaded.pricing };
}
