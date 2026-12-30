// Which repairs still occupy one of the three open places. A place is only capacity: freeing it never deletes a claim,
// never reopens a repair and never adds to the three handoffs a day.
import { KONG_REPAIR_REPOSITORY, type RepairEntry } from "./kong-repair-bridge";

export type RepairPullReads = {
  pull(number: number): Promise<{ state: string; merged: boolean; mergeSha: string | null; repository: string | undefined; body: string | null }>;
  /** The commit KONG runs now, or null when it is not ready. */
  running(): Promise<string | null>;
  /** True when `commit` is part of `running`. */
  includes(running: string, commit: string): Promise<boolean>;
};
/** The pull request was closed without merging, or its fix is already published. Merged and not published = still open. */
export async function repairPullIsOver(entry: Pick<RepairEntry, "key" | "prNumber">, reads: RepairPullReads): Promise<boolean> {
  if (!entry.prNumber) return false;
  const pull = await reads.pull(entry.prNumber);
  if (pull.repository !== KONG_REPAIR_REPOSITORY || !pull.body?.includes(`KONG repair key: ${entry.key}`) || pull.state !== "closed") return false;
  if (!pull.merged) return true;
  const running = pull.mergeSha ? await reads.running() : null;
  return !!running && (running === pull.mergeSha || await reads.includes(running, pull.mergeSha!));
}
