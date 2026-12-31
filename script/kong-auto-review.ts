// The automatic reviewer's own process. It must run in a job apart from the maker's, the only one that
// receives KONG_AUTO_REVIEW_SIGNING_KEY. The log is public: fixed codes and pull request numbers only.
import { pathToFileURL } from "node:url";
import type { RepairEntry } from "../server/kong-repair-bridge";
import { standingReviews } from "../server/kong-repair-reviews";
import { autoReviewRef } from "../server/kong-auto-review-receipt";
import { KONG_AUTO_REVIEW_BOUNDS, runKongAutoReview, type AutoReviewDeps, type ReviewSnapshot } from "../server/kong-auto-review";
import { readReviewRules, REVIEW_RULES_FILE } from "./kong-repair-rules.mjs";

const [owner, repo] = ["robertmanzanillag-jpg", "kong-nightlife"], scope = { owner, repo };

export async function readReviewSnapshot(github: any, entry: RepairEntry, branch: string): Promise<ReviewSnapshot> {
  const pull = { ...scope, pull_number: entry.prNumber! }, first = (await github.pulls.get(pull)).data, head = first.head.sha;
  const [files, checks, statuses, reviews, commit, live] = await Promise.all([github.paginate(github.pulls.listFiles, { ...pull, per_page: 100 }), github.paginate(github.checks.listForRef, { ...scope, ref: head, filter: "latest", per_page: 100 }),
    github.paginate(github.repos.listCommitStatusesForRef, { ...scope, ref: head, per_page: 100 }), github.paginate(github.pulls.listReviews, { ...pull, per_page: 100 }), github.git.getCommit({ ...scope, commit_sha: head }), github.git.getRef({ ...scope, ref: `heads/${branch}` })]);
  const { effectiveCommitStatusesPass } = await import("../server/kong-repair-proof");
  const text = async (path: string, ref: string) => { const { data } = await github.repos.getContent({ ...scope, path, ref }); if (Array.isArray(data) || data.type !== "file" || data.encoding !== "base64" || data.size > 300_000) throw Error("REPAIR_FILE_UNREADABLE"); return Buffer.from(data.content, "base64").toString("utf8"); };
  // KONG's own list, as it is published now: a repair cannot bring another one.
  const rules = readReviewRules(await text(REVIEW_RULES_FILE, live.data.object.sha).catch(() => null));
  // Not the check's word: the job itself, the workflow file it comes from and what started it.
  const jobs: ReviewSnapshot["jobs"] = [];
  for (const check of checks.filter((item: any) => rules && Object.hasOwn(rules.checks, item.name) && item.app?.slug === "github-actions").slice(0, 8)) {
    const job = (await github.actions.getJobForWorkflowRun({ ...scope, job_id: check.id })).data, run = (await github.actions.getWorkflowRun({ ...scope, run_id: job.run_id })).data;
    if (job.name === check.name && run.head_sha === job.head_sha) jobs.push({ name: job.name, headSha: job.head_sha, conclusion: job.conclusion ?? null, workflow: String(run.path).split("@")[0], event: run.event });
  }
  const place = entry.payload.evidence?.locations[0]?.filePath, testName = `tests/kong-cloud-${entry.key.slice(12)}.test.ts`, both = files.length === 2 && files.some((file: any) => file.filename === testName) && files.some((file: any) => file.filename === place);
  const [before, after, test] = both ? await Promise.all([text(place!, entry.approvedBaseSha!), text(place!, head), text(testName, head)]) : ["", "", ""];
  const pr = (await github.pulls.get(pull)).data, latest = new Map<string, any>(); for (const review of standingReviews<any>(reviews)) latest.set(review.user?.login || "", review);
  const issue = entry.issueUrl!.split("/").at(-1);
  return { open: pr.state === "open", merged: !!pr.merged, headSha: pr.head.sha === head ? head : "", baseSha: pr.base.sha, baseBranch: pr.base.ref, liveBaseSha: live.data.object.sha, parents: commit.data.parents.map((parent: any) => parent.sha),
    sameRepository: pr.base.repo?.full_name === `${owner}/${repo}` && pr.base.repo.private === true && pr.head.repo?.full_name === `${owner}/${repo}`,
    linked: pr.head.ref === `codex/kong-cloud-${entry.key.slice(12)}` && !!pr.body?.includes(`KONG repair key: ${entry.key}`) && !!pr.body.includes(`KONG repair source digest: ${entry.sourceDigest}`) && new RegExp(`Fixes #${issue}(?:\\D|$)`).test(pr.body) && (!entry.maker?.headSha || entry.maker.headSha === head),
    changesRequested: [...latest.values()].some(review => review.state === "CHANGES_REQUESTED"), changedFiles: pr.changed_files,
    files: files.map(({ filename, status, additions, deletions, patch }: any) => ({ filename, status, additions, deletions, patch })),
    checks: [...checks.map((check: any) => ({ id: check.id, name: check.name, headSha: check.head_sha, status: check.status, conclusion: check.conclusion, app: check.app?.slug ?? null })),
      ...(statuses.length ? [{ id: 0, name: "Commit statuses", headSha: head, status: "completed", conclusion: effectiveCommitStatusesPass(statuses) ? "success" : "failure", app: null }] : [])],
    jobs, rules, source: { before, after }, test };
}

export function reviewPublisher(github: any): AutoReviewDeps["publish"] {
  return async (binding, raw) => {
    const ref = autoReviewRef(binding.repairKey, binding.headSha);
    try { await github.git.getRef({ ...scope, ref }); return; } catch (error: any) { if (error?.status !== 404) throw error; }
    const blob = (await github.git.createBlob({ ...scope, content: raw, encoding: "utf-8" })).data;
    const tree = (await github.git.createTree({ ...scope, tree: [{ path: "review.json", mode: "100644", type: "blob", sha: blob.sha }] })).data;
    const commit = (await github.git.createCommit({ ...scope, message: "KONG repair: automatic review", tree: tree.sha, parents: [] })).data;
    await github.git.createRef({ ...scope, ref: `refs/${ref}`, sha: commit.sha });
  };
}

async function main() {
  const env = process.env;
  if (env.KONG_AUTO_REVIEW_ENABLED !== "true") { console.log(JSON.stringify({ stage: "auto_review", state: "disabled" })); return; }
  // One process with both keys would not be an independent reviewer.
  if (env.OPENAI_API_KEY) throw Error("KONG_AUTO_REVIEW_NOT_SEPARATE");
  const [{ getSystemUserId }, { getCouncilStore }, { getKongRepairBridge }, { getGitHubClient }, { kongRepairBranch }, { createCreditLimitedOfficeClaudeRun, defaultOfficeClaudeApiAuthority }, { loadAnthropicFactoryRuntime }] = await Promise.all([import("../server/user-context"),
    import("../server/agent-council-store"), import("../server/kong-repair-runtime"), import("../server/github-client"), import("../server/kong-release-lane"), import("../server/office-anthropic-credits"), import("../server/software-factory-anthropic-ledger")]);
  const branch = kongRepairBranch(), owner = getSystemUserId(), store = await getCouncilStore(), bridge = await getKongRepairBridge(), github = await getGitHubClient(), now = () => new Date();
  await (await import("../server/kong-release-owner")).checkKongReleaseOwner(owner);
  if (!bridge) throw Error("KONG_RELEASE_BRIDGE_REQUIRED");
  const result = await runKongAutoReview({ env, owner, store, now: Date.now, entries: async () => (await bridge.view()).entries, read: entry => readReviewSnapshot(github, entry, branch), publish: reviewPublisher(github),
    ask: async (system, prompt, executionId) => {
      // Same ledger and monthly ceiling as the rest of the factory's Claude calls.
      const run = createCreditLimitedOfficeClaudeRun({ ...await loadAnthropicFactoryRuntime(env, now), apiKey: env.ANTHROPIC_API_KEY?.trim() || "", now, authority: await defaultOfficeClaudeApiAuthority(),
        system, maxOutputTokens: KONG_AUTO_REVIEW_BOUNDS.maxOutputTokens, maximumCostMicroUsd: KONG_AUTO_REVIEW_BOUNDS.maxCostMicroUsd });
      const answer = await run(prompt, executionId); return { text: answer.text, model: answer.model, id: answer.sessionId };
    } });
  console.log(JSON.stringify({ stage: "auto_review", ...result }));
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) main().then(() => process.exit(0), error => {
  const known = ["KONG_AUTO_REVIEW_NOT_SEPARATE", "KONG_RELEASE_BRIDGE_REQUIRED", "KONG_RELEASE_BRANCH_REQUIRED", "KONG_RELEASE_OWNER_REQUIRED"];
  console.error(JSON.stringify({ stage: "auto_review", state: "blocked", reason: known.find(code => (error as Error)?.message === code) ?? "UNAVAILABLE" })); process.exit(1);
});
