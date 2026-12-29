import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { advanceAcademy, advanceCompany, emptyCompanyState, enrollTrainee } from "../shared/agent-company";
import { reserveAcademyReview } from "../server/office-academy-runner";
import { settledReviewerFailures } from "../server/office-academy-reconciliation";
import type { CreditReservation } from "../server/shared-openai-credit-ledger";

test("only two distinct settled provider receipts release the next fixture; the blocked attempt stays ungraded", async () => {
  const now = Date.parse("2026-11-27T04:00:00Z");
  const course = [{id:"review",title:"Review",summary:"Review work"}];
  let state = advanceCompany(emptyCompanyState(), { now, roles:{"claude-reviewer":"Reviewer"}, statuses:{"claude-reviewer":{state:"working",label:"ready"}} }).state;
  state = advanceAcademy(enrollTrainee(state, {id:"trainee", forAgentId:"claude-reviewer", role:"Reviewer", now}), () => course, now);
  const first = reserveAcademyReview(state, course, now, "attempt-1");
  const blocked = {...first.job!, status:"blocked" as const, reason:"Review executor unavailable or result unverified; manual inspection required."};
  state = {...first.state, academyJobs:[blocked]};
  const receipts: CreditReservation[] = ["incumbent", "candidate"].map(subject => ({
    key:"office-claude:" + createHash("sha256").update(`academy:attempt-1:${subject}`).digest("hex"), status:"settled",
    consumer:"office", createdAt:blocked.startedAt, settledAt:blocked.expiresAt,
    actualMicroUsd:20, reservedMicroUsd:100, requestSha256:"a".repeat(64), settlementEvidenceId:`msg_${subject}`,
  }));
  const nextDay = now + 86400000;
  for (const candidates of [receipts.slice(0, 1), [...receipts, receipts[0]], [receipts[0], {...receipts[1], status:"unknown" as const}],
    [receipts[0], {...receipts[1], settlementEvidenceId:receipts[0].settlementEvidenceId}],
    [receipts[0], {...receipts[1], reconciled:true}]]) {
    const cleared = await settledReviewerFailures([blocked], async () => candidates);
    assert.equal(reserveAcademyReview(state, course, nextDay, "new", cleared).job, undefined);
  }
  const cleared = await settledReviewerFailures([blocked], async () => receipts);
  const next = reserveAcademyReview(state, course, nextDay, "new", cleared);
  assert.ok(next.job);
  assert.notEqual(next.job.benchmarkId, blocked.benchmarkId);
  assert.deepEqual(next.state.academyJobs![0], blocked);
  assert.equal(next.state.trainees[0].assessments?.length || 0, 0);
});
