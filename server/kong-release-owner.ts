import { readFile, realpath, stat } from "node:fs/promises";
import { join } from "node:path";
import { createCouncilPool, councilOwnerKey } from "./agent-council-store";
import { DEFAULT_DEV_USER_ID } from "./user-context";

const office = "robertmanzanillag-jpg/blackops-reminder";
const deny = (): never => { throw Error("KONG_RELEASE_OWNER_REQUIRED"); };

type Proof = { fingerprint: string; authenticated: boolean };
type OwnerCheck = { owner: string; configured: string | undefined; operator: string | undefined;
  account: Proof | undefined; ledgerConfigured: boolean; pin?: string; enrollment: boolean };

export function verifyLegacyReleaseOwner(check: OwnerCheck): string {
  const proof = check.account;
  if (check.owner !== DEFAULT_DEV_USER_ID || check.configured !== check.owner || check.operator !== check.owner ||
      !check.ledgerConfigured || !proof || !/^[a-f0-9]{64}$/.test(proof.fingerprint)) return deny();
  if (check.enrollment ? proof.authenticated !== true : check.pin !== proof.fingerprint) return deny();
  return proof.fingerprint;
}

/** Enrollment requires a live server-backed login. Subsequent jobs recheck the pinned account and ledger. */
export async function checkKongReleaseOwner(owner: string, enrollment = false): Promise<string> {
  const env = process.env;
  if (!owner || owner !== env.DEFAULT_USER_ID) return deny();
  if (owner !== DEFAULT_DEV_USER_ID && !enrollment) return owner;
  if (env.NODE_ENV !== "production" || env.GITHUB_ACTIONS !== "true" || env.GITHUB_REPOSITORY !== office ||
      env.GITHUB_REF !== "refs/heads/main" || env.SOFTWARE_FACTORY_OWNER_ID !== owner ||
      env.AGENT_COUNCIL_STORAGE !== "postgres" || env.SOFTWARE_FACTORY_STORAGE_BACKEND !== "postgres" ||
      !env.RUNNER_TEMP || !env.SOFTWARE_FACTORY_OPERATOR_CONFIG) return deny();
  const file = join(await realpath(env.RUNNER_TEMP), "factory-config", "operator.json");
  if (await realpath(env.SOFTWARE_FACTORY_OPERATOR_CONFIG) !== file || (await stat(file)).size > 65536) return deny();
  const { validateAsistenteOperatorConfig } = await import("./software-factory-asistente-operator");
  const operator = validateAsistenteOperatorConfig(JSON.parse(await readFile(file, "utf8")));
  if (operator.owner !== owner) throw Error("KONG_OWNER_OPERATOR_MISMATCH");
  const { configuredSoftwareFactoryStore: store } = await import("./software-factory-store-provider");
  const budget = await store.apiBudgetStatus(owner);
  const project = await store.projectByOwnerKey(councilOwnerKey(owner), operator.projectId);
  if (project?.repo !== office) throw Error("KONG_OWNER_PROJECT_UNVERIFIED");
  if (!budget.configured || budget.unknown) throw Error("KONG_OWNER_LEDGER_UNVERIFIED");
  const pool = await createCouncilPool("kong-release-owner");
  const client = await pool.connect();
  try {
    // The password and session data never leave Postgres. A password reset invalidates the pin.
    const account = await client.query(`
      SELECT encode(sha256(convert_to('kong-release-owner-v1:' || u.id || ':' || u.username ||
             ':' || split_part(u.password, '$', 2), 'UTF8')), 'hex') AS fingerprint,
             EXISTS (SELECT 1 FROM user_sessions s WHERE s.expire > now() AND s.sess->>'userId' = u.id) AS authenticated
      FROM users u WHERE u.id = $1 AND u.username = 'robert'
        AND u.password ~ '^scrypt[$][a-f0-9]{32}[$][a-f0-9]{128}$'`, [owner]);
    const row = account.rows[0];
    if (!row) throw Error("KONG_OWNER_ACCOUNT_UNVERIFIED");
    if (enrollment && row.authenticated !== true) throw Error("KONG_OWNER_SESSION_UNVERIFIED");
    return verifyLegacyReleaseOwner({ owner, configured: env.DEFAULT_USER_ID, operator: operator.owner,
      account: row ? { fingerprint: String(row.fingerprint), authenticated: row.authenticated === true } : undefined,
      ledgerConfigured: budget.configured, enrollment, pin: env.KONG_RELEASE_OWNER_BINDING });
  } finally { client.release(); }
}
