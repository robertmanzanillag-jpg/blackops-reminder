import { createHash } from "node:crypto";
import { KONG_API_CHECK_HOLD_MICRO_USD } from "@shared/kong-api-check";
import type { KongCheckMoney } from "./kong-api-checks";
import type { OfficeClaudeApiAuthority } from "./office-anthropic-credits";
import { ANTHROPIC_API_KEY_PREFIX } from "./software-factory-api-budget";

const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");
type Ledger = { reserve(input: { key: string; consumer: "office"; requestSha256: string; maximumMicroUsd: number }): Promise<{ admitted: boolean }>; settle(input: { key: string; actualMicroUsd: number; evidenceId: string }): Promise<void>;
  reservation(key: string): Promise<{ status: string; reservedMicroUsd: number } | null> };
/** The office's Claude ledger and the monthly authority, as every other Claude call of the office. Two rules keep one odd run
 * from stopping everybody else: it is never marked "unknown", and it is never charged more than what was set aside. */
export function kongCheckMoney(ledger: Ledger, authority: OfficeClaudeApiAuthority): KongCheckMoney {
  const other = (key: string) => ANTHROPIC_API_KEY_PREFIX + sha256(key);
  const release = async (key: string, microUsd: number, evidence: string) => {
    try { if (!await authority.settle(other(key), microUsd, sha256(evidence))) throw Error("KONG_CHECK_SETTLE_FAILED"); }
    // Never reserved there, or already settled by a round that died right after: nothing is left to do.
    catch (error) { if (!/^FACTORY_API_(?:RESERVATION_REQUIRED|SETTLEMENT_CONFLICT)$/.test((error as Error).message)) throw error; }
  };
  return {
    async hold(key, microUsd) {
      if (!await authority.reserve(other(key), sha256(key), microUsd)) return false;
      let admitted = false; try { admitted = (await ledger.reserve({ key, consumer: "office", requestSha256: sha256(key), maximumMicroUsd: microUsd })).admitted; } catch { /* no money in this ledger */ }
      if (!admitted) await release(key, 0, `not-admitted:${key}`); return admitted;
    },
    async settle(key, microUsd, evidence) {
      const row = await ledger.reservation(key), amount = Math.min(microUsd, KONG_API_CHECK_HOLD_MICRO_USD, row?.reservedMicroUsd ?? microUsd);
      if (row?.status === "reserved") await ledger.settle({ key, actualMicroUsd: amount, evidenceId: evidence });
      await release(key, amount, evidence);
    },
  };
}
