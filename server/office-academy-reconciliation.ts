import { createHash } from "node:crypto";
import type { AcademyJob } from "../shared/agent-company";
import type { CreditReservation } from "./shared-openai-credit-ledger";

/** Settlement accounts for an attempted fixture; it never supplies a grade or authorizes replay. */
export async function settledReviewerFailures(jobs: AcademyJob[], read: () => Promise<CreditReservation[]>) {
  const settled = new Set<string>();
  const blocked = jobs.filter(job => job.status === "blocked" &&
    job.reason === "Review executor unavailable or result unverified; manual inspection required.");
  if (!blocked.length) return settled;
  // Recovery is optional: an unavailable ledger must keep the affected trainees held
  // without preventing unrelated trainees from starting under normal admission.
  const rows = await read().catch(() => []);
  if (!Array.isArray(rows)) return settled;
  for (const job of blocked) {
    const receipts = ["incumbent", "candidate"].map(subject => {
      const key = "office-claude:" + createHash("sha256").update(`academy:${job.id}:${subject}`).digest("hex");
      const matches = rows.filter(row => row.key === key);
      if (matches.length !== 1) return undefined;
      const [row] = matches;
      if (row.consumer !== "office" || row.status !== "settled" || row.reconciled ||
          typeof row.actualMicroUsd !== "number" || !Number.isSafeInteger(row.actualMicroUsd) || row.actualMicroUsd <= 0 ||
          !Number.isSafeInteger(row.reservedMicroUsd) || row.actualMicroUsd > row.reservedMicroUsd ||
          !row.settlementEvidenceId?.startsWith("msg_") || !row.settledAt ||
          !(Date.parse(row.createdAt) >= Date.parse(job.startedAt) && Date.parse(row.settledAt) <= Date.parse(job.expiresAt) &&
            Date.parse(row.settledAt) >= Date.parse(row.createdAt))) return undefined;
      return row.settlementEvidenceId;
    });
    if (receipts.every(Boolean) && receipts[0] !== receipts[1]) settled.add(job.id);
  }
  return settled;
}
