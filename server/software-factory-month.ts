// The money authority works by UTC month and somebody has to open each one (.github/workflows/factory-ops.yml). Until then
// nothing paid may start. That is not a failure: it is said plainly, nothing is set aside, and the owner hears it once.
import { createHash } from "node:crypto";

export const FACTORY_MONTH_CLOSED = "FACTORY_MONTH_CLOSED";
/** The two halves of an open month: its fixed cost, and what was spent outside. */
export const factoryMonthClosed = (reason: string | null | undefined) => reason === "FACTORY_MONTH_UNINITIALIZED" || reason === "FACTORY_API_RECONCILIATION_REQUIRED";
export type FactoryMonthNotice = { kind: "month_closed"; id: string; month: string; at: string };
type Query = (sql: string, values?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>;
/** Read-only. Null when it is open, and where the factory was never used: an empty database owes nobody a notice. */
export async function readClosedFactoryMonth(query: Query, owner: string, now: number): Promise<FactoryMonthNotice | null> {
  const key = createHash("sha256").update(owner).digest("hex"), at = new Date(now).toISOString(), month = at.slice(0, 7);
  const tables = (await query("SELECT to_regclass('software_factory_budget') AS budget, to_regclass('software_factory_api_authority') AS authority")).rows[0]; if (!tables?.budget || !tables.authority) return null;
  const months = (await query("SELECT month FROM software_factory_budget WHERE owner_key=$1", [key])).rows.map(row => String(row.month)); if (!months.length) return null;
  const state = (await query("SELECT state->'checkpoints' AS checkpoints FROM software_factory_api_authority WHERE owner_key=$1", [key])).rows[0]?.checkpoints, checked = Array.isArray(state) && state.some(row => row?.month === month);
  return months.includes(month) && checked ? null : { kind: "month_closed", id: `mes-${month}`, month, at };
}
